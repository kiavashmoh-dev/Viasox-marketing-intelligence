#!/usr/bin/env python3
"""Tests for brief_ops.py on real briefs (fixtures/briefs/<TASK>/: content.json, doc.json, week.json, as the skills wrote
them). Plain python: prints PASS / FAIL per test and exits 1 on any failure. Works in a temp folder; touches nothing else.
usage: python3 test_brief_ops.py [-v]"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(os.path.dirname(HERE), 'fixtures')
OPS = os.path.join(HERE, 'brief_ops.py')
SKILLS = os.path.expanduser('~/.claude/skills')
DOCX2TXT = os.path.join(SKILLS, 'weekly-scripts', 'scripts', 'docx2txt.py')
VERBOSE = '-v' in sys.argv

# task -> format id (two dramas, one animation, one AI lifestyle, two editing: a promo and an evergreen)
BRIEFS = {'SOX-1844_ES': 'ai-drama', 'SOX-1825_ES': 'ai-drama', 'SOX-1840_COMP': 'ai-animation',
          'SOX-1826_ACS': 'ai-lifestyle', 'SOX-1837_ACS': 'editing', 'SOX-1834_ES': 'editing'}

results = []
WORK = tempfile.mkdtemp(prefix='vx-brief-ops-test-')


def run(*args, stdin=None):
    p = subprocess.run([sys.executable, OPS] + list(args), input=stdin, capture_output=True, text=True,
                       env=dict(os.environ, PYTHONDONTWRITEBYTECODE='1'))
    lines = [l for l in p.stdout.splitlines() if l.strip()]
    assert len(lines) == 1, f"expected exactly one line of JSON on stdout, got {len(lines)}: {p.stdout[:300]} {p.stderr[-300:]}"
    return json.loads(lines[0]), p.returncode


def ok(*args, stdin=None):
    d, rc = run(*args, stdin=stdin)
    assert d.get('ok') is True and rc == 0, f"{args[0]} failed: {d.get('error')}"
    return d


def apply(folder, ops):
    return ok('apply', '--brief', folder, '--ops', '-', stdin=json.dumps(ops))


def fx(task, name):
    return os.path.join(FIX, 'briefs', task, name)


def load(path):
    with open(path, encoding='utf-8') as f: return json.load(f)


def raw(path):
    with open(path, 'rb') as f: return f.read()


def importrun(task, tag=''):
    out = os.path.join(WORK, task + tag)
    d = ok('import-run', '--content', fx(task, 'content.json'), '--doc', fx(task, 'doc.json'), '--week', fx(task, 'week.json'),
           '--name', task, '--format', BRIEFS[task], '--out', out)
    return out, d['brief']


def test(name):
    def deco(fn):
        try:
            note = fn()
            results.append((name, True, note or ''))
            print(f"PASS  {name}" + (f"  ({note})" if note else ''))
        except AssertionError as e:
            results.append((name, False, str(e)))
            print(f"FAIL  {name}: {e}")
        except Exception as e:  # noqa: BLE001
            results.append((name, False, repr(e)))
            print(f"FAIL  {name}: {e.__class__.__name__}: {e}")
        return fn
    return deco


def readthrough_of(doc):
    for t in doc['tabs']:
        for b in t['blocks']:
            if b['kind'] == 'readThrough': return b['text']


def script_rows_of(doc):
    for t in doc['tabs']:
        for b in t['blocks']:
            if b['kind'] == 'scriptTable': return b['rows']


def kv_of(doc, label):
    for t in doc['tabs']:
        for b in t['blocks']:
            if b['kind'] == 'kvTable':
                for r in b['rows']:
                    if r['label'] == label: return ' '.join(r['value'])


def strip_ids(rows):
    return [{k: r[k] for k in ('label', 'shot', 'line', 'overlay')} for r in rows]


def is_drama(task): return BRIEFS[task] == 'ai-drama'


# ------------------------------------------------------------------------------------------------ (1)
@test('1 import-run then open: rows equal the content rows; the script equals the original read-through')
def t1():
    for task in BRIEFS:
        out, _ = importrun(task, '-t1')
        b = ok('open', '--brief', out)['brief']
        c = load(fx(task, 'content.json'))
        assert strip_ids(b['rows']) == strip_ids(c['rows']), f"{task}: rows differ"
        assert len({r['id'] for r in b['rows']}) == len(b['rows']), f"{task}: row ids not unique"
        sep = '\n' if is_drama(task) else ' '
        got = sep.join(s['text'] for s in b['script'])
        assert got == readthrough_of(load(fx(task, 'doc.json'))), f"{task}: script lines differ from the read-through"
        assert b['facts']['words'] > 0 and b['facts']['runtime'] > 0, f"{task}: facts empty"
        if VERBOSE: print('   ', task, b['facts'], len(b['warnings']), 'warnings')
    return f"{len(BRIEFS)} briefs: drama ×2, animation, AI lifestyle, editing ×2"


# ------------------------------------------------------------------------------------------------ (2)
@test('2 import-run then a no-op apply: doc.json equals the original briefs JSON byte for byte')
def t2():
    for task in BRIEFS:
        out, b = importrun(task, '-t2')
        r0 = b['rows'][0]
        apply(out, [{'op': 'edit', 'rowId': r0['id'], 'field': 'line', 'value': r0['line']}])
        assert raw(os.path.join(out, 'doc.json')) == raw(fx(task, 'doc.json')), f"{task}: rebuilt doc.json differs"
        assert raw(os.path.join(out, 'content.json')) == raw(fx(task, 'content.json')).rstrip(b'\n') or \
            load(os.path.join(out, 'content.json')) == load(fx(task, 'content.json')), f"{task}: content changed"
    return 'exact for all six'


# ------------------------------------------------------------------------------------------------ (3)
def first_spoken(b, task):
    for r in b['rows']:
        if is_drama(task) and r['kind'] == 'beat' and r['line'].strip(): return r
        if not is_drama(task) and r['kind'] == 'body' and r['line'].strip(): return r


@test('3 edit a spoken line: row, script line and script table cell carry it; words move; Duration updated or flagged')
def t3():
    notes = []
    for task in BRIEFS:
        out, b = importrun(task, '-t3')
        r = first_spoken(b, task)
        added = ' with five more plain words'
        new = r['line'].rstrip() + added
        d = apply(out, [{'op': 'edit', 'rowId': r['id'], 'field': 'line', 'value': new}])
        nb = d['brief']
        row = next(x for x in nb['rows'] if x['id'] == r['id'])
        assert row['line'] == new, f"{task}: row line not changed"
        assert any(s['rowId'] == r['id'] and s['text'] == new.strip() for s in nb['script']), f"{task}: script line not changed"
        doc = load(os.path.join(out, 'doc.json'))
        assert any(x['line'] == new for x in script_rows_of(doc)), f"{task}: script table cell not changed"
        assert new.strip() in readthrough_of(doc), f"{task}: read-through not changed"
        assert nb['facts']['words'] == b['facts']['words'] + 5, f"{task}: words {b['facts']['words']} -> {nb['facts']['words']}"
        assert r['id'] in d['changed'], f"{task}: changed list misses the row"
        dur_old, dur_new = kv_of(load(fx(task, 'doc.json')), 'Duration'), kv_of(doc, 'Duration')
        flagged = [w for w in nb['warnings'] if 'Duration' in w['text']]
        if dur_new != dur_old:
            assert str(nb['facts']['words']) in dur_new or nb['facts']['runtimeText'] in dur_new, f"{task}: Duration changed but not to the new figures: {dur_new}"
            notes.append(f"{task} '{dur_old[:40]}' -> '{dur_new[:40]}'")
        else:
            assert flagged, f"{task}: Duration neither updated nor flagged"
            notes.append(f"{task} flagged")
        if VERBOSE: print('   ', task, '|', dur_old[:90], '=>', dur_new[:90], '|', [w['text'][:80] for w in flagged])
    return '; '.join(n.split(' ')[0] + (' updated' if '->' in n else ' flagged') for n in notes)


# ------------------------------------------------------------------------------------------------ (4)
@test('4a insert and delete in a drama scene: labels renumbered, ids stable, references rewritten')
def t4a():
    task = 'SOX-1825_ES'
    out, b = importrun(task, '-t4a')
    lab = {r['label']: r for r in b['rows']}
    s0202, s0203, s0204 = lab['S02 · 02'], lab['S02 · 03'], lab['S02 · 04']
    bullets0 = load(os.path.join(out, 'content.json'))['bullets']
    facts = next(x for x in bullets0 if 'S02 · 02 and S02 · 03' in x)
    d = apply(out, [{'op': 'insert', 'afterRowId': s0202['id'], 'row': {'shot': 'AI · KITCHEN · close: JUNE breathes out · SYNC', 'line': 'JUNE: Give me a minute.', 'overlay': ''}}])
    nb = d['brief']; byid = {r['id']: r for r in nb['rows']}
    new = [r for r in nb['rows'] if r['id'] not in {x['id'] for x in b['rows']}]
    assert len(new) == 1 and new[0]['label'] == 'S02 · 03', f"new row label {new and new[0]['label']}"
    assert byid[s0202['id']]['label'] == 'S02 · 02'
    assert byid[s0203['id']]['label'] == 'S02 · 04' and byid[s0204['id']]['label'] == 'S02 · 05', 'later clips not shifted'
    assert byid[s0203['id']]['line'] == s0203['line'], 'id no longer points at the same line'
    other_scene = next(r for r in nb['rows'] if r['label'] == 'S03 · 01')
    assert other_scene['id'] == lab['S03 · 01']['id'], 'another scene was renumbered'
    bullets = load(os.path.join(out, 'content.json'))['bullets']
    assert facts.replace('S02 · 02 and S02 · 03', 'S02 · 02 and S02 · 04') in bullets, 'reference in the notes not rewritten'
    assert s0203['id'] in d['changed'] and new[0]['id'] in d['changed']
    # delete the new row: everything returns
    d2 = apply(out, [{'op': 'delete', 'rowId': new[0]['id']}])
    assert strip_ids(d2['brief']['rows']) == strip_ids(b['rows']), 'delete did not restore the rows'
    assert load(os.path.join(out, 'content.json'))['bullets'] == bullets0, 'delete did not restore the references'
    assert raw(os.path.join(out, 'doc.json')) == raw(fx(task, 'doc.json')), 'doc.json not back to the original after insert + delete'
    # delete a clip that a note names: warned
    d3 = apply(out, [{'op': 'delete', 'rowId': s0203['id']}])
    byid = {r['id']: r['label'] for r in d3['brief']['rows']}
    assert s0203['id'] not in byid and byid[s0204['id']] == 'S02 · 03' and byid[s0202['id']] == 'S02 · 02', 'clips after the removed one not shifted back'
    assert 'S02 · 04' not in byid.values(), 'a scene 2 clip still numbered 04 after the delete'
    assert any('S02 · 03' in w['text'] and 'removed' in w['text'] for w in d3['brief']['warnings']), 'no warning for a note naming the removed clip'
    # clip counts in the Duration / notes: the clip count is not stated in this brief; the facts moved
    assert d3['brief']['facts']['clips'] == b['facts']['clips'] - 1
    return 'S02 · 03 inserted, S02 · 03..05 shifted, the FACTS note rewritten, then restored byte for byte'


@test('4b insert and delete in a BODY run: labels renumbered, ids stable, references rewritten')
def t4b():
    task = 'SOX-1834_ES'
    out, b = importrun(task, '-t4b')
    lab = {r['label'].split(' —')[0]: r for r in b['rows']}
    # a cell that names BODY 5 and BODY 10
    apply(out, [{'op': 'edit', 'rowId': lab['CTA']['id'], 'field': 'shot', 'value': lab['CTA']['shot'] + ' Same pack as BODY 5; patterns as BODY 10.'}])
    d = apply(out, [{'op': 'insert', 'afterRowId': lab['BODY 3']['id'], 'row': {'shot': 'Material Close-up: the top of a regular sock.', 'line': 'It leaves your legs aching.', 'overlay': ''}}])
    nb = d['brief']; byid = {r['id']: r for r in nb['rows']}
    new = [r for r in nb['rows'] if r['id'] not in {x['id'] for x in b['rows']}][0]
    assert new['label'] == 'BODY 4', new['label']
    assert byid[lab['BODY 4']['id']]['label'].startswith('BODY 5 — the failed fix'), byid[lab['BODY 4']['id']]['label']
    assert byid[lab['BODY 10']['id']]['label'].startswith('BODY 11 — the patterns'), 'BODY 10 not shifted'
    assert byid[lab['BODY 3']['id']]['label'] == lab['BODY 3']['label'], 'BODY 3 changed'
    assert 'Same pack as BODY 6; patterns as BODY 11.' in byid[lab['CTA']['id']]['shot'], 'references not rewritten: ' + byid[lab['CTA']['id']]['shot'][-60:]
    assert 'It leaves your legs aching.' in readthrough_of(load(os.path.join(out, 'doc.json'))), 'read-through misses the new line'
    d2 = apply(out, [{'op': 'delete', 'rowId': lab['BODY 2']['id']}])
    byid = {r['id']: r for r in d2['brief']['rows']}
    assert byid[lab['BODY 3']['id']]['label'].startswith('BODY 2 — the villain'), byid[lab['BODY 3']['id']]['label']
    assert new['id'] in byid and byid[new['id']]['label'] == 'BODY 3'
    assert byid[lab['BODY 10']['id']]['label'].startswith('BODY 10 —')
    assert 'Same pack as BODY 5; patterns as BODY 10.' in byid[lab['CTA']['id']]['shot']
    # a multi-row HOOK 1 (SOX-1840_COMP): a row added after HOOK 1 joins it; hooks are never shifted by an insert
    out2, b2 = importrun('SOX-1840_COMP', '-t4b')
    h = [r for r in b2['rows'] if r['label'].startswith('HOOK 1')][1]
    d3 = apply(out2, [{'op': 'insert', 'afterRowId': h['id'], 'row': {'shot': 'AI SCENE: her ankles.', 'line': 'Ten seconds.', 'overlay': ''}}])
    added = [r for r in d3['brief']['rows'] if r['id'] not in {x['id'] for x in b2['rows']}][0]
    assert added['label'] == 'HOOK 1', added['label']
    assert [r['label'] for r in d3['brief']['rows'] if r['id'] != added['id']] == [r['label'] for r in b2['rows']], 'other labels moved'
    return 'BODY 4 inserted and BODY 4..10 shifted with the cell references; BODY 2 deleted and shifted back; HOOK 1 row joins its hook'


# ------------------------------------------------------------------------------------------------ (5)
@test('5 undo restores the exact bytes (after an edit, an insert and a delete)')
def t5():
    task = 'SOX-1844_ES'
    out, b = importrun(task, '-t5')
    names = ('content.json', 'doc.json', 'editor.json')
    before = {n: raw(os.path.join(out, n)) for n in names}
    r = first_spoken(b, task)
    apply(out, [{'op': 'edit', 'rowId': r['id'], 'field': 'line', 'value': r['line'] + ' Again.'}])
    mid = {n: raw(os.path.join(out, n)) for n in names}
    apply(out, [{'op': 'insert', 'afterRowId': r['id'], 'row': {'shot': 'AI · close · SYNC', 'line': 'NAN: Yes.', 'overlay': ''}},
                {'op': 'delete', 'rowId': b['rows'][-1]['id']}])
    assert ok('open', '--brief', out)['brief']['canUndo'] is True
    ok('undo', '--brief', out)
    assert {n: raw(os.path.join(out, n)) for n in names} == mid, 'first undo did not restore the bytes'
    d = apply(out, [{'op': 'undo'}])   # undo through apply, as POST /briefs/:id/ops {op:'undo'}
    assert {n: raw(os.path.join(out, n)) for n in names} == before, 'second undo did not restore the bytes'
    assert d['brief']['canUndo'] is False
    e, rc = run('undo', '--brief', out)
    assert e['ok'] is False and e['error']['code'] == 'nothing_to_undo' and rc == 0
    return 'two undos, bytes equal; a third answers nothing_to_undo'


# ------------------------------------------------------------------------------------------------ (6) and (7)
STATE = {}


@test("6 export writes '<name>.docx' with the skill's renderer; its text has the edited line")
def t6():
    notes = []
    for task in ('SOX-1844_ES', 'SOX-1837_ACS'):
        out, b = importrun(task, '-t6')
        r = first_spoken(b, task)
        new = r['line'].rstrip() + ' Marker words seventeen.'
        apply(out, [{'op': 'edit', 'rowId': r['id'], 'field': 'line', 'value': new}])
        d = ok('export', '--brief', out)
        assert os.path.basename(d['path']) == f'{task}.docx' and os.path.exists(d['path']), d['path']
        txt = subprocess.run([sys.executable, '-I', DOCX2TXT, d['path']], capture_output=True, text=True).stdout
        assert 'Marker words seventeen.' in txt, 'edited line not in the exported text'
        STATE[task] = (out, d['path'], ok('open', '--brief', out)['brief'])
        notes.append(f"{task}.docx {os.path.getsize(d['path'])} bytes")
    return '; '.join(notes)


@test('7 import-docx of the exported file, then open: rows equal the rows before export')
def t7():
    notes = []
    for task, (src, path, before) in STATE.items():
        out = os.path.join(WORK, task + '-t7')
        d = ok('import-docx', '--docx', path, '--name', task, '--out', out)
        b = ok('open', '--brief', out)['brief']
        assert strip_ids(b['rows']) == strip_ids(before['rows']), f"{task}: rows differ after the round trip"
        assert [s['text'] for s in b['script']] == [s['text'] for s in before['script']], f"{task}: script differs"
        assert b['formatId'] == BRIEFS[task], f"{task}: format guessed as {b['formatId']}"
        same_doc = load(os.path.join(out, 'doc.json')) == load(os.path.join(src, 'doc.json'))
        assert same_doc, f"{task}: the whole document did not survive the round trip"
        # an edit on the imported brief patches the script table and the read-through
        r = first_spoken(b, task)
        nd = apply(out, [{'op': 'edit', 'rowId': r['id'], 'field': 'line', 'value': r['line'] + ' Docx edit.'}])
        doc = load(os.path.join(out, 'doc.json'))
        assert (r['line'] + ' Docx edit.').strip() in readthrough_of(doc), 'read-through not patched'
        assert nd['brief']['facts']['words'] == b['facts']['words'] + 2
        notes.append(f"{task} whole document equal")
    # a brief that went through Google Docs
    gd = os.path.join(FIX, 'docx', 'SOX-1738_COMP_Evergreen (google-docs).docx')
    out = os.path.join(WORK, 'gdocs-t7')
    b = ok('import-docx', '--docx', gd, '--name', 'SOX-1738_COMP_Evergreen', '--out', out)['brief']
    assert len(b['rows']) == 17 and b['script'], f"Google Docs brief: {len(b['rows'])} rows"
    r = next(x for x in b['rows'] if x['kind'] == 'body' and x['line'])
    nd = apply(out, [{'op': 'edit', 'rowId': r['id'], 'field': 'line', 'value': r['line'] + ' Added here.'}])
    assert (r['line'] + ' Added here.') in readthrough_of(load(os.path.join(out, 'doc.json')))
    ok('export', '--brief', out)
    notes.append('a Google Docs upload imports, edits and exports')
    return '; '.join(notes)


# ------------------------------------------------------------------------------------------------ (8)
@test("8 check warnings for 'by 4 pm' and 'it's not the sock, it's the band', tied to the row")
def t8():
    for task, line in (('SOX-1834_ES', "Your legs are swollen by 4 pm."), ('SOX-1825_ES', "JUNE: It's not the sock, it's the band.")):
        out, b = importrun(task, '-t8')
        r = first_spoken(b, task)
        d = apply(out, [{'op': 'edit', 'rowId': r['id'], 'field': 'line', 'value': line}])
        ws = [w for w in d['brief']['warnings'] if w['rowId'] == r['id']]
        want = 'TIME-OF-DAY' if '4 pm' in line else "it's not X, it's Y"
        assert any(want in w['text'] for w in ws), f"{task}: no '{want}' warning on the row; got {[w['text'][:60] for w in d['brief']['warnings']][:6]}"
        assert any(w['level'] == 'problem' for w in ws)
    return "TIME-OF-DAY and 'it's not X, it's Y' come back as problems on the edited rows"


# ------------------------------------------------------------------------------------------------ (9)
@test('9 resolve-suggestions and apply-suggestion on a hand-made REVIEW.json')
def t9():
    task = 'SOX-1834_ES'
    out, b = importrun(task, '-t9')
    review_path = fx(task, 'REVIEW.handmade.json')
    review = load(review_path)
    # renumber first, so 'BODY 7' in the review is now 'BODY 8': matched by its words
    lab = {r['label'].split(' —')[0]: r for r in b['rows']}
    apply(out, [{'op': 'insert', 'afterRowId': lab['BODY 1']['id'], 'row': {'shot': 'Bare Feet Close-up: her feet.', 'line': 'Every step stings.', 'overlay': ''}}])
    res = ok('resolve-suggestions', '--brief', out, '--review', review_path)['suggestions']
    by = {s['id']: s for s in res}
    assert by['s1']['applicable'] and by['s1']['rowId'] == lab['BODY 2']['id'], by['s1']
    assert by['s2']['applicable'] and by['s2']['rowId'] == lab['BODY 7']['id'], 'renumbered row not matched by its words'
    # a legacy add-row (words, no picture) is advice since 2026-12-15: the editor never inserts a half row
    assert not by['s3']['applicable'] and by['s3']['afterRowId'] == lab['BODY 9']['id'], by['s3']
    assert by['s3']['reason'] == 'The new row has no picture: advice only.', by['s3']
    assert by['s4']['applicable'] and by['s4']['rowId'] == lab['BODY 4']['id'], by['s4']
    assert not by['s5']['applicable'] and by['s5']['rowId'] == lab['BODY 5']['id'], 'an instruction is advice only'
    assert not by['s6']['applicable'] and by['s6']['rowId'] is None, 'a place outside the table is advice only'
    assert not by['s7']['applicable'], 'a quote that is not in the row is advice only'
    assert by['s8']['applicable'] and by['s8']['rowId'] == lab['HOOK 2']['id'], by['s8']
    # accept s1 as written
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(review['suggestions'][0]))
    row = next(r for r in d['brief']['rows'] if r['id'] == lab['BODY 2']['id'])
    assert row['line'] == review['suggestions'][0]['proposed'] and lab['BODY 2']['id'] in d['changed']
    # accept s2 with her own words
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(review['suggestions'][1]), '--text', 'There is no band to dig in at all.')
    assert next(r for r in d['brief']['rows'] if r['id'] == lab['BODY 7']['id'])['line'] == 'There is no band to dig in at all.'
    # the legacy add-row is refused; the same row with its cells is inserted whole after BODY 9 (now BODY 10)
    e, rc = run('apply-suggestion', '--brief', out, '--suggestion', json.dumps(review['suggestions'][2]))
    assert e['ok'] is False and e['error']['code'] == 'not_applicable' and rc == 0, e
    n0 = len(d['brief']['rows'])
    whole = dict(review['suggestions'][2], cells={'shot': 'Material Close-up: the toe seam.', 'line': review['suggestions'][2]['proposed'], 'overlay': ''})
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(whole))
    rows = d['brief']['rows']
    i = next(k for k, r in enumerate(rows) if r['id'] == lab['BODY 9']['id'])
    assert len(rows) == n0 + 1 and rows[i + 1]['line'] == review['suggestions'][2]['proposed'] and rows[i + 1]['label'] == 'BODY 11'
    assert rows[i + 1]['shot'] == 'Material Close-up: the toe seam.', 'the picture of the new row was not inserted'
    # remove a row
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(review['suggestions'][3]))
    assert lab['BODY 4']['id'] not in {r['id'] for r in d['brief']['rows']} and d['removed'] == [lab['BODY 4']['id']]
    # an advice-only suggestion is refused plainly
    e, rc = run('apply-suggestion', '--brief', out, '--suggestion', json.dumps(review['suggestions'][5]))
    assert e['ok'] is False and e['error']['code'] == 'not_applicable' and rc == 0
    return 'eight suggestions placed (four applicable, four advice); change, change with her words, a whole-row add and remove applied'


# ------------------------------------------------------------------------------------------------ the contract
@test('10 contract: one JSON object per command, errors as {ok:false,error}, exit 2 only for unusable arguments')
def t10():
    d, rc = run('open')
    assert d['ok'] is False and d['error']['code'] == 'bad_args' and rc == 2
    d, rc = run('frobnicate', '--brief', 'x')
    assert d['ok'] is False and rc == 2
    d, rc = run('open', '--brief', os.path.join(WORK, 'nothing-here'))
    assert d['ok'] is False and d['error']['code'] == 'not_found' and rc == 0
    out, b = importrun('SOX-1837_ACS', '-t10')
    d, rc = run('apply', '--brief', out, '--ops', '-', stdin=json.dumps([{'op': 'edit', 'rowId': 'r999', 'field': 'line', 'value': 'x'}]))
    assert d['ok'] is False and d['error']['code'] == 'unknown_row' and rc == 0
    assert not os.path.exists(os.path.join(out, 'versions')) or not os.listdir(os.path.join(out, 'versions')), 'a failed apply left a snapshot'
    d, rc = run('import-run', '--content', fx('SOX-1837_ACS', 'content.json'), '--doc', fx('SOX-1837_ACS', 'doc.json'),
                '--week', fx('SOX-1837_ACS', 'week.json'), '--name', 'x', '--format', 'editing', '--out', out)
    assert d['ok'] is False and d['error']['code'] == 'exists'
    c = ok('context', '--brief', out, '--row', b['rows'][5]['id'], '--around', '2')['context']
    assert c['row']['id'] == b['rows'][5]['id'] and len(c['before']) == 2 and len(c['after']) == 2 and c['name'] == 'SOX-1837_ACS'
    leftovers = [f for f in os.listdir(WORK) if f.startswith(('import-', '.import-'))]
    assert not leftovers, f'staging folders left behind: {leftovers}'
    return 'bad args exit 2; not_found, unknown_row, exists, context'


# ------------------------------------------------------------------------------------------------ the real reviews
@test('11 the two real REVIEW.json fixtures: every row suggestion is placed, and all of them apply one after another')
def t11():
    notes = []
    for task in ('SOX-1840_COMP', 'SOX-1844_ES'):
        rp = os.path.join(FIX, 'reviews', f'{task}.REVIEW.json')
        if not os.path.exists(rp): return 'skipped: fixtures/reviews not present'
        out, b = importrun(task, '-t11')
        review = load(rp)
        res = ok('resolve-suggestions', '--brief', out, '--review', rp)['suggestions']
        legacy = set()
        for s in res:
            if s['kind'] == 'add-row' and not (s.get('cells') or {}).get('shot'):
                # an add-row with no picture is advice since 2026-12-15, placed after its row
                assert not s['applicable'] and s['afterRowId'] and s['reason'] == 'The new row has no picture: advice only.', s
                legacy.add(s['id'])
            elif s['kind'] in ('change-line', 'change-visual', 'change-overlay', 'remove-row', 'add-row'):
                assert s['applicable'], f"{task} {s['id']} not placed: {s.get('reason')}"
            elif s['kind'] == 'instruction' and s.get('row') and re.match(r'^(HOOK|BODY|CTA|OFFER|S\d{2} ·)', s['row']):
                assert s['rowId'], f"{task} {s['id']}: an instruction on a row has no rowId"
        done = 0
        for s in review['suggestions']:
            if s['kind'] == 'instruction': continue
            if s['id'] in legacy:
                e, _rc = run('apply-suggestion', '--brief', out, '--suggestion', json.dumps(s))
                assert e['ok'] is False and e['error']['code'] == 'not_applicable', f"{task} {s['id']}: a half row was inserted"
                continue
            ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(s)); done += 1
        final = ok('open', '--brief', out)['brief']
        notes.append(f"{task}: {done} applied, {final['facts']['words']} words (was {b['facts']['words']})")
    return '; '.join(notes)


# ------------------------------------------------------------------------------------------------ figures stated elsewhere
def strategy_value(doc, field):
    for t in doc['tabs']:
        for b in t['blocks']:
            if b['kind'] == 'strategyTable':
                for g in b['groups']:
                    for f in g['fields']:
                        if f['field'] == field: return f['direction']


@test('12 runtime, clips and scenes stated outside the Duration (spec, Strategy Medium) follow a change; undo restores them; a stated figure that cannot be matched is warned about')
def t12():
    task = 'SOX-1844_ES'
    out, b = importrun(task, '-t12')
    names = ('content.json', 'doc.json', 'editor.json')
    before = {n: raw(os.path.join(out, n)) for n in names}
    beat = [r for r in b['rows'] if r['kind'] == 'beat'][3]
    d = apply(out, [{'op': 'delete', 'rowId': beat['id']}])
    f0, f1 = b['facts'], d['brief']['facts']
    assert f1['clips'] == f0['clips'] - 1 and f1['runtimeText'] != f0['runtimeText'], (f0, f1)
    doc = load(os.path.join(out, 'doc.json'))
    medium = strategy_value(doc, 'Medium')
    assert f"about {f1['runtimeText']}" in medium and f0['runtimeText'] not in medium, medium
    spec = kv_of(doc, 'Production Spec')
    assert f"{f1['clips']} clips in 12 scenes" in spec and f"{f0['clips']} clips" not in spec, 'spec clip count not rewritten'
    assert f"{f1['clips']} clips in 12 scenes" in strategy_value(doc, 'Format'), 'Strategy Format clip count not rewritten'
    assert 'reference 7:17' in ' '.join(load(os.path.join(out, 'content.json'))['bullets']), "the reference's length moved"
    ok('undo', '--brief', out)
    assert {n: raw(os.path.join(out, n)) for n in names} == before, 'undo did not restore the old text exactly'
    # a stated figure that is near the old one but not it cannot be matched: warned, plainly
    src = os.path.join(WORK, task + '-t12-src'); os.makedirs(src)
    c = load(fx(task, 'content.json'))
    for sec in c['strategy']:
        for fld in sec['fields']:
            if fld[0] == 'Medium': fld[1] = fld[1].replace(f0['runtimeText'], '6:50')
    with open(os.path.join(src, 'content.json'), 'w', encoding='utf-8') as fh: json.dump(c, fh, ensure_ascii=False, indent=1)
    out2 = os.path.join(WORK, task + '-t12b')
    ok('import-run', '--content', os.path.join(src, 'content.json'), '--doc', fx(task, 'doc.json'), '--week', fx(task, 'week.json'),
       '--name', task, '--format', 'ai-drama', '--out', out2)
    d2 = apply(out2, [{'op': 'delete', 'rowId': beat['id']}])
    want = f"The Strategy tab's Medium still says 6:50; the film is now {d2['brief']['facts']['runtimeText']}."
    assert any(w['text'] == want for w in d2['brief']['warnings']), [w['text'] for w in d2['brief']['warnings'] if w['rowId'] is None]
    # a brief from a .docx: the Production Spec row and the Strategy table are rewritten the same way
    exp = ok('export', '--brief', out)['path']
    out3 = os.path.join(WORK, task + '-t12c')
    b3 = ok('import-docx', '--docx', exp, '--name', task, '--out', out3)['brief']
    beat3 = [r for r in b3['rows'] if r['kind'] == 'beat'][3]
    d3 = apply(out3, [{'op': 'delete', 'rowId': beat3['id']}])
    doc3 = load(os.path.join(out3, 'doc.json'))
    assert f"{d3['brief']['facts']['clips']} clips in 12 scenes" in kv_of(doc3, 'Production Spec'), 'docx brief: spec not rewritten'
    assert f"about {d3['brief']['facts']['runtimeText']}" in strategy_value(doc3, 'Medium'), 'docx brief: Medium not rewritten'
    return f"{f0['runtimeText']} -> {f1['runtimeText']}, {f0['clips']} -> {f1['clips']} clips in the spec and the Strategy tab; undo exact; '6:50' warned"


@test('13 a removed row named twice in one place gives one warning; warnings are never repeated')
def t13():
    task = 'SOX-1825_ES'
    out, b = importrun(task, '-t13')
    lab = {r['label']: r for r in b['rows']}
    other = lab['S03 · 01']
    apply(out, [{'op': 'edit', 'rowId': other['id'], 'field': 'shot', 'value': other['shot'] + ' Same light as S02 · 03. Match S02 · 03.'}])
    d = apply(out, [{'op': 'delete', 'rowId': lab['S02 · 03']['id']}])
    ws = d['brief']['warnings']
    named = [w for w in ws if w['text'].startswith('S02 · 03 was removed') and 'S03 · 01' in w['text']]
    assert len(named) == 1, [w['text'] for w in ws if 'removed' in w['text']]
    keys = [(w['rowId'], w['level'], w['text']) for w in ws]
    assert len(keys) == len(set(keys)), 'a warning is repeated'
    return f"{len(ws)} warnings, none repeated"


@test("14 figures per hook: HOOK 1's are rewritten, the others stay and are warned about after every change; a reference's figures are not warned about")
def t14():
    task = 'SOX-1840_COMP'
    out, b = importrun(task, '-t14')
    row = next(r for r in b['rows'] if r['line'].strip() and r['kind'] == 'body')
    warn = "The Format row gives figures for each hook's export; the other hooks' figures were not brought up to date."
    f0 = b['facts']
    for i in range(2):
        d = apply(out, [{'op': 'edit', 'rowId': row['id'], 'field': 'line', 'value': row['line'] + ' And more words here.' * (i + 1)}])
        fmt = kv_of(load(os.path.join(out, 'doc.json')), 'Format')
        rt = d['brief']['facts']['runtimeText']
        assert f"HOOK 1 Expanded, about {rt}; HOOK 2 Longform, about 3:00; HOOK 3 Longform, about 2:56" in fmt, fmt
        assert any(w['text'] == warn for w in d['brief']['warnings']), f'change {i + 1}: no warning'
    # the reference's "1:21 with 177 words" in the Google Docs brief is left alone and not warned about
    gd = os.path.join(FIX, 'docx', 'SOX-1738_COMP_Evergreen (google-docs).docx')
    out2 = os.path.join(WORK, 'gd-t14')
    b2 = ok('import-docx', '--docx', gd, '--name', 'SOX-1738_COMP_Evergreen', '--out', out2)['brief']
    r2 = next(r for r in b2['rows'] if r['line'].strip())
    d2 = apply(out2, [{'op': 'edit', 'rowId': r2['id'], 'field': 'line', 'value': r2['line'] + ' And one more thing about these socks, every single day of the week.'}])
    assert not any('177' in w['text'] for w in d2['brief']['warnings']), [w['text'] for w in d2['brief']['warnings'] if '177' in w['text']]
    assert 'the reference runs 1:21 with 177 words' in kv_of(load(os.path.join(out2, 'doc.json')), 'Format')
    return f"{f0['runtimeText']} -> {rt} in HOOK 1's part, HOOK 2 and 3 kept and warned twice; reference figures quiet"


# ------------------------------------------------------------------------------------------------ the review guard (2026-12-15)
# An invented brief, written by the test into its own temp folder (no real brief text): a short drama in two scenes. Two
# pictures are over the checker's word cap from the start (S01 · 04, S02 · 02), so a renumbering insert has a warning to move.
SAMPLE_LONG = ('AI · GARDEN · wide, ANNA kneels by the tomato bed with a green watering can, a straw hat on the bench, morning '
               'sun through the fence slats, bees over the lavender, a red wheelbarrow by the gate, her gloves folded on the path · SYNC')


def sample_content():
    rows = [
        {'label': 'SCENE 1 — GARDEN', 'shot': 'ANNA and BEN. The sample problem.', 'line': '', 'overlay': ''},
        {'label': 'S01 · 01', 'shot': 'AI · GARDEN · wide, ANNA waters the beans (silent, 2 s)', 'line': '',
         'overlay': 'TITLE: A The gardener next door knows a secret. / B Every bean in this row has a story.'},
        {'label': 'S01 · 02', 'shot': 'AI · GARDEN · medium, ANNA looks up · SYNC', 'line': 'ANNA: Ben, the sample bucket is heavy today.', 'overlay': ''},
        {'label': 'S01 · 03', 'shot': 'AI · GARDEN · medium, BEN at the fence · SYNC', 'line': 'BEN: I was a park keeper for ten years.', 'overlay': ''},
        {'label': 'S01 · 04', 'shot': SAMPLE_LONG, 'line': 'ANNA: Then tell me about the purple carrots.', 'overlay': ''},
        {'label': 'SCENE 2 — PORCH', 'shot': 'ANNA and BEN. The sample answer.', 'line': '', 'overlay': ''},
        {'label': 'S02 · 01', 'shot': 'AI · PORCH · medium, BEN holds a basket · SYNC', 'line': 'BEN: Purple carrots like loose soil and patience.', 'overlay': ''},
        {'label': 'S02 · 02', 'shot': SAMPLE_LONG.replace('GARDEN', 'PORCH'), 'line': 'ANNA: Loose soil I can do.', 'overlay': ''},
        {'label': 'S02 · 03', 'shot': 'AI · PORCH · close, the basket of carrots (silent, 2 s)', 'line': '', 'overlay': ''},
    ]
    return {'title': 'SAMPLE-0001_COMP', 'kind': 'drama', 'product': 'Viasox Compression Socks', 'collection': 'Sample collection',
            'socks': 'A sample pair.', 'format': 'AI drama · 9:16 · Evergreen · about 0:40, 7 clips in 2 scenes',
            'spec': ['LOOK: Sample look.', 'CUTTING: One row is one clip: 7 clips in 2 scenes.'],
            'editor_note': ['THE FILM IN ONE LINE: Ben, a park keeper for ten years, tells Anna about purple carrots.'],
            'duration': '0:40 (34 spoken words, 7 clips; the film ends on S02 · 03)', 'script_note': 'A sample film in 2 scenes.',
            'rows': rows,
            'bullets': ['RUNTIME: 34 spoken words in 7 clips, about 0:40.',
                        "TWO EXPORTS: A 'The gardener next door knows a secret.' · B 'Every bean in this row has a story.'"],
            'strategy': [{'section': 'Strategy', 'fields': [['Avatar', 'Sample gardeners.'], ['Medium', 'Shortform: AI drama, about 0:40']]}],
            'cast': ['ANNA: 60, a gardener.', 'BEN: 65, a retired park keeper.'],
            'sets': ['GARDEN: a sample garden.', 'PORCH: a sample porch.']}


def sample_brief(tag, ref_s=1000, skill=None, change=None):
    """Imports the invented brief (a reference of ref_s seconds: 1000 puts the runtime-against-the-reference line on both
    sides) into WORK/sample<tag>; skill points it at another copy of the skill's scripts; change(content) alters the
    invented content first. -> (folder, brief view)"""
    sys.path.insert(0, HERE)
    import skilllib
    src = os.path.join(WORK, f'sample-src{tag}'); os.makedirs(src)
    c = sample_content()
    if change: change(c)
    bl, _db = skilllib.load(skilllib.skill_for_format('ai-drama'), src)
    with open(os.path.join(src, 'content.json'), 'w', encoding='utf-8') as f: json.dump(c, f, ensure_ascii=False, indent=1)
    with open(os.path.join(src, 'doc.json'), 'w', encoding='utf-8') as f: json.dump(bl._dialogue_layout(bl.build(c)), f, ensure_ascii=False, indent=2)
    wk = {'briefs': {c['title']: {'product': 'COMP', 'style': 'Drama', 'medium': 'Shortform', 'angle': 'Sample', 'campaign': 'Evergreen',
                                  'ref_s': ref_s, 'brand_spoken': 0, 'condition': None, 'drama_pace': [2.5, 0.6]}}}
    with open(os.path.join(src, 'week.json'), 'w', encoding='utf-8') as f: json.dump(wk, f)
    out = os.path.join(WORK, f'sample{tag}')
    d = ok('import-run', '--content', os.path.join(src, 'content.json'), '--doc', os.path.join(src, 'doc.json'),
           '--week', os.path.join(src, 'week.json'), '--name', 'SAMPLE-0001_COMP', '--format', 'ai-drama', '--out', out)
    if skill:
        ed = load(os.path.join(out, 'editor.json')); ed['skill'] = skill
        with open(os.path.join(out, 'editor.json'), 'w', encoding='utf-8') as f: json.dump(ed, f, ensure_ascii=False, indent=1)
        d = ok('open', '--brief', out)
    return out, d['brief']


def rows_by_label(b):
    return {r['label']: r for r in b['rows']}


def files_of(folder):
    return {n: raw(os.path.join(folder, n)) for n in ('content.json', 'doc.json', 'editor.json') if os.path.exists(os.path.join(folder, n))}


def write_review(name, sugg):
    p = os.path.join(WORK, name)
    with open(p, 'w', encoding='utf-8') as f: json.dump({'suggestions': sugg}, f, ensure_ascii=False)
    return p


@test('15 places: every string outside the table has a unique, readable, stable id (a brief from a run and from a .docx)')
def t15():
    out, b = sample_brief('-t15')
    pl = ok('places', '--brief', out)['places']
    ids = [p['placeId'] for p in pl]
    assert len(ids) == len(set(ids)), 'place ids repeat'
    names = {p['name']: p['placeId'] for p in pl}
    for n, pid in (('BEFORE YOU EXPORT · TWO EXPORTS', 'bullets[1]'), ('Cast · BEN', 'cast[1]'), ('Strategy · Avatar', 'strategy[0].fields[0]'),
                   ('Duration', 'duration'), ('Format', 'format'), ('Production Spec · LOOK', 'spec[0]')):
        assert names.get(n) == pid, f"{n}: {names.get(n)}"
    assert not any(p['text'] == r['line'] and r['line'] for p in pl for r in b['rows']), 'a script cell is listed as a place'
    r = rows_by_label(b)['S01 · 02']
    apply(out, [{'op': 'edit', 'rowId': r['id'], 'field': 'line', 'value': 'ANNA: Ben, the sample bucket is lighter.'}])
    pl2 = ok('places', '--brief', out)['places']
    assert [(p['placeId'], p['name']) for p in pl2] == [(p['placeId'], p['name']) for p in pl], 'place ids moved after an edit'
    exp = ok('export', '--brief', out)['path']
    out2 = os.path.join(WORK, 'sample-t15-docx')
    ok('import-docx', '--docx', exp, '--name', 'SAMPLE-0001_COMP', '--out', out2)
    pd = ok('places', '--brief', out2)['places']
    assert pd and all(p['placeId'].startswith('tab[') for p in pd) and len({p['placeId'] for p in pd}) == len(pd), [p['placeId'] for p in pd][:5]
    dn = {p['name'] for p in pd}
    assert 'Strategy · Avatar' in dn and any(n.startswith('BEFORE YOU EXPORT · TWO EXPORTS') for n in dn), sorted(dn)
    return f"{len(pl)} places from a run, {len(pd)} from a .docx; ids unique and unchanged by an edit"


@test('16 change-place: resolves by place id (or the one place holding the words), applies, undo restores the bytes; a .docx brief too')
def t16():
    out, b = sample_brief('-t16')
    good = {'id': 'p1', 'group': 'g1', 'kind': 'change-place', 'place': 'cast[1]', 'row': 'Cast · BEN', 'current': 'retired park keeper', 'proposed': 'retired garden warden'}
    moved = dict(good, id='p2', place='cast[0]')                    # wrong place id: the words are in exactly one other place
    twice = {'id': 'p3', 'kind': 'change-place', 'place': 'format', 'current': ' · ', 'proposed': ' - '}
    gone = dict(good, id='p4', current='a lighthouse keeper')
    res = {s['id']: s for s in ok('resolve-suggestions', '--brief', out, '--review', write_review('t16.json', [good, moved, twice, gone]))['suggestions']}
    assert res['p1']['applicable'] and res['p1']['placeId'] == 'cast[1]' and res['p1']['rowId'] is None, res['p1']
    assert res['p2']['applicable'] and res['p2']['placeId'] == 'cast[1]', res['p2']
    assert not res['p3']['applicable'] and 'more than once' in res['p3']['reason'], res['p3']
    assert not res['p4']['applicable'] and res['p4']['placeId'] is None, res['p4']
    before = files_of(out)
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(good))
    assert d['suggestion']['placeId'] == 'cast[1]'
    assert load(os.path.join(out, 'content.json'))['cast'][1] == 'BEN: 65, a retired garden warden.'
    assert 'BEN: 65, a retired garden warden.' in json.dumps(load(os.path.join(out, 'doc.json')), ensure_ascii=False), 'doc.json not rebuilt'
    e, _rc = run('apply-suggestion', '--brief', out, '--suggestion', json.dumps(good))
    assert e['ok'] is False and e['error']['code'] == 'not_applicable', 'the same words replaced twice'
    ok('undo', '--brief', out)
    assert files_of(out) == before, 'undo did not restore the bytes'
    # a brief from a .docx: the Strategy field is edited in doc.json itself
    exp = ok('export', '--brief', out)['path']
    out2 = os.path.join(WORK, 'sample-t16-docx')
    ok('import-docx', '--docx', exp, '--name', 'SAMPLE-0001_COMP', '--out', out2)
    pid = next(p['placeId'] for p in ok('places', '--brief', out2)['places'] if p['name'] == 'Strategy · Avatar')
    before2 = files_of(out2)
    s = {'id': 'p5', 'kind': 'change-place', 'place': pid, 'current': 'Sample gardeners.', 'proposed': 'Sample gardeners over sixty.'}
    ok('apply-suggestion', '--brief', out2, '--suggestion', json.dumps(s))
    assert strategy_value(load(os.path.join(out2, 'doc.json')), 'Avatar') == 'Sample gardeners over sixty.'
    ok('undo', '--brief', out2)
    assert files_of(out2) == before2, 'docx undo did not restore the bytes'
    return 'by id, by the one place holding the words, twice-found and gone words advice; run and .docx briefs, undo exact'


@test('17 add-row: a whole row is inserted with its three cells; an accept with a note inserts the row the engine wrote (--row)')
def t17():
    out, b = sample_brief('-t17')
    lab = rows_by_label(b)
    whole = {'id': 'a1', 'group': 'g1', 'kind': 'add-row', 'afterRow': 'S01 · 02', 'field': 'line', 'current': '',
             'proposed': 'ANNA: It holds ten litres.', 'cells': {'shot': 'AI · GARDEN · close, the bucket · SYNC', 'line': 'ANNA: It holds ten litres.', 'overlay': 'TEN LITRES'}}
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(whole))
    rows = d['brief']['rows']
    i = next(k for k, r in enumerate(rows) if r['id'] == lab['S01 · 02']['id'])
    nr = rows[i + 1]
    assert (nr['label'], nr['shot'], nr['line'], nr['overlay']) == ('S01 · 03', whole['cells']['shot'], whole['cells']['line'], 'TEN LITRES'), nr
    assert next(r for r in rows if r['id'] == lab['S01 · 03']['id'])['label'] == 'S01 · 04', 'the next clip was not renumbered'
    legacy = {'id': 'a2', 'kind': 'add-row', 'afterRow': 'S02 · 01', 'field': 'line', 'current': '', 'proposed': 'BEN: And a little rain.'}
    r = ok('resolve-suggestions', '--brief', out, '--review', write_review('t17.json', [legacy]))['suggestions'][0]
    assert not r['applicable'] and r['reason'] == 'The new row has no picture: advice only.', r
    row = {'shot': 'AI · PORCH · medium, BEN looks at the sky · SYNC', 'line': 'BEN: And a little rain, now and then.', 'overlay': ''}
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(legacy), '--text', 'ignored', '--row', json.dumps(row))
    nr = next(x for x in d['brief']['rows'] if x['line'] == row['line'])
    assert nr['shot'] == row['shot'] and nr['label'] == 'S02 · 02', nr
    e, _rc = run('apply-suggestion', '--brief', out, '--suggestion', json.dumps(legacy), '--row', json.dumps(dict(row, shot='  ')))
    assert e['ok'] is False and e['error']['code'] == 'not_applicable', 'a row with no picture was inserted'
    return 'whole row with picture, line and on-screen text; a legacy add-row is advice; --row inserts the written row'


def sample_review(lab):
    """Invented suggestions for the trial: a term change with its place change (one group), a picture over the word cap, a
    whole-row insert that renumbers a row already warned about, a changed title the export list still quotes, a legacy
    add-row, a time-of-day word in a production note (found by its group alone) and two changes that only together make one."""
    long_pic = lab['S01 · 02']['shot'].replace(' · SYNC', ', the bucket full to the brim with cold water from the old green tap, a robin on the handle, '
                                               'two trowels and a sieve beside her knees on the warm flagstones · SYNC')
    return [
        {'id': 's1', 'group': 'g1', 'kind': 'change-line', 'row': 'S01 · 03', 'field': 'line', 'current': 'BEN: I was a park keeper for ten years.', 'proposed': 'BEN: I was a garden warden for ten years.'},
        {'id': 's2', 'group': 'g2', 'kind': 'change-visual', 'row': 'S01 · 02', 'field': 'shot', 'current': lab['S01 · 02']['shot'], 'proposed': long_pic},
        {'id': 's3', 'group': 'g3', 'kind': 'add-row', 'afterRow': 'S02 · 01', 'field': 'line', 'current': '', 'proposed': 'BEN: Water them slowly.',
         'cells': {'shot': 'AI · PORCH · medium, BEN smiles · SYNC', 'line': 'BEN: Water them slowly.', 'overlay': ''}},
        {'id': 's4', 'group': 'g4', 'kind': 'change-overlay', 'row': 'S01 · 01', 'field': 'overlay', 'current': lab['S01 · 01']['overlay'],
         'proposed': lab['S01 · 01']['overlay'].replace('Every bean in this row has a story.', 'Every bean here has a story.')},
        {'id': 's5', 'group': 'g5', 'kind': 'add-row', 'afterRow': 'S01 · 03', 'field': 'line', 'current': '', 'proposed': 'ANNA: A picture is missing here.'},
        {'id': 's6', 'group': 'g1', 'kind': 'change-place', 'place': 'cast[1]', 'row': 'Cast · BEN', 'current': 'retired park keeper', 'proposed': 'retired garden warden'},
        {'id': 's7', 'group': 'g7', 'kind': 'change-place', 'place': 'cast[0]', 'row': 'Cast · ANNA', 'current': 'a gardener.', 'proposed': 'a gardener in the dusk.'},
        {'id': 's8', 'group': 'g8', 'kind': 'change-place', 'place': 'spec[0]', 'row': 'Production Spec · LOOK', 'current': 'Sample look.', 'proposed': 'Sample first look.'},
        {'id': 's9', 'group': 'g9', 'kind': 'change-place', 'place': 'spec[0]', 'row': 'Production Spec · LOOK', 'current': 'look.', 'proposed': 'light.'},
    ]


@test('18 trial-suggestions on an invented brief: new hard and soft findings, attributed by row, by group alone and as a combination; the moved row and the runtime-against-the-reference line give nothing new')
def t18():
    out, b = sample_brief('-t18')
    lab = rows_by_label(b)
    before = files_of(out)
    t = ok('trial-suggestions', '--brief', out, '--review', write_review('t18.json', sample_review(lab)))
    assert files_of(out) == before and not os.path.exists(os.path.join(out, 'versions')), 'the trial wrote into the brief folder'
    assert t['checked'] is True, t.get('error')
    assert sorted(t['applied']) == ['s1', 's2', 's3', 's4', 's6', 's7', 's8', 's9'], t['applied']
    assert [x['sid'] for x in t['skipped']] == ['s5'] and t['skipped'][0]['reason'] == 'The new row has no picture: advice only.', t['skipped']
    new = t['new']
    hard = [n for n in new if not n['soft']]
    pic = [n for n in hard if 'picture over 34 words' in n['text']]
    assert len(pic) == 1 and pic[0]['rowId'] == lab['S01 · 02']['id'] and pic[0]['sids'] == ['s2'] and pic[0]['how'] == 'row' and pic[0]['groups'] == ['g2'], pic
    moved = lab['S02 · 02']['id']
    assert not any(n['rowId'] == moved for n in new), [n['text'] for n in new if n['rowId'] == moved]
    assert not any('of the reference' in n['text'] for n in new), 'the runtime-against-the-reference line was reported'
    assert any('outside 15% of the reference' in x['text'] for x in t['excluded']), t['excluded']
    urg = [n for n in hard if 'dusk' in n['text']]
    assert len(urg) == 1 and urg[0]['rowId'] is None and urg[0]['sids'] == ['s7'] and urg[0]['how'] == 'group', urg
    combo = [n for n in hard if 'first light' in n['text']]
    assert len(combo) == 1 and combo[0]['how'] == 'combination' and {'s8', 's9'} <= set(combo[0]['sids']), combo
    soft = [n for n in new if n['soft']]
    term = [n for n in soft if n['sids'] == ['s1'] and 'park keeper' in n['text']]
    assert len(term) == 1 and 'Editor Note · THE FILM IN ONE LINE' in term[0]['text'] and 'Cast · BEN' not in term[0]['text'], term
    title = [n for n in soft if 'no longer matches what BEFORE YOU EXPORT · TWO EXPORTS quotes' in n['text']]
    assert len(title) == 1 and title[0]['sids'] == ['s4'] and title[0]['rowId'] == lab['S01 · 01']['id'], title
    assert all(set(n) >= {'text', 'level', 'rowId', 'sids', 'groups', 'how', 'soft'} for n in new)
    # --only: one suggestion alone
    t2 = ok('trial-suggestions', '--brief', out, '--review', write_review('t18.json', sample_review(lab)), '--only', 's3')
    assert t2['applied'] == ['s3'] and t2['new'] == [], t2['new']
    return f"{len(hard)} hard (picture by row, a note by its group, a combination), {len(soft)} soft; renumbered row and excluded line quiet"


@test('19 the guard: a regressing accept is refused and the brief does not move; a clean one saves; a set is one undo step')
def t19():
    out, b = sample_brief('-t19')
    lab = rows_by_label(b)
    sugg = {s['id']: s for s in sample_review(lab)}
    v0 = files_of(out)
    e, rc = run('apply-suggestion', '--brief', out, '--suggestion', json.dumps(sugg['s2']), '--guard')
    assert e['ok'] is False and e['error']['code'] == 'would_regress' and rc == 0, e
    assert any('picture over 34 words' in n['text'] and n['rowId'] == lab['S01 · 02']['id'] for n in e['new']), e['new']
    assert files_of(out) == v0 and not os.path.exists(os.path.join(out, 'versions')), 'a refused accept moved the brief'
    # without the guard (Apply anyway) it applies
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(sugg['s2']))
    assert d['brief']['version'] == 1
    ok('undo', '--brief', out)
    assert files_of(out) == v0
    # a soft finding alone does not block; the answer carries it
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(sugg['s1']), '--guard')
    assert d['brief']['version'] == 1 and any(n['soft'] and 'park keeper' in n['text'] for n in d['check']['new']), d['check']
    v1 = files_of(out)
    # a set: the whole-row insert (renumbers a row already warned about: nothing new) and the place change, one undo step
    d = ok('apply-suggestions', '--brief', out, '--suggestions', json.dumps([sugg['s6'], sugg['s3']]), '--guard')
    assert sorted(d['applied']) == ['s3', 's6'] and d['failed'] == [] and d['brief']['version'] == 2, d
    assert not [n for n in d['check']['new'] if not n['soft']], d['check']['new']
    assert any(r['line'] == 'BEN: Water them slowly.' for r in d['brief']['rows'])
    assert load(os.path.join(out, 'content.json'))['cast'][1] == 'BEN: 65, a retired garden warden.'
    ok('undo', '--brief', out)
    assert files_of(out) == v1, 'one undo did not take back the whole set'
    # a set with one regressing member is refused whole
    e, _rc = run('apply-suggestions', '--brief', out, '--suggestions', json.dumps([sugg['s3'], sugg['s2']]), '--guard')
    assert e['ok'] is False and e['error']['code'] == 'would_regress' and files_of(out) == v1, e
    return 'refused with would_regress (bytes unchanged), applied without the guard, soft passes, a set = one undo step'


@test('20 a checker that cannot run: the trial says checked: false and the guard refuses; nothing is written')
def t20():
    skill = os.path.join(WORK, 'broken-skill')
    shutil.copytree(os.path.join(SKILLS, 'ai-drama-scripts', 'scripts'), os.path.join(skill, 'scripts'), ignore=shutil.ignore_patterns('__pycache__'))
    with open(os.path.join(skill, 'scripts', 'check.py'), 'w', encoding='utf-8') as f:
        f.write("raise RuntimeError('a sample crash')\n")
    out, b = sample_brief('-t20', skill=skill)
    lab = rows_by_label(b)
    sugg = {s['id']: s for s in sample_review(lab)}
    t = ok('trial-suggestions', '--brief', out, '--review', write_review('t20.json', [sugg['s1']]))
    assert t['checked'] is False and t.get('error'), t
    v0 = files_of(out)
    e, _rc = run('apply-suggestion', '--brief', out, '--suggestion', json.dumps(sugg['s1']), '--guard')
    assert e['ok'] is False and e['error']['code'] == 'would_regress' and e['checked'] is False, e
    assert files_of(out) == v0, 'the brief moved'
    return 'checked: false, never a pass'


@test('21 her own words: apply --by strategist records editor.authored; a suggestion on her cell is herWords; delete drops it; undo restores it')
def t21():
    out, b = sample_brief('-t21')
    lab = rows_by_label(b)
    r = lab['S01 · 02']
    mine = 'ANNA: Ben, this bucket weighs a ton.'
    apply_by = lambda ops: ok('apply', '--brief', out, '--ops', '-', '--by', 'strategist', stdin=json.dumps(ops))
    apply_by([{'op': 'edit', 'rowId': r['id'], 'field': 'line', 'value': mine}])
    assert load(os.path.join(out, 'editor.json'))['authored'] == {r['id']: {'line': mine}}
    d = apply_by([{'op': 'insert', 'afterRowId': r['id'], 'row': {'shot': 'AI · GARDEN · close, her hands · SYNC', 'line': 'ANNA: Heavy.', 'overlay': ''}}])
    new = next(x for x in d['brief']['rows'] if x['line'] == 'ANNA: Heavy.')
    au = load(os.path.join(out, 'editor.json'))['authored']
    assert au[new['id']] == {'shot': 'AI · GARDEN · close, her hands · SYNC', 'line': 'ANNA: Heavy.'}, au
    # a change she did not type is not recorded
    apply(out, [{'op': 'edit', 'rowId': lab['S01 · 03']['id'], 'field': 'line', 'value': 'BEN: I kept a park for ten years.'}])
    assert lab['S01 · 03']['id'] not in load(os.path.join(out, 'editor.json'))['authored']
    sug = [{'id': 'h1', 'kind': 'change-line', 'row': 'S01 · 02', 'field': 'line', 'current': mine, 'proposed': 'ANNA: Ben, this bucket is heavy.'},
           {'id': 'h2', 'kind': 'change-visual', 'row': 'S01 · 02', 'field': 'shot', 'current': r['shot'], 'proposed': r['shot'] + ' '},
           {'id': 'h3', 'kind': 'change-line', 'row': 'S01 · 04', 'field': 'line', 'current': 'BEN: I kept a park for ten years.', 'proposed': 'BEN: I ran a park.'}]
    res = {s['id']: s for s in ok('resolve-suggestions', '--brief', out, '--review', write_review('t21.json', sug))['suggestions']}
    assert res['h1'].get('herWords') is True and not res['h2'].get('herWords') and not res['h3'].get('herWords'), res
    before = load(os.path.join(out, 'editor.json'))['authored']
    apply(out, [{'op': 'delete', 'rowId': new['id']}])
    assert new['id'] not in load(os.path.join(out, 'editor.json'))['authored'], 'a removed row kept its entry'
    ok('undo', '--brief', out)
    assert load(os.path.join(out, 'editor.json'))['authored'] == before, 'undo did not restore her words'
    e, rc = run('apply', '--brief', out, '--ops', '-', '--by', 'someone')
    assert e['ok'] is False and rc == 2
    return 'edit and insert recorded, others not; herWords on her cell only; delete drops, undo restores'


@test('22 the real review that left a brief worse (a real brief kept on the Mac, not in the repository): legacy add-rows are advice, the trial reports the over-long pictures and the old words, not the runtime line')
def t22():
    # the newest real review that has no .md twin: the one whose edits left a brief worse
    names = sorted(n[:-len('.REVIEW.json')] for n in os.listdir(os.path.join(FIX, 'reviews')) if n.endswith('.REVIEW.json') and not os.path.exists(os.path.join(FIX, 'reviews', n[:-5] + '.md')))
    if not names: return 'skipped: fixture not present'
    task = names[-1]
    rp = os.path.join(FIX, 'reviews', f'{task}.REVIEW.json')
    if not (os.path.exists(rp) and os.path.exists(fx(task, 'editor.json'))): return 'skipped: fixture not present'
    out = os.path.join(WORK, task + '-t22'); os.makedirs(out)
    for n in ('content.json', 'doc.json', 'editor.json'): shutil.copyfile(fx(task, n), os.path.join(out, n))
    review = load(rp)
    legacy = [s['id'] for s in review['suggestions'] if s['kind'] == 'add-row' and not (s.get('cells') or {}).get('shot')]
    assert legacy, 'the fixture has no add-row without a picture'
    v0 = files_of(out)
    t = ok('trial-suggestions', '--brief', out, '--review', rp)
    assert files_of(out) == v0, 'the trial wrote into the brief'
    assert t['checked'] is True, t.get('error')
    sk = {x['sid']: x['reason'] for x in t['skipped']}
    for sid in legacy:
        assert sid not in t['applied'] and sk.get(sid) == 'The new row has no picture: advice only.', sid
    hard = [n for n in t['new'] if not n['soft']]
    pics = [n for n in hard if re.search(r'picture over \d+ words', n['text'])]
    assert pics and all(n['how'] == 'row' and len(n['sids']) == 1 for n in pics), pics
    kinds = {s['id']: s['kind'] for s in review['suggestions']}
    assert all(kinds[n['sids'][0]] == 'change-visual' for n in pics), 'an over-long picture blamed on a non-picture change'
    soft = [n for n in t['new'] if n['soft']]
    left = [n for n in soft if ' was changed in ' in n['text'] and ' but is still in ' in n['text']]
    assert any('Cast · ' in n['text'] for n in left), [n['text'][:80] for n in left]   # a job title changed in a line, left in the cast note
    assert any('BEFORE YOU EXPORT · ' in n['text'] for n in left), 'no title left in the export list'
    title = [n for n in soft if 'no longer matches what BEFORE YOU EXPORT · ' in n['text']]
    assert title and all(kinds[s] == 'change-overlay' for n in title for s in n['sids']), title
    assert not any('of the reference' in n['text'] for n in t['new']), 'the runtime-against-the-reference line was reported'
    return f"{len(legacy)} legacy add-rows advice; {len(pics)} over-long pictures; {len(left)} old-words and {len(title)} title findings; runtime line quiet"


@test('23 a statement already out of date before a change (it states another figure) is never a new problem: the guard applies, the next change too, the trial flags nothing')
def t23():
    def stale(c): c['duration'] = '0:40 (30 spoken words, 7 clips; the film ends on S02 · 03)'   # the script has 34
    out, b = sample_brief('-t23', change=stale)
    s1 = {'id': 'x1', 'group': 'g1', 'kind': 'change-line', 'row': 'S01 · 03', 'field': 'line', 'current': 'BEN: I was a park keeper for ten years.', 'proposed': 'BEN: I kept the park for ten years.'}
    s2 = {'id': 'x2', 'group': 'g2', 'kind': 'change-line', 'row': 'S02 · 02', 'field': 'line', 'current': 'ANNA: Loose soil I can do.', 'proposed': 'ANNA: Loose soil I can surely do.'}
    t = ok('trial-suggestions', '--brief', out, '--review', write_review('t23.json', [s1, s2]))
    assert not [n for n in t['new'] if 'states a word count' in n['text']], t['new']
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(s1), '--guard')
    assert d['brief']['version'] == 1
    stored = [w['text'] for w in load(os.path.join(out, 'editor.json'))['warnings'] if 'states a word count' in w['text']]
    assert stored and all('staleBefore' not in w for w in load(os.path.join(out, 'editor.json'))['warnings']), stored
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(s2), '--guard')
    assert d['brief']['version'] == 2, 'the second word change was refused for the same old statement'
    # a statement that was in date is still brought up to date (nothing to warn about): the sample brief as made
    out2, _b = sample_brief('-t23b')
    d = ok('apply-suggestion', '--brief', out2, '--suggestion', json.dumps(s1), '--guard')
    assert '33 spoken words' in load(os.path.join(out2, 'content.json'))['duration'], load(os.path.join(out2, 'content.json'))['duration']
    return 'stale-before statement quiet in the trial and the guard, twice; an in-date one is rewritten'


@test('24 a change-line whose quoted words she has since changed is never applied as written (her words stay); with a rewrite (--text) it is')
def t24():
    out, b = sample_brief('-t24')
    lab = rows_by_label(b)
    rid = lab['S01 · 03']['id']
    mine = 'BEN: Twelve years I kept that park.'
    ok('apply', '--brief', out, '--ops', '-', '--by', 'strategist', stdin=json.dumps([{'op': 'edit', 'rowId': rid, 'field': 'line', 'value': mine}]))
    a = {'id': 'a1', 'group': 'g', 'kind': 'change-line', 'row': 'S01 · 03', 'rowId': rid, 'applicable': True, 'field': 'line',
         'current': 'BEN: I was a park keeper for ten years.', 'proposed': 'BEN: I was a garden warden for ten years.'}
    c = {'id': 'a2', 'group': 'g', 'kind': 'change-place', 'place': 'cast[1]', 'row': 'Cast · BEN', 'current': 'retired park keeper', 'proposed': 'retired garden warden'}
    v0 = files_of(out)
    for args in (['apply-suggestion', '--suggestion', json.dumps(a), '--guard'], ['apply-suggestion', '--suggestion', json.dumps(a)]):
        e, _rc = run(args[0], '--brief', out, *args[1:])
        assert e['ok'] is False and e['error']['code'] == 'not_applicable', e
    assert files_of(out) == v0
    d = ok('apply-suggestions', '--brief', out, '--suggestions', json.dumps([a, c]), '--guard')
    assert d['applied'] == ['a2'] and [x['sid'] for x in d['failed']] == ['a1'], d
    row = next(r for r in d['brief']['rows'] if r['id'] == rid)
    assert row['line'] == mine, row['line']
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(a), '--text', 'BEN: Twelve years I kept that garden.')
    assert next(r for r in d['brief']['rows'] if r['id'] == rid)['line'] == 'BEN: Twelve years I kept that garden.'
    return 'refused as written (guarded and not), left out of a set, applied with a rewrite'


@test('25 rows added after the same row keep the order the review gave them (a set and the trial)')
def t25():
    out, b = sample_brief('-t25')
    mk = lambda i, who, line: {'id': i, 'group': 'g', 'kind': 'add-row', 'afterRow': 'S02 · 01', 'field': 'line', 'proposed': line,
                                'cells': {'shot': f'AI · PORCH · medium, {who} nods · SYNC', 'line': line, 'overlay': ''}}
    sugg = [mk('n1', 'BEN', 'BEN: First.'), mk('n2', 'ANNA', 'ANNA: Second.'), mk('n3', 'BEN', 'BEN: Third.')]
    d = ok('apply-suggestions', '--brief', out, '--suggestions', json.dumps(sugg))
    lines = [r['line'] for r in d['brief']['rows'] if r['label'].startswith('S02')]
    assert lines[:4] == ['BEN: Purple carrots like loose soil and patience.', 'BEN: First.', 'ANNA: Second.', 'BEN: Third.'], lines
    sys.path.insert(0, HERE)
    import brief_model as bm, suggestions as sg, trial as tr
    out2, _b = sample_brief('-t25b')
    br = bm.Brief(out2)
    tr.run_steps(br, [(sg.resolve_one(br, x), {}) for x in sugg])
    lines = [r['line'] for r in br.rows if r['label'].startswith('S02')]
    assert lines[1:4] == ['BEN: First.', 'ANNA: Second.', 'BEN: Third.'], lines
    return 'three adds after one row read First, Second, Third'


@test('26 a longer film after review edits is not a new problem (her ruling): a runtime above its window is left out; one below it still counts')
def t26():
    sys.path.insert(0, HERE)
    import trial as tr
    assert tr.is_excluded('runtime 0:41 is outside 15% of the reference 0:30 (the reference is a guide: judge it)')
    assert tr.is_excluded('runtime 98 s is outside the window 48-90 s')
    assert not tr.is_excluded('runtime 30 s is outside the window 48-90 s'), 'a film below its window was left out'
    assert not tr.is_excluded('runtime 16:10 is outside 3:00-15:00'), "the drama's own bounds were left out"
    assert not tr.is_excluded('the voice alone (95 s) runs longer than the stated runtime (80 s)')

    class Fake:   # a non-drama brief near the top of its window: the add-row pushes it over
        def __init__(self, secs):
            self.ids, self.rows, self.secs = ['r1'], [{'label': 'BODY 1'}], secs
        def check_lines(self):
            out = [{'rowId': None, 'level': 'judge', 'text': 'the Duration states no pace'}]
            if not (48 <= self.secs <= 90): out.append({'rowId': None, 'level': 'problem', 'text': f'runtime {self.secs} s is outside the window 48-90 s'})
            return out, None
    before, *_ = tr.check_state(Fake(88))
    longer, _c, excl, _e = tr.check_state(Fake(97))
    new, _f = tr.compare(before, longer)
    assert new == [] and excl and 'outside the window' in excl[0]['text'], (new, excl)
    shorter, *_ = tr.check_state(Fake(40))
    new, _f = tr.compare(before, shorter)
    assert [n['text'] for n in new] == ['runtime 40 s is outside the window 48-90 s'], new
    return 'over the window left out, under it counted, drama bounds and the voice line kept'


def first_runtime_s(t):
    m, s = t.split(':')
    return int(m) * 60 + int(s)


@test("27 the reference's length is never rewritten: the film's own runtime passes through it and out the other side, the Adaptation Note keeps it")
def t27():
    note = 'Reference: a sample garden film about a neighbour and his carrots (0:41). Kept: the bucket and the fence.'

    def adapt(c):
        c['strategy'].append({'section': 'Adaptation', 'fields': [['Adaptation Note', note]]})
        c['bullets'][0] = "RUNTIME: 34 spoken words in 7 clips, about 0:40 at this film's pace (reference 0:41)."
    out, b = sample_brief('-t27', ref_s=41, change=adapt)
    assert b['facts']['runtimeText'] == '0:40', b['facts']
    rid = rows_by_label(b)['S01 · 02']['id']
    line, seen = 'ANNA: Ben, the sample bucket is heavy today', []
    for word in 'and the water is cold and the tap is slow and my back is sore today'.split():
        line += f' {word}'
        d = apply(out, [{'op': 'edit', 'rowId': rid, 'field': 'line', 'value': line + '.'}])
        rt = d['brief']['facts']['runtimeText']
        if rt not in seen: seen.append(rt)
        c = load(os.path.join(out, 'content.json'))
        adaptation = c['strategy'][-1]['fields'][0][1]
        assert adaptation == note, f"at {rt} the Adaptation Note became: {adaptation}"
        assert c['bullets'][0].endswith('(reference 0:41).') and f'about {rt} at' in c['bullets'][0], c['bullets'][0]
        assert c['duration'].startswith(rt + ' '), (rt, c['duration'])
        assert c['strategy'][0]['fields'][1][1].endswith(f'about {rt}'), c['strategy'][0]['fields'][1]
        warned = [w['text'] for w in d['brief']['warnings'] if 'Adaptation' in w['text'] or 'still says 0:41' in w['text']]
        assert not warned, warned
        if first_runtime_s(rt) >= 43: break
    assert '0:41' in seen and first_runtime_s(seen[-1]) > 41, seen
    return f"runtime went {' -> '.join(seen)}; the Adaptation Note and '(reference 0:41)' kept, the brief's own figures followed"


@test("28 three new rows accepted one at a time from a finished review's stored list: two after one row keep the review's order, the third lands after the row that held its label when the review ran")
def t28():
    out, b = sample_brief('-t28')
    lab = rows_by_label(b)
    mk = lambda i, after, who, line: {'id': i, 'group': 'g', 'kind': 'add-row', 'afterRow': after, 'field': 'line', 'current': '', 'proposed': line,
                                       'cells': {'shot': f'AI · GARDEN · medium, {who} nods · SYNC', 'line': line, 'overlay': ''}}
    review = [mk('n1', 'S01 · 02', 'BEN', 'BEN: First of two.'), mk('n2', 'S01 · 02', 'ANNA', 'ANNA: Second of two.'),
              mk('n3', 'S01 · 04', 'BEN', 'BEN: After the purple carrots.')]
    # what a finished review keeps (resolved.json): each placed by row id, state open
    stored = [dict(s, state='open') for s in ok('resolve-suggestions', '--brief', out, '--review', write_review('t28.json', review))['suggestions']]
    by = {s['id']: s for s in stored}
    assert by['n3']['afterRowId'] == lab['S01 · 04']['id'], by['n3']
    d1 = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(by['n1']), '--guard')
    assert len(d1['added']) == 1, d1.get('added')
    # the second after the same row: the engine names the row the first one became
    d2 = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(by['n2']), '--after-rows', json.dumps(d1['added']), '--guard')
    d3 = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(by['n3']), '--guard')
    rows = d3['brief']['rows']
    lines = [r['line'] for r in rows]
    i2 = next(k for k, r in enumerate(rows) if r['id'] == lab['S01 · 02']['id'])
    assert lines[i2 + 1:i2 + 3] == ['BEN: First of two.', 'ANNA: Second of two.'], lines[i2:i2 + 4]
    i4 = next(k for k, r in enumerate(rows) if r['id'] == lab['S01 · 04']['id'])
    assert lines[i4 + 1] == 'BEN: After the purple carrots.', lines[i4:i4 + 2]
    assert rows[i4]['label'] == 'S01 · 06' and rows[i4 + 1]['label'] == 'S01 · 07', [r['label'] for r in rows[i4:i4 + 2]]
    # three undo steps
    for _ in range(3): ok('undo', '--brief', out)
    assert [r['line'] for r in ok('open', '--brief', out)['brief']['rows']] == [r['line'] for r in b['rows']]
    # without the earlier row named, a second add after the same row goes in above the first (the fault the engine now avoids)
    out2, _b = sample_brief('-t28b')
    ok('apply-suggestion', '--brief', out2, '--suggestion', json.dumps(by['n1']))
    d = ok('apply-suggestion', '--brief', out2, '--suggestion', json.dumps(by['n2']))
    l2 = [r['line'] for r in d['brief']['rows']]
    assert l2.index('ANNA: Second of two.') < l2.index('BEN: First of two.')
    return "First, Second after S01 · 02; the third after the row once labelled S01 · 04 (now S01 · 06); three undo steps"


@test("29 a card outside the table carried out by the engine (--places): replacements and new list entries in one undo step; every bad answer refused with the brief unmoved; add-text never through apply")
def t29():
    out, b = sample_brief('-t29')
    v0 = files_of(out)
    sug = {'id': 'o1', 'group': 'g', 'kind': 'instruction', 'row': 'Sets', 'current': '', 'proposed': '', 'instruction': 'Add a shed set, and a gardener to the cast.'}
    answer = {'changes': [{'placeId': 'sets[0]', 'current': 'a sample garden.', 'value': 'a sample garden with a shed.'},
                          {'placeId': 'spec[1]', 'current': '7 clips in 2 scenes', 'value': '7 clips in 2 scenes, one shed'}],
              'adds': [{'afterPlace': 'sets[1]', 'value': 'SHED: a sample shed.'}, {'afterPlace': 'cast[1]', 'value': 'CARL: 70, a sample gardener.'},
                       {'afterPlace': 'sets[1]', 'value': 'LANE: a sample lane.'}]}
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(sug), '--places', json.dumps(answer), '--guard')
    c = load(os.path.join(out, 'content.json'))
    assert c['sets'] == ['GARDEN: a sample garden with a shed.', 'PORCH: a sample porch.', 'SHED: a sample shed.', 'LANE: a sample lane.'], c['sets']
    assert c['cast'][2] == 'CARL: 70, a sample gardener.' and c['spec'][1].endswith('one shed.'), (c['cast'], c['spec'])
    assert 'SHED: a sample shed.' in json.dumps(load(os.path.join(out, 'doc.json')), ensure_ascii=False), 'doc.json not rebuilt'
    assert d['brief']['version'] == 1 and d['added'] == []
    names = {p['name'] for p in ok('places', '--brief', out)['places']}
    assert 'Sets · SHED' in names and 'Cast · CARL' in names, sorted(names)
    ok('undo', '--brief', out)
    assert files_of(out) == v0, 'one undo did not take the whole answer back'
    bad = [({'changes': [{'placeId': 'sets[9]', 'current': 'x', 'value': 'y'}]}, 'not in the brief'),
           ({'changes': [{'placeId': 'format', 'current': ' · ', 'value': ' - '}]}, 'more than once'),
           ({'changes': [{'placeId': 'sets[0]', 'current': 'a lighthouse', 'value': 'y'}]}, 'in that place'),
           ({'changes': [{'placeId': 'sets[0]', 'current': 'a sample garden.', 'value': 'a'}] * 2}, 'twice'),
           ({'changes': [{'placeId': 'sets[0]', 'current': 'a', 'value': 'b'}] * 13}, 'more than 12'),
           ({'changes': [{'placeId': 'sets[0]', 'current': 'a sample garden.', 'value': 'x' * 4001}]}, 'too long'),
           ({'adds': [{'afterPlace': 'strategy[0].fields[0]', 'value': 'New field.'}]}, 'only follow an entry of a list'),
           ({'adds': [{'afterPlace': 'duration', 'value': 'More.'}]}, 'only follow an entry of a list'),
           ({'adds': [{'afterPlace': 'sets[0]', 'value': '  '}]}, 'missing its place or its words'),
           ({'changes': [], 'adds': []}, 'changes nothing'),
           # the second change's words are gone once the first has run: nothing of the first stays
           ({'changes': [{'placeId': 'sets[0]', 'current': 'a sample garden.', 'value': 'a field.'},
                         {'placeId': 'sets[0]', 'current': 'sample garden', 'value': 'meadow'}]}, 'overlap'),
           # the first change doubles the words the second replaces
           ({'changes': [{'placeId': 'sets[0]', 'current': 'GARDEN:', 'value': 'GARDEN: a sample garden. Also'},
                         {'placeId': 'sets[0]', 'current': 'a sample garden.', 'value': 'a field.'}]}, 'overlap'),
           # the figures the brief works out itself: the Duration's runtime, the RUNTIME note's word count
           ({'changes': [{'placeId': 'duration', 'current': '0:40 (', 'value': '4:00 ('}]}, 'works out'),
           ({'changes': [{'placeId': 'bullets[0]', 'current': '34 spoken words', 'value': '12 spoken words'}]}, 'works out')]
    for ans, why in bad:
        for g in (['--guard'], []):
            e, _rc = run('apply-suggestion', '--brief', out, '--suggestion', json.dumps(sug), '--places', json.dumps(ans), *g)
            assert e['ok'] is False and e['error']['code'] in ('not_applicable', 'bad_op') and why in e['error']['message'], (why, e)
            assert files_of(out) == v0, f'a refused answer moved the brief ({why})'
    # words around those figures may change: the figures stay as they are
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(sug), '--places', json.dumps({'changes': [{'placeId': 'duration', 'current': 'the film ends on', 'value': 'the film closes on'}]}))
    assert load(os.path.join(out, 'content.json'))['duration'].startswith('0:40 (34 spoken words'), load(os.path.join(out, 'content.json'))['duration']
    ok('undo', '--brief', out)
    assert files_of(out) == v0
    e, _rc = run('apply', '--brief', out, '--ops', json.dumps([{'op': 'add-text', 'afterPlace': 'sets[0]', 'value': 'SHED: x.'}]))
    assert e['ok'] is False and e['error']['code'] == 'bad_op', e
    # a .docx brief: a new note in the export list
    exp = ok('export', '--brief', out)['path']
    out2 = os.path.join(WORK, 'sample-t29-docx')
    ok('import-docx', '--docx', exp, '--name', 'SAMPLE-0001_COMP', '--out', out2)
    pid = next(p['placeId'] for p in ok('places', '--brief', out2)['places'] if p['name'].startswith('BEFORE YOU EXPORT · TWO EXPORTS'))
    d = ok('apply-suggestion', '--brief', out2, '--suggestion', json.dumps(sug), '--places', json.dumps({'adds': [{'afterPlace': pid, 'value': 'SQUARE: a sample 1:1 cut.'}]}))
    texts = [p['text'] for p in ok('places', '--brief', out2)['places']]
    assert 'SQUARE: a sample 1:1 cut.' in texts and d['brief']['version'] == 1, texts
    return 'two replacements and three new entries (two after one set, in the given order) in one step; 14 bad answers refused both ways; add-text refused by apply; a .docx note added'



@test("30 a brief whose own runtime equals the reference's length: its own runtime stated with no word of the reference still follows the film; the reference's length in the Adaptation Note stays")
def t30():
    note = 'Reference: a sample garden film about a neighbour and his carrots (0:40). Kept: the bucket and the fence.'

    def adapt(c):
        c['strategy'].append({'section': 'Adaptation', 'fields': [['Adaptation Note', note]]})
        c['strategy'][0]['fields'][1][1] = 'Shortform: AI drama, 0:40'   # the brief's own runtime, no "about"
    out, b = sample_brief('-t30', ref_s=40, change=adapt)
    assert b['facts']['runtimeText'] == '0:40', b['facts']
    rid = rows_by_label(b)['S01 · 02']['id']
    line = 'ANNA: Ben, the sample bucket is heavy today'
    for word in 'and the water is cold and the tap is slow'.split():
        line += f' {word}'
        d = apply(out, [{'op': 'edit', 'rowId': rid, 'field': 'line', 'value': line + '.'}])
        rt = d['brief']['facts']['runtimeText']
        if rt != '0:40': break
    assert rt != '0:40', 'the runtime never moved'
    c = load(os.path.join(out, 'content.json'))
    assert c['strategy'][0]['fields'][1][1] == f'Shortform: AI drama, {rt}', c['strategy'][0]['fields'][1]
    assert c['strategy'][-1]['fields'][0][1] == note, c['strategy'][-1]['fields'][0][1]
    assert c['duration'].startswith(rt + ' '), c['duration']
    return f"runtime 0:40 -> {rt} with ref_s 0:40: the Medium followed, the Adaptation Note kept (0:40)"


@test("31 nothing the app makes is hidden in Finder: no name of its own starts with a dot, and a file that carries the mark loses it when the brief is saved or exported")
def t31():
    out, b = sample_brief('-t31')
    rid = rows_by_label(b)['S01 · 02']['id']
    apply(out, [{'op': 'edit', 'rowId': rid, 'field': 'line', 'value': 'ANNA: Ben, the sample bucket is full.'}])
    dots = [n for d, ds, fs in os.walk(out) for n in ds + fs if n.startswith('.') or n.endswith('.part')]
    assert not dots, dots
    if not hasattr(os, 'chflags'): return 'no dotted names; no file flags on this system'
    import stat
    hidden = lambda p: bool(os.lstat(p).st_flags & stat.UF_HIDDEN)
    docx = ok('export', '--brief', out)['path']
    for p in (docx, os.path.join(out, 'editor.json')): os.chflags(p, stat.UF_HIDDEN)
    assert hidden(docx)
    ok('export', '--brief', out)
    assert not hidden(docx), 'the exported Word file is still hidden'
    apply(out, [{'op': 'edit', 'rowId': rid, 'field': 'line', 'value': 'ANNA: Ben, the sample bucket is empty.'}])
    assert not hidden(os.path.join(out, 'editor.json')), 'editor.json is still hidden'
    return 'no dotted names; the mark is cleared on save and on export'


@test("32 a format's own skill is used once it is installed, and the general one before that")
def t32():
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import skilllib
    keep, d = skilllib.SKILLS_DIR, os.path.join(WORK, 'own-skills'); os.makedirs(d)
    name = lambda f: os.path.basename(skilllib.skill_for_format(f))
    try:
        skilllib.SKILLS_DIR = d
        assert name('ai-drama') == 'ai-drama-scripts' and name('ai-animation') == 'weekly-scripts'
        os.makedirs(os.path.join(d, 'ai-animation-scripts')); open(os.path.join(d, 'ai-animation-scripts', 'SKILL.md'), 'w').close()
        assert name('ai-animation') == 'ai-animation-scripts' and name('editing') == name('gif') == 'weekly-scripts'
    finally: skilllib.SKILLS_DIR = keep
    return 'general before, own after; formats with no skill of their own stay on the general one'

if __name__ == '__main__':
    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)} passed, {len(failed)} failed")
    if '--keep' not in sys.argv: shutil.rmtree(WORK, ignore_errors=True)
    else: print('kept', WORK)
    sys.exit(1 if failed else 0)
