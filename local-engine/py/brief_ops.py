#!/usr/bin/env python3
"""The brief operations the helper server calls. Every command prints exactly one JSON object on stdout:
{"ok": true, ...} or {"ok": false, "error": {"code", "message"}}; exit 0 unless the arguments are unusable (exit 2).

  import-run --content F --doc F --week F --name N --format ID --out DIR
  import-docx --docx F --name N --out DIR [--format ID]
  open --brief DIR
  apply --brief DIR --ops F|-            ops: one op or a list: {op:'edit',rowId,field,value} · {op:'insert',afterRowId,row:{shot,line,overlay,labelHint?}} · {op:'delete',rowId} · {op:'undo'}
  undo --brief DIR
  context --brief DIR --row ID [--around 6]
  export --brief DIR
  resolve-suggestions --brief DIR --review F
  apply-suggestion --brief DIR --suggestion JSON|F|- [--text T]
"""
import argparse
import contextlib
import io
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.dont_write_bytecode = True

import brief_model as bm  # noqa: E402
import skilllib  # noqa: E402
import suggestions as sg  # noqa: E402


class ArgError(Exception):
    pass


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ArgError(message)


def read_json_arg(v):
    if v == '-':
        return json.loads(sys.stdin.read())
    if os.path.exists(v):
        with open(v, encoding='utf-8') as f:
            return json.load(f)
    return json.loads(v)


def cmd_import_run(a):
    for p in (a.content, a.doc, a.week):
        if p and not os.path.exists(p): raise bm.OpError('not_found', f"A run file is missing: {os.path.basename(p)}.")
    out = bm.import_run(a.content, a.doc, a.week, a.name, a.format, a.out)
    return {'brief': bm.Brief(out).view(), 'folder': out}


def cmd_import_docx(a):
    if not os.path.exists(a.docx): raise bm.OpError('not_found', 'The Word document was not found.')
    out = bm.import_docx(a.docx, a.name, a.out, a.format)
    return {'brief': bm.Brief(out).view(), 'folder': out}


def cmd_open(a):
    return {'brief': bm.Brief(a.brief).view()}


def _apply(folder, ops):
    if isinstance(ops, dict): ops = ops.get('ops', [ops]) if 'op' not in ops else [ops]
    if not isinstance(ops, list): raise bm.OpError('bad_op', 'The changes could not be read.')
    if len(ops) == 1 and ops[0].get('op') == 'undo':
        return cmd_undo_folder(folder)
    if any(o.get('op') == 'undo' for o in ops): raise bm.OpError('bad_op', 'Undo cannot be mixed with other changes.')
    b = bm.Brief(folder)
    changed, removed = bm.full_apply(b, ops)
    return {'brief': bm.Brief(folder).view(), 'changed': changed, 'removed': removed}


def cmd_apply(a):
    try:
        ops = read_json_arg(a.ops)
    except (ValueError, OSError):
        raise bm.OpError('bad_op', 'The changes could not be read as JSON.')
    return _apply(a.brief, ops)


def cmd_undo_folder(folder):
    bm.Brief(folder)   # a brief must be there
    bm.undo(folder)
    return {'brief': bm.Brief(folder).view(), 'changed': [], 'removed': []}


def cmd_undo(a):
    return cmd_undo_folder(a.brief)


def cmd_context(a):
    b = bm.Brief(a.brief)
    v = b.view()
    i = b.index_of(a.row)
    n = max(0, a.around)
    rows = v['rows']
    return {'context': {'name': v['name'], 'title': v['title'], 'product': v['product'], 'productCode': v['productCode'],
                        'formatId': v['formatId'], 'kind': b.editor.get('kind'), 'facts': v['facts'],
                        'row': rows[i], 'before': rows[max(0, i - n):i], 'after': rows[i + 1:i + 1 + n],
                        'position': {'index': i, 'of': len(rows)},
                        'columns': next((tb['header'] for t in b.doc['tabs'] for tb in t['blocks'] if tb['kind'] == 'scriptTable'), None),
                        'skill': b.editor['skill']}}


def safe_name(name):
    n = re.sub(r'[/\\:\x00-\x1f]', '-', name).strip().strip('.') or 'brief'
    return n[:180]


def cmd_export(a):
    b = bm.Brief(a.brief)
    out = os.path.join(b.folder, safe_name(b.editor['name']) + '.docx')
    try:
        skilllib.render_docx(b.editor['skill'], b.doc, out)
    except Exception as e:  # noqa: BLE001
        raise bm.OpError('render_failed', str(e) if isinstance(e, RuntimeError) else 'The Word document could not be made.')
    return {'path': out, 'fileName': os.path.basename(out)}


def cmd_resolve(a):
    b = bm.Brief(a.brief)
    try:
        review = read_json_arg(a.review)
    except (ValueError, OSError):
        raise bm.OpError('bad_review', 'The review file could not be read.')
    res = sg.resolve(b, review)
    return {'suggestions': res, 'applicable': sum(1 for s in res if s['applicable'])}


def cmd_apply_suggestion(a):
    try:
        s = read_json_arg(a.suggestion)
    except (ValueError, OSError):
        raise bm.OpError('bad_review', 'The suggestion could not be read.')
    b = bm.Brief(a.brief)
    ops, resolved = sg.to_ops(b, s, a.text)
    changed, removed = bm.full_apply(b, ops)
    return {'brief': bm.Brief(a.brief).view(), 'changed': changed, 'removed': removed, 'suggestion': resolved}


def build_parser():
    p = Parser(prog='brief_ops.py', add_help=False)
    sub = p.add_subparsers(dest='cmd', parser_class=Parser)
    s = sub.add_parser('import-run'); s.add_argument('--content', required=True); s.add_argument('--doc', required=True)
    s.add_argument('--week', required=True); s.add_argument('--name', required=True); s.add_argument('--format', required=True)
    s.add_argument('--out', required=True); s.set_defaults(fn=cmd_import_run)
    s = sub.add_parser('import-docx'); s.add_argument('--docx', required=True); s.add_argument('--name', required=True)
    s.add_argument('--out', required=True); s.add_argument('--format'); s.set_defaults(fn=cmd_import_docx)
    s = sub.add_parser('open'); s.add_argument('--brief', required=True); s.set_defaults(fn=cmd_open)
    s = sub.add_parser('apply'); s.add_argument('--brief', required=True); s.add_argument('--ops', required=True); s.set_defaults(fn=cmd_apply)
    s = sub.add_parser('undo'); s.add_argument('--brief', required=True); s.set_defaults(fn=cmd_undo)
    s = sub.add_parser('context'); s.add_argument('--brief', required=True); s.add_argument('--row', required=True)
    s.add_argument('--around', type=int, default=6); s.set_defaults(fn=cmd_context)
    s = sub.add_parser('export'); s.add_argument('--brief', required=True); s.set_defaults(fn=cmd_export)
    s = sub.add_parser('resolve-suggestions'); s.add_argument('--brief', required=True); s.add_argument('--review', required=True)
    s.set_defaults(fn=cmd_resolve)
    s = sub.add_parser('apply-suggestion'); s.add_argument('--brief', required=True); s.add_argument('--suggestion', required=True)
    s.add_argument('--text'); s.set_defaults(fn=cmd_apply_suggestion)
    return p


def main(argv):
    try:
        a = build_parser().parse_args(argv)
        if not getattr(a, 'fn', None): raise ArgError('no command given')
    except ArgError as e:
        print(json.dumps({'ok': False, 'error': {'code': 'bad_args', 'message': str(e)}}))
        return 2
    sink = io.StringIO()
    try:
        with contextlib.redirect_stdout(sink):   # nothing but the one JSON object reaches stdout
            res = a.fn(a)
        out = {'ok': True}
        out.update(res)
    except bm.OpError as e:
        out = {'ok': False, 'error': {'code': e.code, 'message': e.message}}
    except FileNotFoundError as e:
        out = {'ok': False, 'error': {'code': 'not_found', 'message': str(e)}}
    except Exception as e:  # noqa: BLE001
        out = {'ok': False, 'error': {'code': 'internal', 'message': f"Something went wrong ({e.__class__.__name__}: {str(e)[:200]})."}}
    if sink.getvalue().strip():
        sys.stderr.write(sink.getvalue())
    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
