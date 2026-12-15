"""Places a review's suggestions (REVIEW.json, see the review skill's report-format.md) on the brief's rows, and turns one
accepted suggestion into an edit / insert / delete op."""
import re

from brief_model import OpError, key, DRAMA_RX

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


def resolve_one(brief, s):
    out = dict(s)
    kind = s.get('kind')
    field = s.get('field') or FIELD_OF_KIND.get(kind)
    current = s.get('current') or ''
    rows, ids = brief.rows, brief.ids
    out['rowId'] = None
    out['afterRowId'] = None
    out['applicable'] = False

    def by_words(fld):
        if not norm(current): return []
        return [i for i, r in enumerate(rows) if norm(current) in norm(r.get(fld, ''))]

    if kind == 'add-row':
        cand = _find_label(brief, s.get('afterRow'))
        if len(cand) >= 1:
            out['afterRowId'] = ids[cand[-1]]
            out['applicable'] = 'proposed' in s and s.get('proposed') is not None
            if not out['applicable']: out['reason'] = 'No new words were given: advice only.'
        else:
            out['reason'] = 'The line it follows was not found in the brief.'
        return out

    fld = field or 'line'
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


def to_ops(brief, s, text=None):
    """The ops for one accepted suggestion (resolved first). text replaces the suggestion's own proposed words."""
    r = resolve_one(brief, s)
    words = text if text is not None else r.get('proposed')
    kind = r.get('kind')
    if kind == 'remove-row':
        if not r.get('rowId'): raise OpError('not_applicable', r.get('reason') or 'That line was not found.')
        return [{'op': 'delete', 'rowId': r['rowId']}], r
    if kind == 'add-row':
        if not r.get('afterRowId'): raise OpError('not_applicable', r.get('reason') or 'The line it follows was not found.')
        if words is None: raise OpError('not_applicable', 'No new words were given.')
        fld = r.get('field') or 'line'
        row = {'shot': '', 'line': '', 'overlay': ''}
        row[fld if fld in row else 'line'] = words
        if r.get('labelHint'): row['labelHint'] = r['labelHint']
        return [{'op': 'insert', 'afterRowId': r['afterRowId'], 'row': row}], r
    if kind in FIELD_OF_KIND or (kind == 'instruction' and text is not None and r.get('rowId')):
        if not r.get('rowId'): raise OpError('not_applicable', r.get('reason') or 'That line was not found.')
        if words is None: raise OpError('not_applicable', r.get('reason') or 'No new words were given.')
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
