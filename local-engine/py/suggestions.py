"""Places a review's suggestions (REVIEW.json, see the review skill's report-format.md) on the brief's rows and places, and
turns one accepted suggestion into an edit / insert / delete / replace-text op.

An add-row carries its whole row in "cells" ({shot, line, overlay}, shot never empty); one without a picture is advice only.
A change-place names a place outside the script table by its placeId (Brief.places()) and quotes the words to replace.
A suggestion whose cell still holds the strategist's own words (editor.authored) is marked herWords: true."""
import re
from collections import Counter

from brief_model import OpError, key, DRAMA_RX, add_text_slot

FIELD_OF_KIND = {'change-line': 'line', 'change-visual': 'shot', 'change-overlay': 'overlay'}
SPEAKER_RX = re.compile(r"^([A-Z][A-Z .'’-]*):\s*")


def norm(s):
    s = (s or '').replace('’', "'").replace('‘', "'").replace('“', '"').replace('”', '"').replace('—', '-').replace('–', '-')
    return re.sub(r'\s+', ' ', s).strip().lower()


def _find_label(brief, label):
    """[row index] whose label matches: the exact label first, then the label's key (e.g. 'BODY 3')."""
    if not label: return []
    rows = brief.rows
    exact = [i for i, r in enumerate(rows) if r['label'].strip() == label.strip()]
    if exact: return exact
    # renumbered since the review: the words after the number ("BODY 9 — the seamless toe" is now "BODY 10 — the seamless toe")
    if ' —' in label:
        same = [i for i, r in enumerate(rows) if ' —' in r['label'] and _sans_num(r['label']) == _sans_num(label)]
        if same: return same
    k = key(label)
    return [i for i, r in enumerate(rows) if key(r['label']) == k]


def _sans_num(label):
    l = label.strip()
    l = re.sub(r'^(BODY|HOOK|SCENE)\s+\d+[A-Za-z]?', r'\1 #', l)
    return re.sub(r'^S\d{2} · \d{2}', 'S# · #', l)


def _contains(field_text, current):
    c = norm(current)
    return c == '' or c in norm(field_text)


def cells_ok(cells):
    """A whole new row: a dict of strings whose picture is not empty."""
    return (isinstance(cells, dict) and all(isinstance(v, str) for v in cells.values())
            and isinstance(cells.get('shot'), str) and bool(cells['shot'].strip()))


def _her_words(brief, rid, fields):
    """True when one of the row's cells still holds text the strategist typed (editor.authored)."""
    mine = (brief.editor.get('authored') or {}).get(rid) or {}
    if not mine: return False
    try:
        row = brief.rows[brief.index_of(rid)]
    except OpError:
        return False
    return any(norm(mine.get(f)) and norm(mine.get(f)) in norm(row.get(f, '')) for f in fields)


def _resolve_place(brief, s, out):
    out['placeId'] = None
    current, pid = s.get('current') or '', s.get('place') or s.get('placeId')
    if not current:
        out['reason'] = 'No words to replace were quoted: advice only.'
        return out
    slot = brief.place_slot(pid)
    if slot is not None and slot[1][slot[2]].count(current) == 1:
        out['placeId'] = pid
    else:
        hits = [(p['placeId'], p['text'].count(current)) for p in brief.places() if current in p['text']]
        if len(hits) == 1 and hits[0][1] == 1:
            out['placeId'] = hits[0][0]
        elif slot is not None and slot[1][slot[2]].count(current) > 1:
            out['reason'] = 'The words it quotes appear more than once in that place: advice only.'
        elif hits:
            out['reason'] = 'The words it quotes are in several places of the brief: advice only.'
        elif slot is not None:
            out['reason'] = 'The words it quotes are no longer in that place: advice only.'
        else:
            out['reason'] = 'That place was not found in the brief: advice only.'
    if out['placeId']:
        out['placeName'] = next((p['name'] for p in brief.places() if p['placeId'] == out['placeId']), None)
        out['applicable'] = s.get('proposed') is not None
        if not out['applicable']: out['reason'] = 'No new words were given: advice only.'
    return out


def resolve_one(brief, s):
    out = dict(s)
    kind = s.get('kind')
    field = s.get('field') or FIELD_OF_KIND.get(kind)
    current = s.get('current') or ''
    rows, ids = brief.rows, brief.ids
    out['rowId'] = None
    out['afterRowId'] = None
    out['applicable'] = False
    out.pop('herWords', None)
    out.pop('reason', None)

    def by_words(fld):
        if not norm(current): return []
        return [i for i, r in enumerate(rows) if norm(current) in norm(r.get(fld, ''))]

    if kind == 'change-place':
        return _resolve_place(brief, s, out)

    if kind == 'add-row':
        pin = s.get('afterRowId')
        cand = [ids.index(pin)] if pin in ids else _find_label(brief, s.get('afterRow'))
        if len(cand) >= 1:
            out['afterRowId'] = ids[cand[-1]]
            out['applicable'] = cells_ok(s.get('cells'))
            if not out['applicable']: out['reason'] = 'The new row has no picture: advice only.'
        else:
            out['reason'] = 'The line it follows was not found in the brief.'
        return out

    fld = field or 'line'
    pin = s.get('rowId')
    if pin in ids and (not norm(current) or _contains(rows[ids.index(pin)].get(fld, ''), current)):
        cand = [ids.index(pin)]   # row ids are stable: the row it was placed on before, when its words are still there
    else:
        cand = _find_label(brief, s.get('row'))
    hit = [i for i in cand if _contains(rows[i].get(fld, ''), current)] if norm(current) else cand[:1]
    if not hit:
        hit = by_words(fld)
        if len(hit) > 1:
            hit = []   # the quoted words are in several lines: which one is meant is unclear
    if not hit:
        if cand: out['rowId'] = ids[cand[0]]
        out['reason'] = ("The words it quotes are no longer in that line: advice only." if cand
                         else "That place is not a line of the script table: advice only.")
        return out
    out['rowId'] = ids[hit[0]]
    if _her_words(brief, out['rowId'], [fld] if kind in FIELD_OF_KIND else list(FIELD_OF_KIND.values())):
        out['herWords'] = True
    if kind == 'remove-row':
        out['applicable'] = True
    elif kind in FIELD_OF_KIND:
        out['field'] = fld
        out['applicable'] = s.get('proposed') is not None
        if not out['applicable']: out['reason'] = 'No new words were given: advice only.'
    else:
        out['reason'] = 'A rework to write with an instruction: advice only.'
    return out


def resolve(brief, review):
    sugg = review.get('suggestions') if isinstance(review, dict) else review
    if not isinstance(sugg, list): raise OpError('bad_review', 'The review has no suggestions list.')
    return [resolve_one(brief, s) for s in sugg]


def to_ops(brief, s, text=None, row=None, places=None, after_rows=None):
    """The ops for one accepted suggestion (resolved first). text replaces the suggestion's own proposed words; row (an
    add-row accepted with a note) is the whole new row the engine wrote, {shot, line, overlay}; places (a card outside the
    table carried out by the engine) is the engine's checked answer {changes, adds}, whatever the suggestion's kind;
    after_rows (an add-row) are the rows the same review's earlier rows after the same anchor became: the new row goes
    after the last of them, so single accepts keep the review's order."""
    r = resolve_one(brief, s)
    if places is not None:
        return place_ops(brief, places), r
    words = text if text is not None else r.get('proposed')
    kind = r.get('kind')
    if kind == 'remove-row':
        if not r.get('rowId'): raise OpError('not_applicable', r.get('reason') or 'That line was not found.')
        return [{'op': 'delete', 'rowId': r['rowId']}], r
    if kind == 'add-row':
        if not r.get('afterRowId'): raise OpError('not_applicable', r.get('reason') or 'The line it follows was not found.')
        cells = row if row is not None else r.get('cells')
        if not cells_ok(cells):
            raise OpError('not_applicable', 'The new row has no picture.' if row is not None else (r.get('reason') or 'The new row has no picture: advice only.'))
        new = {k: cells.get(k) or '' for k in ('shot', 'line', 'overlay')}
        if row is None and text is not None:
            fld = r.get('field') or 'line'
            new[fld if fld in new else 'line'] = text
        if r.get('labelHint'): new['labelHint'] = r['labelHint']
        after = r['afterRowId']
        if after_rows:
            ids = brief.ids
            at = ids.index(after)
            later = [ids.index(x) for x in after_rows if isinstance(x, str) and x in ids and ids.index(x) > at]
            if later: after = ids[max(later)]
        return [{'op': 'insert', 'afterRowId': after, 'row': new}], r
    if kind == 'change-place':
        if not r.get('placeId') or words is None: raise OpError('not_applicable', r.get('reason') or 'That place was not found.')
        return [{'op': 'replace-text', 'place': r['placeId'], 'current': r.get('current') or '', 'value': words}], r
    if kind in FIELD_OF_KIND or (kind == 'instruction' and text is not None and r.get('rowId')):
        if not r.get('rowId'): raise OpError('not_applicable', r.get('reason') or 'That line was not found.')
        if words is None: raise OpError('not_applicable', r.get('reason') or 'No new words were given.')
        # The quoted words are no longer in the cell (she has changed it since the review): accepting as written would
        # overwrite her words. Only a rewrite made for the cell as it is now (text) may go in.
        if text is None and not r.get('applicable'):
            raise OpError('not_applicable', r.get('reason') or 'This suggestion is advice only.')
        fld = r.get('field') or FIELD_OF_KIND.get(kind) or 'line'
        i = brief.index_of(r['rowId'])
        old = brief.rows[i].get(fld, '')
        cur = r.get('current') or ''
        new = words
        # proposed is the whole new text of the field; a quoted fragment much shorter than the field is replaced in place
        if cur and cur in old and norm(cur) != norm(old) and len(words) < 0.6 * len(old):
            new = old.replace(cur, words, 1)
        if fld == 'line' and DRAMA_RX.match(brief.rows[i]['label']) and words.strip():
            m = SPEAKER_RX.match(old)
            if m and not SPEAKER_RX.match(new): new = m.group(0) + new
        return [{'op': 'edit', 'rowId': r['rowId'], 'field': fld, 'value': new}], r
    raise OpError('not_applicable', r.get('reason') or 'This suggestion is advice only.')


# The engine's answer to "Apply it" on a card outside the table (prompts/accept-place.md), checked here as data.
PLACE_CHANGES_MAX, PLACE_ADDS_MAX, CURRENT_MAX, VALUE_MAX = 12, 6, 1000, 4000
FIGURE_RX = re.compile(r'\d+(?:[:.,]\d+)*')
OVERLAP = "The answer's changes overlap: one replaces words another change has already changed."


def place_ops(brief, answer):
    """[replace-text ops, then add-text ops] for {"changes": [{placeId, current, value}], "adds": [{afterPlace, value}]}.
    Every placeId must be a place of the brief, each current found exactly once in its place (both as it is and as the
    answer's earlier changes leave it: changes that overlap are refused), no figure of the Duration or the RUNTIME note
    changed (the brief works those out itself), the sizes within limits; else
    not_applicable (nothing changes: the ops are applied in memory first, all or none). Adds are ordered so that each one
    still names the entry it follows (in a list, the last first; two after the same entry read in the order given)."""
    if not isinstance(answer, dict): raise OpError('bad_op', 'The changes could not be read.')
    changes, adds = answer.get('changes') or [], answer.get('adds') or []
    if not isinstance(changes, list) or not isinstance(adds, list): raise OpError('bad_op', 'The changes could not be read.')
    if len(changes) > PLACE_CHANGES_MAX: raise OpError('not_applicable', f"The answer changes more than {PLACE_CHANGES_MAX} places.")
    if len(adds) > PLACE_ADDS_MAX: raise OpError('not_applicable', f"The answer adds more than {PLACE_ADDS_MAX} entries.")
    if not changes and not adds: raise OpError('not_applicable', 'The answer changes nothing.')
    ops, seen, now = [], set(), {}   # now: each place's text as the earlier changes of this answer leave it
    stated = {(id(c), k): place for place, c, k, _p in brief.statement_slots()}
    for c in changes:
        if not isinstance(c, dict): raise OpError('bad_op', 'A change could not be read.')
        pid, cur, val = c.get('placeId'), c.get('current'), c.get('value')
        if not all(isinstance(x, str) for x in (pid, cur, val)) or not cur: raise OpError('bad_op', 'A change is missing its place, its words or its new words.')
        if len(cur) > CURRENT_MAX or len(val) > VALUE_MAX: raise OpError('not_applicable', 'A change is too long.')
        slot = brief.place_slot(pid)
        if slot is None: raise OpError('not_applicable', f"The answer names a place that is not in the brief ({pid[:60]}).")
        n = slot[1][slot[2]].count(cur)
        if n != 1:
            raise OpError('not_applicable', 'The words to replace are not in that place.' if n == 0 else 'The words to replace appear more than once in that place.')
        if (pid, cur) in seen: raise OpError('not_applicable', 'The answer changes the same words twice.')
        seen.add((pid, cur))
        where = stated.get((id(slot[1]), slot[2]))
        if where and Counter(FIGURE_RX.findall(cur)) != Counter(FIGURE_RX.findall(val)):
            raise OpError('not_applicable', f"The answer changes a figure in {where}; the brief works out its runtime, word count and clips itself.")
        text = now.get(pid, slot[1][slot[2]])
        if text.count(cur) != 1: raise OpError('not_applicable', OVERLAP)
        now[pid] = text.replace(cur, val, 1)
        ops.append({'op': 'replace-text', 'place': pid, 'current': cur, 'value': val})
    placed = []
    for i, a in enumerate(adds):
        if not isinstance(a, dict): raise OpError('bad_op', 'A new entry could not be read.')
        pid, val = a.get('afterPlace'), a.get('value')
        if not isinstance(pid, str) or not isinstance(val, str) or not val.strip(): raise OpError('bad_op', 'A new entry is missing its place or its words.')
        if len(val) > VALUE_MAX: raise OpError('not_applicable', 'A new entry is too long.')
        cont, k = add_text_slot(brief, pid)
        placed.append((id(cont), k, i, {'op': 'add-text', 'afterPlace': pid, 'value': val}))
    placed.sort(key=lambda p: (p[0], -p[1], -p[2]))
    return ops + [p[3] for p in placed]
