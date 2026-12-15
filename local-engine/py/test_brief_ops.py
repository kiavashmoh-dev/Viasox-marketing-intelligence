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
    assert by['s3']['applicable'] and by['s3']['afterRowId'] == lab['BODY 9']['id'], by['s3']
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
    # add a row after BODY 9 (now BODY 10)
    n0 = len(d['brief']['rows'])
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(review['suggestions'][2]))
    rows = d['brief']['rows']
    i = next(k for k, r in enumerate(rows) if r['id'] == lab['BODY 9']['id'])
    assert len(rows) == n0 + 1 and rows[i + 1]['line'] == review['suggestions'][2]['proposed'] and rows[i + 1]['label'] == 'BODY 11'
    # remove a row
    d = ok('apply-suggestion', '--brief', out, '--suggestion', json.dumps(review['suggestions'][3]))
    assert lab['BODY 4']['id'] not in {r['id'] for r in d['brief']['rows']} and d['removed'] == [lab['BODY 4']['id']]
    # an advice-only suggestion is refused plainly
    e, rc = run('apply-suggestion', '--brief', out, '--suggestion', json.dumps(review['suggestions'][5]))
    assert e['ok'] is False and e['error']['code'] == 'not_applicable' and rc == 0
    return 'eight suggestions placed (five applicable, three advice); change, change with her words, add and remove applied'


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
    leftovers = [f for f in os.listdir(WORK) if f.startswith('.import-')]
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
        for s in res:
            if s['kind'] in ('change-line', 'change-visual', 'change-overlay', 'remove-row', 'add-row'):
                assert s['applicable'], f"{task} {s['id']} not placed: {s.get('reason')}"
            elif s['kind'] == 'instruction' and s.get('row') and re.match(r'^(HOOK|BODY|CTA|OFFER|S\d{2} ·)', s['row']):
                assert s['rowId'], f"{task} {s['id']}: an instruction on a row has no rowId"
        done = 0
        for s in review['suggestions']:
            if s['kind'] == 'instruction': continue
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


if __name__ == '__main__':
    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)} passed, {len(failed)} failed")
    if '--keep' not in sys.argv: shutil.rmtree(WORK, ignore_errors=True)
    else: print('kept', WORK)
    sys.exit(1 if failed else 0)
