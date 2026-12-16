"""The no-regression check (contract 2026-12-15, Part 2): apply a review's suggestions to a copy of a brief and say what
they would make worse, and the guard that applies accepted suggestions only when nothing hard gets worse.

  trial(folder, suggestions, only=None)      -> the trial-suggestions answer; never writes into the brief folder
  guarded_apply(folder, items, guard, by)    -> applies one suggestion or a set as one undo step, or refuses (would_regress)

Compared on both sides: the format checker's lines (Brief.check_lines, the installed skill's own check.py) and the engine's
own checks. After also carries the statement warnings of every step. A line is the same on both sides when its row id and
its text match, with the row's own label replaced by "<row>" and every digit by "#" (row ids survive renumbering; labels
do not). Left out of both sides, by her ruling that a longer film after review edits is not a fault: the checker's
"runtime ... is outside 15% of the reference" line, and its "runtime N s is outside the window lo-hi s" line when N is
above the window (a film below its window still counts). A checker that cannot run gives checked: false, never a pass.

Hard (blocks an accept): any new checker line at either level, any stale-figure statement warning whose statement was in
date before the change (one already out of date before, staleBefore, is never new). Soft (level judge,
soft: true; shown and sent for repair): the engine's own checks (old words left elsewhere; a quoted title or line that no
longer matches its row) and a removed row's label still named somewhere."""
import collections
import difflib
import os
import re
import shutil
import tempfile

import brief_model as bm
import suggestions as sg

EXCLUDED_RX = re.compile(r'runtime .* is outside 15% of the reference')
OVER_WINDOW_RX = re.compile(r'runtime (\d+(?:\.\d+)?) s is outside the window (\d+(?:\.\d+)?)-(\d+(?:\.\d+)?) s')


def is_excluded(text):
    """True for a checker line left out of the comparison: the drama's 15%-of-the-reference line, and a runtime above its
    window (a longer film after review edits is fine; a runtime below the window is not left out)."""
    if EXCLUDED_RX.search(text or ''): return True
    m = OVER_WINDOW_RX.search(text or '')
    return bool(m and float(m.group(1)) > float(m.group(3)))
REMOVED_MENTION_RX = re.compile(r' was removed but is still named in ')
# A note that gives figures for every hook's export is warned about after every change to the words (the other hooks'
# figures are never recomputed): a standing state of such a brief, not a regression of the change that happened to
# show it first. It is still stored on the brief by the commit; it is never counted as new.
STANDING_RX = re.compile(r"figures for (the other hooks' exports|each hook's export)")
WORD_KINDS = ('change-line', 'change-visual', 'change-overlay', 'change-place')
FILES = ('content.json', 'doc.json', 'editor.json')
STOP = set('''a an and are as at be been but by for from had has have he her hers him his i if in into is it its just me my
mine no nor not now of on or our ours out she so than that the their them then there these they this those to too up us
was we were what when where which who will with would you your yours do does did can could get got very more most much
here how all any every each one two own same such only also again off over under about after before while because just
then said says say oh yes yeah well like that's it's i'm don't way'''.split())


# ------------------------------------------------------------------------------------------------ keys and checks
def norm_key(text, label):
    """A line's text with its row's own label replaced by <row> and every digit by #."""
    t = text or ''
    if label:
        for l in sorted({label.strip(), bm.key(label)}, key=len, reverse=True):
            if l: t = t.replace(l, '<row>')
    return re.sub(r'\d', '#', t)


def _labels(brief):
    return {rid: r['label'] for rid, r in zip(brief.ids, brief.rows)}


def check_state(brief):
    """-> (items, checked, excluded, error): the checker's lines on the brief as it is in memory."""
    lines, err = brief.check_lines()
    if err: return [], False, [], err
    labels = _labels(brief)
    items, excluded = [], []
    for w in lines:
        if is_excluded(w['text']):
            excluded.append(dict(w)); continue
        items.append(dict(w, key=(w['rowId'], norm_key(w['text'], labels.get(w['rowId'])))))
    return items, True, excluded, None


def compare(before, after):
    """-> (new, fixed): the after items not on the before side, and the before items gone after (as multisets of keys)."""
    cb = collections.Counter(x['key'] for x in before)
    ca = collections.Counter(x['key'] for x in after)
    new, fixed = [], []
    seen = collections.Counter()
    for x in after:
        seen[x['key']] += 1
        if seen[x['key']] > cb[x['key']]: new.append(x)
    seen = collections.Counter()
    for x in before:
        seen[x['key']] += 1
        if seen[x['key']] > ca[x['key']]: fixed.append(x)
    return new, fixed


def is_soft_statement(text):
    return bool(REMOVED_MENTION_RX.search(text or ''))


# ------------------------------------------------------------------------------------------------ applying in order
def safe_order(brief, items):
    """items: [(suggestion resolved on brief, extra)]. Word changes and change-place first, added rows, then removals from the
    bottom up."""
    ids = brief.ids
    words = [x for x in items if x[0].get('kind') not in ('add-row', 'remove-row')]
    adds = [x for x in items if x[0].get('kind') == 'add-row']
    # Each add goes in straight after its anchor, so adds that share an anchor are applied last first: they then read in
    # the order the review gave them.
    anchor = lambda x: x[0].get('afterRowId') or ('label', x[0].get('afterRow'))
    first = {}
    for i, x in enumerate(adds): first.setdefault(anchor(x), i)
    adds = sorted(enumerate(adds), key=lambda p: (first[anchor(p[1])], -p[0]))
    adds = [x for _i, x in adds]
    rems = [x for x in items if x[0].get('kind') == 'remove-row']
    rems.sort(key=lambda x: ids.index(x[0]['rowId']) if x[0].get('rowId') in ids else -1, reverse=True)
    return words + adds + rems


def _slot_text(brief, s):
    """(where, text) of the cell or place a word change targets, before it is applied."""
    if s.get('kind') == 'change-place':
        slot = brief.place_slot(s.get('placeId'))
        return ('place', s.get('placeId')), (slot[1][slot[2]] if slot else '')
    fld = s.get('field') if s.get('field') in bm.EDIT_FIELDS else (sg.FIELD_OF_KIND.get(s.get('kind')) or 'line')
    try:
        return ('row', s.get('rowId'), fld), brief.rows[brief.index_of(s.get('rowId'))].get(fld, '')
    except bm.OpError:
        return ('row', s.get('rowId'), fld), ''


def _place_text(brief, pid):
    slot = brief.place_slot(pid)
    return slot[1][slot[2]] if slot else ''


def _place_changes(brief, ops):
    """[(placeId, text before, text after)] for the replace-text ops of one step, worked out before they run (an add-text in
    the same list moves the ids that follow it, so the texts are not read back afterwards)."""
    texts, order = {}, []
    for o in ops:
        if o.get('op') != 'replace-text': continue
        pid = o['place']
        if pid not in texts:
            texts[pid] = [_place_text(brief, pid)] * 2
            order.append(pid)
        texts[pid][1] = texts[pid][1].replace(o['current'], o['value'], 1)
    return [(pid, texts[pid][0], texts[pid][1]) for pid in order]


def run_steps(brief, items, by=None):
    """Applies [(resolved suggestion, {text, row})] in the safe order, in memory. -> (applied sids, failed, changes,
    statement warnings [{text, level, rowId, sids}], changed ids, removed ids)"""
    applied, failed, changes, stmts, changed, removed = [], [], [], [], [], []
    for s, extra in safe_order(brief, items):
        sid = s.get('id')
        try:
            ex = extra or {}
            ops, r = sg.to_ops(brief, s, ex.get('text'), ex.get('row'), ex.get('places'), ex.get('afterRows'))
            where, before = _slot_text(brief, r) if r.get('kind') in WORD_KINDS and ex.get('places') is None else (None, None)
            # a card outside the table carried out by the engine: each place it rewrites is a word change of its own
            place_recs = _place_changes(brief, ops) if ex.get('places') is not None else []
            ch, rm, warns = bm.trial_apply(brief, ops, by=by)
        except bm.OpError as e:
            failed.append({'sid': sid, 'reason': e.message}); continue
        applied.append(sid)
        for pid, was, now in place_recs:
            changes.append({'sid': sid, 'group': s.get('group') or sid, 'kind': 'change-place', 'rowId': None, 'placeId': pid,
                            'where': ('place', pid), 'before': was, 'after': now})
        rec = {'sid': sid, 'group': s.get('group') or sid, 'kind': r.get('kind'), 'rowId': r.get('rowId'), 'placeId': r.get('placeId')}
        if r.get('kind') == 'add-row':
            rec['rowId'] = ch[0] if ch else None
        if where is not None:
            rec['where'] = where
            rec['before'] = before
            if where[0] == 'place':
                slot = brief.place_slot(where[1]); rec['after'] = slot[1][slot[2]] if slot else ''
            else:
                rec['field'] = where[2]
                try: rec['after'] = brief.rows[brief.index_of(where[1])].get(where[2], '')
                except bm.OpError: rec['after'] = ''
        if not place_recs: changes.append(rec)
        for w in warns:
            stmts.append({'text': w['text'], 'level': w.get('level', 'judge'), 'rowId': w.get('rowId'), 'sids': [sid],
                          'staleBefore': bool(w.get('staleBefore'))})
        changed += [c for c in ch if c not in changed]
        removed += rm
    return applied, failed, changes, stmts, [c for c in changed if c in brief.ids], removed


# ------------------------------------------------------------------------------------------------ the engine's own checks
SPEAKER_RX = re.compile(r"^\s*[A-Z][A-Z .'’-]*:\s*")
TERM_OLD, TERM_NEW = 3, 5   # a word change is a swap of at most 3 old words for at most 5 new ones
DISTINCT_MAX = 3            # a single word is distinctive when at most this many cells and places hold it


def _tokens(text):
    t = sg.norm(SPEAKER_RX.sub('', text or ''))
    t = re.sub(r'\((?:silent|[^)]*\bs\))[^)]*\)', ' ', t)   # "(silent, 2 s)"
    return [w for w in (x.strip('.,;:!?()[]"\'*…·') for x in t.split()) if w and re.search(r'[a-z]', w)]


def _has(hay_tokens, phrase):
    return (' ' + ' '.join(phrase) + ' ') in (' ' + ' '.join(hay_tokens) + ' ')


def _content(w):
    return w not in STOP and len(w) >= 3 and not re.search(r'\d', w)


def _swaps(old, new):
    """[(i1, i2)] old spans that were swapped for other words: the differing stretches (two of them joined when one word
    or none stands between), kept only when at most TERM_OLD old words gave way to at most TERM_NEW new ones."""
    ops = [o for o in difflib.SequenceMatcher(a=old, b=new, autojunk=False).get_opcodes() if o[0] != 'equal']
    merged = []
    for tag, i1, i2, j1, j2 in ops:
        if merged and i1 - merged[-1][1] <= 1 and j1 - merged[-1][3] <= 1:
            m = merged[-1]; merged[-1] = [m[0], i2, m[2], j2]
        else:
            merged.append([i1, i2, j1, j2])
    return [(i1, i2) for i1, i2, j1, j2 in merged if 0 < i2 - i1 <= TERM_OLD and j2 - j1 <= TERM_NEW]


def removed_phrases(before, after):
    """Phrases of the old words that the new words no longer hold, around each word swap: two words or more with at least two
    content words (a swapped one among them), or one swapped content word of five letters or more."""
    old, new = _tokens(before), _tokens(after)
    out = []
    for i1, i2 in _swaps(old, new):
        for a in range(max(0, i1 - 2), i2):
            for b in range(max(a + 1, i1 + 1), min(len(old), i2 + 2) + 1):
                if not (a < i2 and b > i1): continue
                ph = old[a:b]
                if not [w for w in old[max(a, i1):min(b, i2)] if _content(w)]: continue
                if len(ph) == 1:
                    if len(ph[0]) < 5: continue
                elif sum(1 for w in ph if _content(w)) < 2:
                    continue
                if _has(new, ph): continue
                out.append(ph)
    return list({tuple(p): p for p in out}.values())


def _texts(brief):
    """[(where, name, rowId or None, text)] of every cell and place of the brief."""
    out = []
    for rid, r in zip(brief.ids, brief.rows):
        for f in bm.EDIT_FIELDS:
            if r.get(f): out.append((('row', rid, f), r['label'], rid, r[f]))
    for p in brief.places():
        out.append((('place', p['placeId']), p['name'], None, p['text']))
    return out


def _looks_in(c, w):
    """Where a change's old words are looked for: never its own cell; a picture's words only outside the table and in its own
    row (pictures share their shot vocabulary); a line's or on-screen text's words anywhere but the other rows' pictures."""
    if w == c['where']: return False
    if w[0] == 'place': return True
    if c['where'][0] == 'row' and w[1] == c['where'][1]: return True
    if c['where'][0] == 'row' and c['where'][2] == 'shot': return False
    return w[2] != 'shot'


def old_words_left(after_brief, changes):
    """For each applied word change, the longest removed phrase still present in another cell or place (a phrase of two
    words or more before a single word; then the one left in the most places; then the longest)."""
    found = []
    texts = [(w, n, rid, _tokens(t)) for w, n, rid, t in _texts(after_brief)]
    labels = _labels(after_brief)
    for c in changes:
        if 'before' not in c or c.get('before') == c.get('after'): continue
        best, rank = None, None
        for ph in removed_phrases(c['before'], c['after']):
            where = [(n, rid) for w, n, rid, toks in texts if _looks_in(c, w) and _has(toks, ph)]
            if len(ph) == 1 and sum(1 for _w, _n, _r, toks in texts if _has(toks, ph)) > DISTINCT_MAX: continue   # a common word
            r = (len(ph) > 1, len(where), len(ph), len(' '.join(ph)))
            if where and (rank is None or r > rank):
                best, rank = (ph, where), r
        if best:
            ph, where = best
            names = list(dict.fromkeys(n for n, _ in where))
            src = labels.get(c['rowId']) if c['where'][0] == 'row' else next((p['name'] for p in after_brief.places() if p['placeId'] == c['placeId']), 'a place')
            more = f" and {len(names) - 3} more" if len(names) > 3 else ''
            found.append({'text': f"\"{' '.join(ph)}\" was changed in {src} but is still in {', '.join(names[:3])}{more}.",
                          'level': 'judge', 'rowId': c['rowId'] if c['where'][0] == 'row' else next((rid for _, rid in where if rid), None),
                          'sids': [c['sid']], 'soft': True})
    return found


QUOTE_RX = re.compile(r"(?:^|(?<=[\s(\[]))['‘\"“](.+?)['’\"”](?=$|[\s.,;:)\]·!?])")


def _nq(t):
    return sg.norm(t).strip(' .,;:!?')


def quoted(text):
    return [m.group(1) for m in QUOTE_RX.finditer(text or '') if len(m.group(1).split()) >= 3]


def quote_pairs(brief):
    """[(placeId, place name, quote index, rowId, field)] where a place quotes a row's on-screen text or line."""
    pairs = []
    for p in brief.places():
        for qi, q in enumerate(quoted(p['text'])):
            nq = _nq(q)
            if not nq: continue
            for rid, r in zip(brief.ids, brief.rows):
                for f in ('overlay', 'line'):
                    if nq in sg.norm(r.get(f, '')): pairs.append((p['placeId'], p['name'], qi, rid, f))
    return pairs


def quotes_unmatched(before_brief, after_brief, changes):
    """A row's on-screen text (or line) that a place quotes, where the two matched before and no longer match."""
    out = []
    labels = _labels(after_brief)
    places = {p['placeId']: p for p in after_brief.places()}
    for pid, pname, qi, rid, f in quote_pairs(before_brief):
        if rid not in labels: continue
        p = places.get(pid)
        qs = quoted(p['text']) if p else []
        q = qs[qi] if qi < len(qs) else None
        cell = after_brief.rows[after_brief.index_of(rid)].get(f, '')
        if q is not None and _nq(q) and _nq(q) in sg.norm(cell): continue
        sids = [c['sid'] for c in changes if c.get('where') in (('row', rid, f), ('place', pid))]
        what = 'on-screen text' if f == 'overlay' else 'line'
        shown = f" '{q}'" if q else ''
        out.append({'text': f"{labels[rid]}'s {what} no longer matches what {pname} quotes{shown}.", 'level': 'judge', 'rowId': rid,
                    'sids': sids, 'soft': True})
    return out


def engine_checks(before_brief, after_brief, changes):
    return old_words_left(after_brief, changes) + quotes_unmatched(before_brief, after_brief, changes)


# ------------------------------------------------------------------------------------------------ the trial
def _copy(folder):
    tmp = tempfile.mkdtemp(prefix='vx-trial-')
    for n in FILES:
        p = os.path.join(folder, n)
        if os.path.exists(p): shutil.copyfile(p, os.path.join(tmp, n))
    return tmp


def _stmt_key(text):
    """A statement warning compared with every digit as # (its figures follow the script, so one that was stored before
    with other figures is the same warning)."""
    return re.sub(r'\d', '#', text or '')


def _stored_statements(brief):
    return {_stmt_key(w.get('text')) for w in (brief.editor.get('warnings') or []) if w.get('rowId') is None}


def _merge_statements(stmts, known=()):
    """Statement warnings once per text (sids merged). Not new: a text already stored on the brief before (digits aside),
    a standing note, and a statement whose figure was already out of date before the change (staleBefore)."""
    by = {}
    for w in stmts:
        if _stmt_key(w['text']) in known or STANDING_RX.search(w['text'] or '') or w.get('staleBefore'): continue
        k = _stmt_key(w['text'])
        if k in by:
            by[k]['sids'] += [x for x in w['sids'] if x not in by[k]['sids']]
        else:
            by[k] = dict({x: y for x, y in w.items() if x != 'staleBefore'}, sids=list(w['sids']), soft=is_soft_statement(w['text']))
    return list(by.values())


def _open(s, only):
    if only is not None and s.get('id') not in only: return False
    return (s.get('state') or 'open') == 'open'


def _group_of(s):
    return s.get('group') or s.get('id')


def _public(x):
    return {k: x.get(k) for k in ('text', 'level', 'rowId')}


def assess(base_items, b0, b, changes, stmts, known):
    """-> (new, fixed, checked, error, excluded_after): every new finding with its level, row and soft flag (no attribution)."""
    after_items, checked, excluded, err = check_state(b)
    new_c, fixed = compare(base_items, after_items) if checked else ([], [])
    new = [dict(_public(x), key=x['key'], soft=False, sids=[]) for x in new_c]
    new += [dict(w, soft=w['soft']) for w in _merge_statements(stmts, known)]
    new += engine_checks(b0, b, changes)
    return new, fixed, checked, err, excluded


def trial(folder, suggestions, only=None):
    tmp = _copy(folder)
    try:
        b0 = bm.Brief(tmp)
        base_items, checked0, excl0, err0 = check_state(b0)
        known = _stored_statements(b0)
        resolved = [sg.resolve_one(b0, s) for s in suggestions if _open(s, only)]
        skipped = [{'sid': r.get('id'), 'reason': r.get('reason') or 'Advice only.'} for r in resolved if not r.get('applicable')]
        todo = [(r, {}) for r in resolved if r.get('applicable')]
        b = bm.Brief(tmp)
        applied, failed, changes, stmts, _ch, _rm = run_steps(b, todo)
        new, fixed, checked1, err1, excl1 = assess(base_items, b0, b, changes, stmts, known)
        checked = checked0 and checked1
        attribute(tmp, new, changes, [t for t in todo if t[0].get('id') in applied], base_items, checked)
        out = {'checked': checked, 'applied': applied, 'failed': failed, 'skipped': skipped,
               'new': [{k: n.get(k) for k in ('text', 'level', 'rowId', 'sids', 'groups', 'how', 'soft')} for n in new],
               'fixed': [_public(x) for x in fixed],
               'excluded': [dict(_public(x), side='before') for x in excl0] + [dict(_public(x), side='after') for x in excl1]}
        if not checked: out['error'] = err0 or err1
        return out
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def attribute(tmp, new, changes, todo, base_items, checked):
    """sids, groups and how for each new finding: by the row a suggestion touched; else by applying each group alone to a
    fresh copy; else a combination."""
    group_of = {c['sid']: c['group'] for c in changes}
    by_row = collections.defaultdict(list)
    for c in changes:
        if c.get('rowId'): by_row[c['rowId']].append(c['sid'])
    alone = None
    for n in new:
        if n.get('sids'):
            n['how'] = 'row'
        elif n.get('rowId') in by_row:
            n['sids'] = list(by_row[n['rowId']]); n['how'] = 'row'
        else:
            if alone is None: alone = _groups_alone(tmp, todo, base_items) if checked else {}
            gs = [g for g, keys in alone.items() if n.get('key') in keys]
            if gs:
                n['sids'] = [c['sid'] for c in changes if c['group'] in gs]; n['how'] = 'group'
            else:
                n['sids'] = [c['sid'] for c in changes]; n['how'] = 'combination'
        n['groups'] = list(dict.fromkeys(group_of.get(s, s) for s in n['sids']))
        n.pop('key', None)


def _groups_alone(tmp, todo, base_items):
    """{group: set of new checker keys} with each group applied alone to a fresh copy (the copy is never saved)."""
    out = {}
    groups = list(dict.fromkeys(_group_of(s) for s, _ in todo))
    for g in groups:
        b = bm.Brief(tmp)
        run_steps(b, [(s, e) for s, e in todo if _group_of(s) == g])
        items, checked, _x, _e = check_state(b)
        if not checked: continue
        new, _f = compare(base_items, items)
        out[g] = {x['key'] for x in new}
    return out


# ------------------------------------------------------------------------------------------------ the guard
def guarded_apply(folder, items, guard=True, by=None):
    """items: [(suggestion, {text, row})]. Applies them (safe order) as one undo step. With guard, refuses with would_regress
    and saves nothing when the change would add a hard finding or the checker cannot run.
    -> {changed, removed, applied, failed, suggestions, check}"""
    b = bm.Brief(folder)
    if guard:
        b0 = bm.Brief(folder)
        base_items, checked0, _x, err0 = check_state(b0)
        known = _stored_statements(b0)
    resolved = []
    for s, e in items:
        r = sg.resolve_one(b, s)
        resolved.append((dict(s, rowId=r.get('rowId'), afterRowId=r.get('afterRowId'), placeId=r.get('placeId'),
                              place=r.get('placeId') or s.get('place')), e, r))
    todo = [(s, e) for s, e, _r in resolved]
    applied, failed, changes, stmts, changed, removed = run_steps(b, todo, by=by)
    if not applied:
        raise bm.OpError('not_applicable', failed[0]['reason'] if failed else 'Nothing could be applied.')
    lines, err = b.check_lines()
    check = None
    if guard:
        new, fixed, checked1, err1, _x = assess(base_items, b0, b, changes, stmts, known)
        checked = checked0 and checked1
        hard = [n for n in new if not n.get('soft')]
        public = [dict(_public(n), soft=bool(n.get('soft')), sids=n.get('sids') or []) for n in new]
        if not checked or hard:
            why = (err0 or err1) if not checked else None
            if why:
                public.insert(0, {'text': why, 'level': 'problem', 'rowId': None, 'soft': False, 'sids': []})
            msg = ('The change could not be checked, so it was not applied.' if not checked
                   else f"The change would make the brief worse in {len(hard)} place{'s' if len(hard) != 1 else ''}, so it was not applied.")
            raise bm.OpError('would_regress', msg, {'new': public, 'checked': checked})
        check = {'checked': True, 'new': public, 'fixed': [_public(x) for x in fixed]}
    checks = [{'rowId': None, 'level': 'judge', 'text': err}] if err else lines
    bm.commit(b, [{'rowId': w['rowId'], 'level': w['level'], 'text': w['text']} for w in stmts], checks)
    return {'changed': changed, 'removed': removed, 'applied': applied, 'failed': failed,
            'suggestions': [r for _s, _e, r in resolved], 'check': check}
