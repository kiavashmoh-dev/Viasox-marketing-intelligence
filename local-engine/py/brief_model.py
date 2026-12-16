"""A brief folder and everything done to it: rows with stable ids, facts, renumbering, label references, the derived
numbers in the brief's own statements, rebuilding doc.json, check warnings, snapshots and undo.

A brief folder:
  content.json   the skill's content JSON (only when the brief came from a run); the rows live here
  doc.json       the three-tab document JSON; for a brief that came from a .docx the rows live in its script table
  editor.json    row ids, origin, name, format, skill path, pace, week facts, the last warnings, the version counter, and
                 authored: {rowId: {field: text}} for the cells the strategist typed herself (apply --by strategist)
  versions/<n>.json   the three files' exact text before change n (undo writes them back and deletes the snapshot)
"""
import datetime
import json
import os
import re
import shutil
import stat
import tempfile

import skilllib

DRAMA_RX = re.compile(r'^S\d{2} · \d{2}')
CLIP_RX = re.compile(r'^S(\d{2}) · (\d{2})(.*)$', re.S)
SCENE_RX = re.compile(r'^SCENE (\d+)(.*)$', re.S)
BODY_RX = re.compile(r'^BODY(?:\s+(\d+)([A-Za-z]?))?(.*)$', re.S)
HOOK_RX = re.compile(r'^HOOK(?:\s+(\d+))?(.*)$', re.S)
FIELDS = ('label', 'shot', 'line', 'overlay')
EDIT_FIELDS = ('shot', 'line', 'overlay')   # a label is the brief's own: numbering, kind and references follow it
STYLE_OF_KIND = {'drama': 'Drama', 'ailifestyle': 'Lifestyle', 'animation': 'Animation', 'editing': 'Editing',
                 'gif': 'GIF', 'ugc': 'UGC', 'founder': 'Founder'}
FORMAT_OF_KIND = {'drama': 'ai-drama', 'ailifestyle': 'ai-lifestyle', 'animation': 'ai-animation', 'editing': 'editing',
                  'gif': 'gif', 'ugc': 'ugc', 'founder': 'founder'}
KIND_OF_VISUAL = [(r'AI DRAMA', 'drama'), (r'AI LIFESTYLE', 'ailifestyle'), (r'ANIMATION', 'animation'), (r'LIBRARY', 'editing'),
                  (r'SHOT / ACTION', 'ugc'), (r'ON CAMERA', 'founder'), (r'AI GENERATED / LIBRARY', 'gif')]
# The capitals that open a note ("THREE EXPORTS: ...", "RUTH: 66, ...", "LOOK: ..."): a place's readable name.
PLACE_LEAD_RX = re.compile(r"\s*([A-Z][A-Z0-9 &/'’()+.-]{1,60}?)(?:\s*\([^)]{0,40}\))?\s*(?::|—| - )")
SALES = ["black friday", "cyber monday", "prime day", "anniversary", "holiday sale", "halloween", "we made too much"]


class OpError(Exception):
    def __init__(self, code, message, extra=None):
        super().__init__(message)
        self.code, self.message = code, message
        self.extra = extra or {}   # more fields for the answer (e.g. 'new' for would_regress)


# ------------------------------------------------------------------------------------------------ small helpers
def now():
    return datetime.datetime.now().astimezone().isoformat(timespec='seconds')


def mmss(s):
    s = int(round(s))
    return f"{s // 60}:{s % 60:02d}"


def key(label):
    return label.split(' —')[0].strip()


def row_kind(label):
    l = (label or '').strip()
    if re.match(r'^HOOK\b', l, re.I): return 'hook'
    if SCENE_RX.match(l): return 'scene'
    if DRAMA_RX.match(l): return 'beat'
    if re.match(r'^BODY\b', l, re.I): return 'body'
    if l.upper().startswith('OFFER'): return 'offer'
    if l.upper().startswith('CTA'): return 'cta'
    return 'other'


def dump(obj, indent):
    return json.dumps(obj, ensure_ascii=False, indent=indent)


def show(path):
    """Clear the Mac's "hidden" mark from a file, or from a folder and everything in it, so Finder shows it. Anything that
    has stood under a name starting with a dot can carry the mark, and a rename keeps it. Never fails, and does nothing
    on a system without file flags."""
    if not hasattr(os, 'chflags'): return
    names = [path]
    if os.path.isdir(path):
        for d, ds, fs in os.walk(path):
            ds[:] = [x for x in ds if not x.startswith('.')]
            names += [os.path.join(d, n) for n in ds + fs if not n.startswith('.')]
    for p in names:
        try:
            flags = os.lstat(p).st_flags
            if flags & stat.UF_HIDDEN: os.chflags(p, flags & ~stat.UF_HIDDEN)
        except OSError: pass


def write_atomic(path, text):
    d = os.path.dirname(path)
    fd, tmp = tempfile.mkstemp(prefix='tmp-', suffix='.part', dir=d)   # no leading dot: see show()
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(text)
    os.replace(tmp, path)
    show(path)


def read_text(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def first_runtime(text):
    m = re.search(r'(?<![\d:.])(\d{1,2}):(\d{2})(?!\d)', text or '')
    return int(m.group(1)) * 60 + int(m.group(2)) if m else None


def parse_wpm(*texts):
    for t in texts:
        m = re.search(r'(\d{2,3}) (?:sung |spoken )?words a minute|(\d{2,3}) wpm', t or '')
        if m: return int(m.group(1) or m.group(2))
    return None


def product_code(product):
    p = (product or '').lower()
    if 'ankle' in p: return 'ACS'
    if 'easystretch' in p or 'easy stretch' in p: return 'ES'
    if 'compression' in p: return 'COMP'
    return 'GEN'


# ------------------------------------------------------------------------------------------------ the brief
class Brief:
    def __init__(self, folder):
        self.folder = os.path.abspath(folder)
        if not os.path.exists(os.path.join(self.folder, 'editor.json')):
            raise OpError('not_found', 'No brief was found in that folder.')
        self.raw = {}
        for n in ('content.json', 'doc.json', 'editor.json'):
            p = os.path.join(self.folder, n)
            self.raw[n] = read_text(p) if os.path.exists(p) else None
        self.editor = json.loads(self.raw['editor.json'])
        self.doc = json.loads(self.raw['doc.json'])
        self.content = json.loads(self.raw['content.json']) if self.raw['content.json'] is not None else None
        self.bl, self.db = skilllib.load(self.editor['skill'], self.folder)
        self.extra_warnings = []

    # --- rows
    @property
    def from_run(self):
        return self.content is not None

    def script_block(self):
        for tab in self.doc['tabs']:
            for b in tab['blocks']:
                if b['kind'] == 'scriptTable': return b
        raise OpError('bad_brief', 'This brief has no script table.')

    @property
    def rows(self):
        return self.content['rows'] if self.from_run else self.script_block()['rows']

    @property
    def ids(self):
        return self.editor['rowIds']

    def index_of(self, rid):
        try:
            return self.ids.index(rid)
        except ValueError:
            raise OpError('unknown_row', 'That line is no longer in the brief.')

    def title(self):
        return self.content['title'] if self.from_run else self.doc['title']

    def product(self):
        if self.from_run: return self.content.get('product', '')
        return kv_value(self.doc, 'Product')

    def duration_text(self):
        if self.from_run: return self.content.get('duration', '')
        return kv_value(self.doc, 'Duration')

    def is_drama(self):
        return self.db.is_drama(self.rows)

    # --- facts
    def model_seconds(self, rows=None):
        rows = self.rows if rows is None else rows
        pace = self.editor.get('pace') or {}
        if self.db.is_drama(rows):
            t = self.title()
            self.bl.DRAMA_PACE[t] = tuple(pace.get('drama') or (2.5, 0.6))
            self.bl.set_pace(t)
            return sum(self.bl._row_secs(r) for r in rows if DRAMA_RX.match(r['label'])) + self.bl.END_CARD_S
        wpm = pace.get('wpm') or 170
        return self.bl.scripted_words(rows) / wpm * 60

    def facts(self):
        rows = self.rows
        words = self.bl.scripted_words(rows)
        exact = self.model_seconds(rows) + (self.editor.get('runtimeOffset') or 0.0)
        drama = self.db.is_drama(rows)
        clips = sum(1 for r in rows if DRAMA_RX.match(r['label'])) if drama else sum(1 for r in rows if row_kind(r['label']) != 'scene')
        f = {'words': words, 'runtime': int(round(exact)), 'runtimeText': mmss(exact), 'clips': clips}
        if drama:
            f['spokenClips'] = sum(1 for r in rows if DRAMA_RX.match(r['label']) and r['line'].strip())
            f['scenes'] = sum(1 for r in rows if row_kind(r['label']) == 'scene')
        else:
            wpm = (self.editor.get('pace') or {}).get('wpm') or 170
            f['voice'] = words / wpm * 60
        return f

    # --- what the editor shows
    def view(self):
        rows = self.rows
        out_rows = [{'id': i, 'label': r['label'], 'kind': row_kind(r['label']), 'shot': r.get('shot', ''),
                     'line': r.get('line', ''), 'overlay': r.get('overlay', '')} for i, r in zip(self.ids, rows)]
        spoken = {id(r) for r in self.db.spoken_rows(rows)}
        script = [{'rowId': i, 'text': r['line'].strip()} for i, r in zip(self.ids, rows) if id(r) in spoken]
        f = self.facts()
        return {'id': self.editor['id'], 'name': self.editor['name'], 'formatId': self.editor['formatId'],
                'product': self.product(), 'productCode': ((self.editor.get('week') or {}).get('brief') or {}).get('product') or product_code(self.product()),
                'title': self.title(), 'origin': self.editor.get('origin', {}).get('type'),
                'rows': out_rows, 'script': script,
                'facts': {'words': f['words'], 'runtime': f['runtime'], 'runtimeText': f['runtimeText'], 'clips': f['clips']},
                'warnings': self.editor.get('warnings', []), 'canUndo': bool(list_versions(self.folder)),
                'version': self.editor.get('version', 0), 'updatedAt': self.editor.get('updatedAt')}

    # --- text fields other than row labels (for label references and statements)
    def text_slots(self):
        """[(place, container, key)] for every string that may name a row label, except the row labels themselves."""
        return [(place, cont, k) for place, cont, k, _pid in self._slots()]

    def _slots(self):
        """[(place, container, key, placeId)]: the walk behind text_slots() and places(). placeId is a stable path to the
        string (None for the script-table cells): from a run 'duration', 'bullets[1]', 'strategy[0].fields[3]'; from a .docx
        'tab[0].block[3].rows[5].value[0]', 'tab[1].block[9].items[2]', 'tab[2].block[3].groups[0].fields[1]'."""
        slots = []

        def walk(x, place, path, skip_keys=()):
            if isinstance(x, dict):
                for k, v in x.items():
                    if k in skip_keys: continue
                    if isinstance(v, str): slots.append((place, x, k, f"{path}.{k}"))
                    else: walk(v, place, f"{path}.{k}", skip_keys)
            elif isinstance(x, list):
                for i, v in enumerate(x):
                    if isinstance(v, str): slots.append((place, x, i, f"{path}[{i}]"))
                    else: walk(v, place, f"{path}[{i}]", skip_keys)

        if self.from_run:
            c = self.content
            for k, v in c.items():
                if k in ('title', 'kind', 'product', 'collection', 'rows'): continue
                place = {'duration': 'the Duration', 'bullets': 'the BEFORE YOU EXPORT notes', 'script_note': 'the script note',
                         'strategy': 'the Strategy tab', 'spec': 'the spec', 'editor_note': 'the editor note',
                         'cast': 'the Cast', 'sets': 'the Sets', 'format': 'the Format row'}.get(k, 'the brief')
                if isinstance(v, str): slots.append((place, c, k, k))
                elif k == 'strategy' and isinstance(v, list):
                    for si, sec in enumerate(v):
                        for fi, fx in enumerate((sec.get('fields') or []) if isinstance(sec, dict) else []):
                            if isinstance(fx, list) and len(fx) == 2 and all(isinstance(x, str) for x in fx):
                                slots.append((f"the Strategy tab's {fx[0]}", fx, 1, f"strategy[{si}].fields[{fi}]"))
                            else: walk(fx, place, f"strategy[{si}].fields[{fi}]")
                else: walk(v, place, k)
            for r in c['rows']:
                for k in ('shot', 'line', 'overlay'):
                    if isinstance(r.get(k), str): slots.append((r['label'], r, k, None))
        else:
            for ti, tab in enumerate(self.doc['tabs']):
                for bj, b in enumerate(tab['blocks']):
                    kd = b['kind']
                    at = f"tab[{ti}].block[{bj}]"
                    if kd in ('title', 'heading', 'readThroughLabel', 'readThrough'): continue
                    if kd == 'paragraph': slots.append((f"the {tab['title']} tab", b, 'text', f"{at}.text"))
                    elif kd == 'bullets': walk(b['items'], 'the BEFORE YOU EXPORT notes', f"{at}.items")
                    elif kd == 'kvTable':
                        for ri, r in enumerate(b['rows']):
                            walk(r['value'], 'the Format row' if r['label'].strip() == 'Format' else 'the ' + r['label'], f"{at}.rows[{ri}].value")
                    elif kd == 'scriptTable':
                        for r in b['rows']:
                            for k in ('shot', 'line', 'overlay'): slots.append((r['label'], r, k, None))
                    elif kd == 'strategyTable':
                        for gi, g in enumerate(b['groups']):
                            for fi, fx in enumerate(g['fields']):
                                slots.append((f"the Strategy tab's {fx['field']}" if fx.get('field') else 'the Strategy tab', fx, 'direction',
                                              f"{at}.groups[{gi}].fields[{fi}]"))
        return slots

    def places(self):
        """[{placeId, name, text}] for every non-empty string of the brief outside the script-table cells, on the same walk as
        text_slots(). name is readable ('BEFORE YOU EXPORT · THREE EXPORTS', 'Cast · RUTH', 'Strategy · Avatar')."""
        out, seen = [], {}
        for place, cont, k, pid in self._slots():
            if pid is None: continue
            t = cont[k]
            if not isinstance(t, str) or not t.strip(): continue
            name = self._place_name(place, pid, t)
            seen[name] = seen.get(name, 0) + 1
            if seen[name] > 1: name = f"{name} ({seen[name]})"
            out.append({'placeId': pid, 'name': name, 'text': t})
        return out

    def place_slot(self, pid):
        """(place, container, key) of a placeId, or None."""
        if not pid: return None
        for place, cont, k, p in self._slots():
            if p == pid: return place, cont, k
        return None

    def _place_name(self, place, pid, text):
        lead = PLACE_LEAD_RX.match(text or '')
        lead = lead.group(1).strip() if lead else ''
        if place.startswith("the Strategy tab's "): return 'Strategy · ' + place[len("the Strategy tab's "):]
        if self.from_run:
            m = re.match(r'^([a-z_]+)(?:\[(\d+)\])?', pid)
            k, i = m.group(1), m.group(2)
            base = {'duration': 'Duration', 'format': 'Format', 'script_note': 'Script note', 'socks': 'Socks',
                    'bullets': 'BEFORE YOU EXPORT', 'spec': 'Production Spec', 'editor_note': 'Editor Note', 'cast': 'Cast',
                    'sets': 'Sets', 'strategy': 'Strategy'}.get(k, k.replace('_', ' ').capitalize())
            if i is None: return base
            return f"{base} · {lead}" if lead else f"{base} · {int(i) + 1}"
        if place == 'the BEFORE YOU EXPORT notes': base = 'BEFORE YOU EXPORT'
        elif place == 'the Format row': base = 'Format'
        elif place.endswith(' tab'): return place[len('the '):-len(' tab')] + ' note'
        else: base = place[len('the '):] if place.startswith('the ') else place
        return f"{base} · {lead}" if lead else base

    def statement_slots(self):
        """[(place, container, key, primary)] the places that state the word count, runtime or clip count."""
        out = []
        if self.from_run:
            c = self.content
            if isinstance(c.get('duration'), str): out.append(('the Duration', c, 'duration', True))
            for i, b in enumerate(c.get('bullets', [])):
                if isinstance(b, str) and re.match(r'\s*runtime\b', b, re.I): out.append(('the RUNTIME note', c['bullets'], i, True))
            if isinstance(c.get('script_note'), str): out.append(('the script note', c, 'script_note', False))
        else:
            for tab in self.doc['tabs']:
                for b in tab['blocks']:
                    if b['kind'] == 'kvTable':
                        for r in b['rows']:
                            if r['label'].strip() == 'Duration':
                                for i in range(len(r['value'])): out.append(('the Duration', r['value'], i, True))
                    elif b['kind'] == 'bullets':
                        for i, t in enumerate(b['items']):
                            if re.match(r'\s*runtime\b', t, re.I): out.append(('the RUNTIME note', b['items'], i, True))
                    elif b['kind'] == 'paragraph' and tab['title'] == 'Script' and b['text'].strip():
                        out.append(('the script note', b, 'text', False))
        return out

    # --- rebuild doc.json from the rows
    def rebuild(self):
        if self.from_run:
            self.doc = self.bl._dialogue_layout(self.bl.build(self.content))
        else:
            rows = self.rows
            for tab in self.doc['tabs']:
                for b in tab['blocks']:
                    if b['kind'] == 'readThrough': b['text'] = self.db.readthrough(rows)
            self.doc = self.bl._dialogue_layout(self.doc)

    # --- check.py
    def check_lines(self):
        """-> (lines [{rowId, level, text}], error or None). error is set when the checker could not run (no week settings,
        a crash, a timeout); lines is then empty."""
        wk = self.editor.get('week') or {}
        entry = wk.get('brief')
        if not entry:
            return [], 'The checker was not run: this brief has no week settings.'
        lines, err = skilllib.run_check(self.editor['skill'], self.doc, entry, wk.get('shared') or {})
        if err:
            return [], err
        out = []
        for level, text in lines:
            if wk.get('guessed') and re.search(r"runtime .* (window|reference)|never says '|does not name the sale|title is not an Asana", text):
                continue
            out.append({'rowId': self.row_for_message(text), 'level': level, 'text': text})
        return out, None

    def run_check(self):
        lines, err = self.check_lines()
        if err:
            return [{'rowId': None, 'level': 'judge', 'text': err}]
        return lines

    def row_for_message(self, msg):
        best = None
        for rid, r in zip(self.ids, self.rows):
            lab = r['label'].strip()
            if not lab: continue
            cands = [lab, key(lab)]
            for c in cands:
                m = re.search(r'(?<![A-Za-z0-9])' + re.escape(c) + r'(?![0-9A-Za-z])', msg)
                if m:
                    score = (m.start(), -len(c))
                    if best is None or score < best[0]: best = (score, rid)
                    break
        return best[1] if best else None

    # --- saving
    def save(self, snapshot=True):
        texts = {'doc.json': dump(self.doc, 2), 'editor.json': None}
        if self.from_run: texts['content.json'] = dump(self.content, 1)
        if snapshot:
            vdir = os.path.join(self.folder, 'versions')
            os.makedirs(vdir, exist_ok=True)
            n = (max(list_versions(self.folder)) if list_versions(self.folder) else 0) + 1
            write_atomic(os.path.join(vdir, f'{n}.json'), json.dumps({'files': self.raw, 'at': now()}, ensure_ascii=False))
        self.editor['version'] = int(self.editor.get('version', 0)) + 1
        self.editor['updatedAt'] = now()
        texts['editor.json'] = dump(self.editor, 1)
        for n in ('content.json', 'doc.json', 'editor.json'):
            if texts.get(n) is not None: write_atomic(os.path.join(self.folder, n), texts[n])


def list_versions(folder):
    vdir = os.path.join(folder, 'versions')
    if not os.path.isdir(vdir): return []
    return sorted(int(f[:-5]) for f in os.listdir(vdir) if re.fullmatch(r'\d+\.json', f))


def kv_value(doc, label):
    for tab in doc['tabs']:
        for b in tab['blocks']:
            if b['kind'] == 'kvTable':
                for r in b['rows']:
                    if r['label'].strip() == label: return ' '.join(r['value'])
    return ''


# ------------------------------------------------------------------------------------------------ renumbering
def _num(rx, label):
    m = rx.match(label)
    return m


def label_for_insert(rows, i, hint):
    """The label of a new row at index i (already in rows), before renumbering."""
    prev = rows[i - 1] if i > 0 else None
    if hint and hint.strip(): return hint.strip()
    pk = row_kind(prev['label']) if prev else 'other'
    drama = any(DRAMA_RX.match(r['label']) for r in rows)
    if pk in ('beat', 'scene') or (drama and pk not in ('hook', 'body')): return 'S00 · 00'
    if pk == 'hook': return key(prev['label'])
    return 'BODY'


def renumber_after_insert(rows, i):
    """Gives the new row at i its number and shifts the rows after it. -> {row index: old label} of relabelled rows."""
    changed = {}

    def setl(j, new):
        if rows[j]['label'] != new:
            changed.setdefault(j, rows[j]['label']); rows[j]['label'] = new

    lab = rows[i]['label']
    k = row_kind(lab)
    if k == 'beat' or re.match(r'^S\s*$|^S\d*\s*·?\s*\d*$', lab.strip()):
        m = CLIP_RX.match(lab)
        rest = m.group(3) if m else ''
        sn, nn = None, 0
        for j in range(i - 1, -1, -1):
            lj = rows[j]['label']
            mc = CLIP_RX.match(lj)
            if mc and sn is None:
                sn = int(mc.group(1)); nn = int(mc.group(2))
            ms = SCENE_RX.match(lj)
            if ms:
                if sn is None: sn = int(ms.group(1))
                break
        if sn is None: sn = 1
        new_nn = nn + 1
        setl(i, f"S{sn:02d} · {new_nn:02d}{rest}")
        for j in range(i + 1, len(rows)):
            lj = rows[j]['label']
            if SCENE_RX.match(lj): break
            mc = CLIP_RX.match(lj)
            if mc and int(mc.group(1)) == sn and int(mc.group(2)) >= new_nn:
                setl(j, f"S{sn:02d} · {int(mc.group(2)) + 1:02d}{mc.group(3)}")
        return changed
    if k == 'scene':
        m = SCENE_RX.match(lab)
        rest = m.group(2) if m else lab[len('SCENE'):]
        pn = 0
        for j in range(i - 1, -1, -1):
            ms = SCENE_RX.match(rows[j]['label'])
            if ms: pn = int(ms.group(1)); break
        n = pn + 1
        setl(i, f"SCENE {n}{rest}")
        cur, nn = n, 0
        for j in range(i + 1, len(rows)):
            lj = rows[j]['label']
            ms = SCENE_RX.match(lj)
            if ms:
                cur = int(ms.group(1)) + 1
                setl(j, f"SCENE {cur}{ms.group(2)}"); nn = None
                continue
            mc = CLIP_RX.match(lj)
            if mc:
                if nn is not None:   # the clips that now sit in the new scene: numbered from 01
                    nn += 1; setl(j, f"S{cur:02d} · {nn:02d}{mc.group(3)}")
                else:
                    setl(j, f"S{cur:02d} · {mc.group(2)}{mc.group(3)}")
        return changed
    if k == 'body':
        m = BODY_RX.match(lab)
        rest = m.group(3) if m else ''
        if m and m.group(1):   # a hint that names its number: keep it, shift nothing
            return changed
        pb = None
        for j in range(i - 1, -1, -1):
            mb = BODY_RX.match(rows[j]['label'])
            if mb and mb.group(1): pb = int(mb.group(1)); break
        if pb is None:
            nxt = next((int(BODY_RX.match(rows[j]['label']).group(1)) for j in range(i + 1, len(rows))
                        if BODY_RX.match(rows[j]['label']) and BODY_RX.match(rows[j]['label']).group(1)), None)
            n = nxt if nxt is not None else 1
        else:
            n = pb + 1
        setl(i, f"BODY {n}{rest}")
        for j in range(i + 1, len(rows)):
            mb = BODY_RX.match(rows[j]['label'])
            if mb and mb.group(1) and int(mb.group(1)) >= n:
                setl(j, f"BODY {int(mb.group(1)) + 1}{mb.group(2)}{mb.group(3)}")
        return changed
    if k == 'hook':
        m = HOOK_RX.match(lab)
        if m and not m.group(1):
            pn = 1
            for j in range(i - 1, -1, -1):
                mh = HOOK_RX.match(rows[j]['label'])
                if mh and mh.group(1): pn = int(mh.group(1)); break
            setl(i, f"HOOK {pn}{m.group(2)}")
    return changed


def renumber_after_delete(rows, i, removed):
    """rows no longer hold the removed row, which sat at index i. -> {row index: old label}."""
    changed = {}

    def setl(j, new):
        if rows[j]['label'] != new:
            changed.setdefault(j, rows[j]['label']); rows[j]['label'] = new

    lab = removed['label']
    k = row_kind(lab)
    if k == 'beat':
        m = CLIP_RX.match(lab); sn, nn = int(m.group(1)), int(m.group(2))
        for j in range(i, len(rows)):
            lj = rows[j]['label']
            if SCENE_RX.match(lj): break
            mc = CLIP_RX.match(lj)
            if mc and int(mc.group(1)) == sn and int(mc.group(2)) > nn:
                setl(j, f"S{sn:02d} · {int(mc.group(2)) - 1:02d}{mc.group(3)}")
    elif k == 'scene':
        pn, last = None, 0
        for j in range(i - 1, -1, -1):
            lj = rows[j]['label']
            mc = CLIP_RX.match(lj)
            if mc and pn is None and last == 0: last = int(mc.group(2))
            ms = SCENE_RX.match(lj)
            if ms: pn = int(ms.group(1)); break
        cur, nn = pn, last
        for j in range(i, len(rows)):
            lj = rows[j]['label']
            ms = SCENE_RX.match(lj)
            if ms:
                cur = int(ms.group(1)) - 1; nn = None
                setl(j, f"SCENE {cur}{ms.group(2)}")
                continue
            mc = CLIP_RX.match(lj)
            if mc and cur is not None:
                if nn is not None:   # the clips of the removed scene join the scene before it
                    nn += 1; setl(j, f"S{cur:02d} · {nn:02d}{mc.group(3)}")
                else:
                    setl(j, f"S{cur:02d} · {mc.group(2)}{mc.group(3)}")
    elif k == 'body':
        m = BODY_RX.match(lab)
        if m and m.group(1):
            n = int(m.group(1))
            if not any((BODY_RX.match(r['label']) and BODY_RX.match(r['label']).group(1) and int(BODY_RX.match(r['label']).group(1)) == n) for r in rows):
                for j in range(i, len(rows)):
                    mb = BODY_RX.match(rows[j]['label'])
                    if mb and mb.group(1) and int(mb.group(1)) > n:
                        setl(j, f"BODY {int(mb.group(1)) - 1}{mb.group(2)}{mb.group(3)}")
    elif k == 'hook':
        m = HOOK_RX.match(lab)
        if m and m.group(1):
            n = int(m.group(1))
            if not any((HOOK_RX.match(r['label']) and HOOK_RX.match(r['label']).group(1) == str(n)) for r in rows):
                for j in range(len(rows)):
                    mh = HOOK_RX.match(rows[j]['label'])
                    if mh and mh.group(1) and int(mh.group(1)) > n:
                        setl(j, f"HOOK {int(mh.group(1)) - 1}{mh.group(2)}")
    return changed


# ------------------------------------------------------------------------------------------------ references
def _ref_rx(keys):
    alts = '|'.join(re.escape(k) for k in sorted(keys, key=len, reverse=True))
    return re.compile(r'(?<![A-Za-z0-9])(' + alts + r')(?![0-9A-Za-z])')


def rewrite_references(brief, mapping):
    """Replaces every exact mention of an old label key with its new key, all at once. -> [row ids whose cells changed]"""
    if not mapping: return []
    rx = _ref_rx(mapping.keys())
    touched = []
    row_ids = {id(r): rid for rid, r in zip(brief.ids, brief.rows)}
    for place, cont, k in brief.text_slots():
        t = cont[k]
        if not t: continue
        new = rx.sub(lambda m: mapping[m.group(1)], t)
        if new != t:
            cont[k] = new
            if id(cont) in row_ids: touched.append(row_ids[id(cont)])
    return touched


def find_mentions(brief, keys):
    """[(place, key)] for each text that names one of keys."""
    if not keys: return []
    rx = _ref_rx(keys)
    out = []
    for place, cont, k in brief.text_slots():
        for m in rx.finditer(cont[k] or ''):
            out.append((place, m.group(1)))
    return out


# ------------------------------------------------------------------------------------------------ statements
def update_statements(brief, old, new, hook_edits=()):
    """Brings the brief's own statements of the word count, runtime and clip count up to date where they can be matched
    safely. -> warnings [{rowId, text}] for the statements that could not be."""
    warns = []
    changed = {k for k in ('words', 'runtimeText', 'clips', 'spokenClips', 'scenes') if old.get(k) != new.get(k)}
    if not changed and not hook_edits: return warns

    def sub_num(t, n_old, n_new, follow):
        rx = re.compile(r'(?<![\d.,:])' + str(n_old) + r'(?=' + follow + r')')
        return rx.subn(str(n_new), t)

    def sub_runtime(t, place):
        rx = re.compile(r'(?<![\d:.])' + re.escape(old['runtimeText']) + r'(?![\d])')
        hits = 0

        def f(m):
            nonlocal hits
            before = t[max(0, m.start() - 24):m.start()].lower()
            if re.search(r'reference|window|first|\bat\b|from|to $', before): return m.group(0)
            if _ref_length_kept(brief, place, t, m.start(), m.group(0), old['runtimeText']): return m.group(0)
            hits += 1
            return new['runtimeText']
        return rx.sub(f, t), hits

    for place, cont, k, primary in brief.statement_slots():
        t0 = t = cont[k]
        hit = set()
        if 'words' in changed:
            t, n = sub_num(t, old['words'], new['words'], WORDS_FOLLOW)
            if n: hit.add('words')
            if 'voice' in old:
                def fv(m):
                    return mmss(first_runtime(m.group(1)) + (new['voice'] - old['voice']))
                t, n2 = re.subn(r'(?<![\d:.])(\d{1,2}:\d{2})(?= of voice)', lambda m: fv(m), t)
                if n2: hit.add('voice')
        if 'runtimeText' in changed:
            t, n = sub_runtime(t, place)
            if n: hit.add('runtimeText')
        if 'clips' in changed:
            t, n = sub_num(t, old['clips'], new['clips'], r' clips\b')
            if n: hit.add('clips')
        if 'spokenClips' in changed:
            t, n = sub_num(t, old['spokenClips'], new['spokenClips'], r' spoken clips\b')
            if n: hit.add('spokenClips')
        if 'scenes' in changed:
            t, n = sub_num(t, old['scenes'], new['scenes'], r' scenes\b')
            if n: hit.add('scenes')
        if t != t0: cont[k] = t
        if not primary: continue
        # A statement that held the old figure was rewritten above; one that could not be matched stated another figure,
        # so it was already out of date before this change (staleBefore: the no-regression check never counts it as new).
        if 'words' in changed and 'words' not in hit and re.search(r'\d+\s+(?:spoken |sung |scripted )?words\b', t0):
            warns.append({'rowId': None, 'level': 'judge', 'staleBefore': True, 'text': f"{place} states a word count that could not be matched; it is now out of date (the script has {new['words']} spoken words)."})
        if 'runtimeText' in changed and 'runtimeText' not in hit and re.search(r'\d:\d\d', t0):
            warns.append({'rowId': None, 'level': 'judge', 'staleBefore': True, 'text': f"{place} states a runtime that could not be matched; it is now out of date (about {new['runtimeText']})."})
        if 'clips' in changed and 'clips' not in hit and re.search(r'\d+ clips\b', t0):
            warns.append({'rowId': None, 'level': 'judge', 'staleBefore': True, 'text': f"{place} states a clip count that could not be matched; it is now out of date ({new['clips']} clips)."})
        mentions_hooks = re.search(r'\bhook [2-9]\b', t0, re.I)
        if mentions_hooks and ('words' in changed or hook_edits):
            warns.append({'rowId': None, 'level': 'judge', 'text': f"{place} gives figures for the other hooks' exports; those were not brought up to date."})
    if changed:
        warns += update_other_statements(brief, old, new, changed)
    return warns


# Figures stated in the rest of the brief (the Format row, the spec, the editor note, the Strategy tab, the other notes).
WORDS_FOLLOW = r'\s+(?:spoken |sung |scripted )?words\b(?!\s+(?:a|per) minute)'
NUM_FIGURES = (('words', WORDS_FOLLOW, 'words'), ('clips', r' clips\b', 'clips'),
               ('spokenClips', r' spoken clips\b', 'spoken clips'), ('scenes', r' scenes\b', 'scenes'))
RUNTIME_SAID = re.compile(r'(?:about|around|roughly|approximately|runs?|runtime|length|cut to|~|≈)\s*:?\s*$', re.I)
RUNTIME_RX = re.compile(r'(?<![\d:.])(\d{1,2}):(\d{2})(?!\d)')
OTHER_EXPORTS = re.compile(r'\bhook [2-9]\b|\bother (?:two |three )?(?:hooks|exports)\b|\b(?:each|per) export\b', re.I)


def _local(t, start):
    """The words just before a figure: back to the previous figure or the previous , ; ( at most 24 characters."""
    before = t[max(0, start - 24):start]
    return re.split(r'[\d;,(]', before)[-1].lower(), before.lower()


def _about_reference(t, start):
    """True when the figure's sentence speaks of the reference ("the reference runs 1:21 with 177 words"): such a figure
    is never warned about as a near miss (it is rewritten only by the narrower rule of _skip)."""
    return 'reference' in re.split(r'[.!?;](?=\s)', t[:start])[-1].lower()


def _skip(t, start, runtime):
    """True when the words before a figure make it something other than the brief's own figure: a reference's length, a
    time marker ('at 1:04'), a range ('from 0:10 to 0:20', '153 to 154 words'), a window."""
    loc, wide = _local(t, start)
    if 'reference' in wide: return True
    if re.search(r'\bcut to\s*$', loc): return False
    if runtime: return bool(re.search(r'window|first|\bat\b|\bfrom\b|\bto\s*$', loc))
    return bool(re.search(r'\bfrom\s*$|\bto\s*$', loc))


OWN_SAID = re.compile(r'(?:about|around|roughly|approximately|runs?|runtime|length|cut to|~|≈)(?:\s+(?:is|of))?\s*:?\s*$', re.I)


def _ref_text(brief):
    """The reference's length as m:ss (the week's ref_s), or None when the week settings were guessed (a .docx brief)."""
    wk = brief.editor.get('week') or {}
    ref = (wk.get('brief') or {}).get('ref_s')
    if wk.get('guessed') or not isinstance(ref, (int, float)) or ref <= 0: return None
    return mmss(ref)


def _ref_length_kept(brief, place, t, start, fig, own=None):
    """True when a runtime figure is the reference's length, never this brief's: it is in a text about the reference (the
    Adaptation Note, a sentence that speaks of the reference, 'reference' just before it) or it equals the week's ref_s, and
    the words just before it do not say it is this brief's runtime ('about 5:08', 'runs 5:08', a Duration that opens with
    it). Such a figure is never rewritten and never warned about, so a brief whose own runtime passes through the
    reference's length leaves the reference's length as it was. own is the brief's runtime before the change: a figure
    equal to it is not taken for the reference's length by the ref_s figure alone (with no word of the reference around
    it, nothing tells the two apart, and the brief's own statement must keep following the film)."""
    ref = _ref_text(brief)
    by_ref_s = ref is not None and fig == ref and fig != own
    about_ref = ('adaptation' in (place or '').lower() or _about_reference(t, start)
                 or 'reference' in t[max(0, start - 24):start].lower() or by_ref_s)
    if not about_ref: return False
    loc = _local(t, start)[0]
    if 'reference' in loc: return True
    if OWN_SAID.search(loc): return False
    return bool(t[:start].strip())   # a figure that opens its text (the Duration) is the brief's own


def _says(place):
    return 'say' if place.endswith(('notes', 'Sets')) else 'says'


def update_other_statements(brief, old, new, changed):
    """Brings the figures stated outside the Duration and the RUNTIME note up to date (the Format row, the spec, the editor
    note, the Strategy tab, the other notes): the old runtime text, 'N words', 'N clips', 'N spoken clips', 'N scenes' are
    rewritten where they are found exactly and the words just before them do not make them something else (_skip). A
    stated figure that could not be matched safely (the old figure in such a place, or, in a text that does not speak of
    other exports, a stated figure near the old one that is neither the old nor the new) gives a warning. A text that
    names hooks 2 to 9 is left alone and warned about when it holds an old figure. -> warnings"""
    warns = []
    prim = {(id(c), k) for _, c, k, _ in brief.statement_slots()}
    row_objs = {id(r) for r in brief.rows}
    film = 'the film' if 'scenes' in new else 'the ad'
    old_s = first_runtime(old['runtimeText'])
    for place, cont, k in brief.text_slots():
        if id(cont) in row_objs or (id(cont), k) in prim: continue
        t0 = cont[k]
        if not isinstance(t0, str) or not re.search(r'\d', t0): continue
        P = place[:1].upper() + place[1:]
        if re.search(r'\bhook [2-9]\b', t0, re.I):
            # Figures per hook ("HOOK 1 Expanded, about 3:03; HOOK 2 Longform, about 3:00"): only HOOK 1's part (the
            # cut the facts describe) is rewritten, where it holds the old figure exactly; the other hooks' figures stay,
            # with a warning every time (as for the Duration), so it does not vanish after the next change.
            h1 = re.search(r'\bhook 1\b(.*?)(?=\bhook [2-9]\b|$)', t0, re.I | re.S)
            t = t0
            if h1:
                seg = seg0 = h1.group(1)
                if 'runtimeText' in changed:
                    seg = RUNTIME_RX.sub(lambda m: new['runtimeText'] if m.group(0) == old['runtimeText'] and not _skip(seg0, m.start(), True)
                                         and not _ref_length_kept(brief, place, seg0, m.start(), m.group(0), old['runtimeText']) else m.group(0), seg)
                for f, fol, _ in NUM_FIGURES:
                    if f in changed and f in old and f in new:
                        seg = re.sub(r'(?<![\d.,:])(\d+)(?=' + fol + r')', lambda m, f=f: str(new[f]) if int(m.group(1)) == old[f] else m.group(0), seg)
                t = t0[:h1.start(1)] + seg + t0[h1.end(1):]
                if t != t0: cont[k] = t
            if RUNTIME_RX.search(t) or any(re.search(r'\d+(?=' + fol + r')', t) for _, fol, _ in NUM_FIGURES):
                warns.append({'rowId': None, 'level': 'judge', 'text': f"{P} {'give' if _says(place) == 'say' else 'gives'} figures for each hook's export; the other hooks' figures were not brought up to date."})
            continue
        near_ok = not OTHER_EXPORTS.search(t0)
        t = t0
        stale = []
        if 'runtimeText' in changed:
            t = RUNTIME_RX.sub(lambda m, t=t: new['runtimeText'] if m.group(0) == old['runtimeText'] and not _skip(t, m.start(), True)
                               and not _ref_length_kept(brief, place, t, m.start(), m.group(0), old['runtimeText']) else m.group(0), t)
            for m in RUNTIME_RX.finditer(t):
                fig = m.group(0)
                if fig == new['runtimeText']: continue
                if _ref_length_kept(brief, place, t, m.start(), fig, old['runtimeText']): continue   # the reference's own length: never stale
                v = int(m.group(1)) * 60 + int(m.group(2))
                near = (near_ok and old_s is not None and not _skip(t, m.start(), True) and not _about_reference(t, m.start()) and RUNTIME_SAID.search(_local(t, m.start())[0])
                        and abs(v - old_s) <= max(20, 0.2 * old_s))
                if fig == old['runtimeText'] or near:
                    stale.append((f"{P} still {_says(place)} {fig}; {film} is now {new['runtimeText']}.", fig != old['runtimeText']))
                    break
        for f, fol, word in NUM_FIGURES:
            if f not in changed or f not in old or f not in new: continue
            rx = re.compile(r'(?<![\d.,:])(\d+)(?=' + fol + r')')
            t = rx.sub(lambda m, t=t, f=f: str(new[f]) if int(m.group(1)) == old[f] and not _skip(t, m.start(), False) else m.group(0), t)
            for m in rx.finditer(t):
                n = int(m.group(1))
                if n == new[f]: continue
                near = near_ok and not _skip(t, m.start(), False) and not _about_reference(t, m.start()) and abs(n - old[f]) <= max(2, 0.25 * old[f])
                if n == old[f] or near:
                    have = f"{new[f]} spoken words" if f == 'words' else f"{new[f]} {word}"
                    stale.append((f"{P} still {_says(place)} {n} {word}; {'the script' if f == 'words' else film} now has {have}.", n != old[f]))
                    break
        if t != t0: cont[k] = t
        warns += [dict({'rowId': None, 'level': 'judge', 'text': x}, **({'staleBefore': True} if before else {})) for x, before in stale]
    return warns


# ------------------------------------------------------------------------------------------------ operations
ADD_TEXT_MAX = 2000


def add_text_slot(brief, pid):
    """(list, index) of the entry a new entry may follow: a place that is one string of a list of strings (Cast, Sets, the
    spec, the export notes, a value of the Format table), never a Strategy field (a name and its value) or a lone string.
    Raises not_applicable otherwise."""
    slot = brief.place_slot(pid) if isinstance(pid, str) else None
    if slot is None: raise OpError('not_applicable', 'The entry the new one follows is not in the brief.')
    _place, cont, k = slot
    if (not isinstance(cont, list) or not isinstance(k, int) or not all(isinstance(x, str) for x in cont)
            or pid.startswith('strategy') or not re.search(r'\[\d+\]$', pid)):
        raise OpError('not_applicable', 'A new entry can only follow an entry of a list (Cast, Sets, the spec, the notes).')
    return cont, k


def _record_authored(brief, rid, fld, val):
    """editor.authored[rowId][field] = the strategist's own words (an empty cell drops the entry)."""
    a = brief.editor.setdefault('authored', {})
    cell = a.setdefault(rid, {})
    if isinstance(val, str) and val.strip(): cell[fld] = val
    else: cell.pop(fld, None)
    if not cell: a.pop(rid, None)


def apply_ops(brief, ops, by=None):
    """Applies edit / insert / delete / replace-text / add-text ops in order. by='strategist' records the cells as her own words in
    editor.authored. -> (changed ids, removed ids, warnings, hook edits)"""
    changed, removed, warns, hook_edits = [], [], [], []
    rows, ids = brief.rows, brief.ids
    mine = by == 'strategist'
    for op in ops:
        kind = op.get('op')
        if kind == 'edit':
            i = brief.index_of(op.get('rowId'))
            fld = op.get('field')
            if fld not in EDIT_FIELDS: raise OpError('bad_op', 'A change can set only these cells: shot, line, overlay.')
            val = op.get('value')
            if not isinstance(val, str): raise OpError('bad_op', 'The new text is missing.')
            if rows[i].get(fld, '') != val:
                rows[i][fld] = val
                if fld == 'line' and row_kind(rows[i]['label']) == 'hook' and key(rows[i]['label']) != 'HOOK 1': hook_edits.append(ids[i])
            if mine: _record_authored(brief, ids[i], fld, val)
            changed.append(ids[i])
        elif kind == 'replace-text':
            # one exact replacement in a place outside the script table (only reachable through a suggestion)
            slot = brief.place_slot(op.get('place'))
            if slot is None: raise OpError('not_applicable', 'That place is not in the brief.')
            _place, cont, k = slot
            cur, val = op.get('current'), op.get('value')
            if not isinstance(cur, str) or not cur or not isinstance(val, str): raise OpError('bad_op', 'The words to replace or the new words are missing.')
            n = cont[k].count(cur)
            if n != 1:
                raise OpError('not_applicable', 'The words to replace are no longer in that place.' if n == 0 else 'The words to replace appear more than once in that place.')
            cont[k] = cont[k].replace(cur, val, 1)
        elif kind == 'add-text':
            # a new entry in a list place (a new set, a new cast member, a new export note), straight after the entry named
            # by afterPlace (only reachable through the engine's answer to "Apply it" on a card outside the table)
            pid = op.get('afterPlace')
            cont, k = add_text_slot(brief, pid)
            val = op.get('value')
            if not isinstance(val, str) or not val.strip(): raise OpError('bad_op', 'The new entry has no words.')
            if len(val) > ADD_TEXT_MAX: raise OpError('bad_op', 'The new entry is too long.')
            cont.insert(k + 1, val)
        elif kind == 'insert':
            after = op.get('afterRowId')
            i = 0 if after in (None, '') else brief.index_of(after) + 1
            spec = op.get('row') or {}
            new = {'label': '', 'shot': spec.get('shot') or '', 'line': spec.get('line') or '', 'overlay': spec.get('overlay') or ''}
            rows.insert(i, new)
            rid = f"r{brief.editor['nextId']}"; brief.editor['nextId'] += 1
            ids.insert(i, rid)
            new['label'] = label_for_insert(rows, i, spec.get('labelHint'))
            relab = renumber_after_insert(rows, i)
            mapping = _mapping(rows, relab, skip={i})
            if mine:
                for f in EDIT_FIELDS: _record_authored(brief, rid, f, new[f])
            changed.append(rid)
            changed.extend(ids[j] for j in relab if j != i)
            changed.extend(rewrite_references(brief, mapping))
        elif kind == 'delete':
            i = brief.index_of(op.get('rowId'))
            if len(rows) <= 1: raise OpError('bad_op', 'The last line of a script cannot be removed.')
            gone = rows.pop(i); gid = ids.pop(i)
            gkey = key(gone['label'])
            shared = any(key(r['label']) == gkey for r in rows)   # e.g. one row of a four-row HOOK 1
            relab = renumber_after_delete(rows, i, gone)
            mapping = _mapping(rows, relab)
            # mentions of the removed row's label, found before the other labels move into its place
            mentions = [] if shared or not gkey else list(dict.fromkeys(find_mentions(brief, [gkey])))
            removed.append(gid)
            (brief.editor.get('authored') or {}).pop(gid, None)
            changed.extend(ids[j] for j in relab)
            changed.extend(rewrite_references(brief, mapping))
            for place, k in mentions:
                warns.append({'rowId': None, 'level': 'judge', 'text': f"{k} was removed but is still named in {place}; that mention may now point at the wrong line."})
        else:
            raise OpError('bad_op', f"Unknown change '{kind}'.")
    seen, out = set(), []
    for c in changed:
        if c not in seen and c in ids: seen.add(c); out.append(c)
    return out, removed, warns, hook_edits


def _mapping(rows, relab, skip=()):
    m, bad = {}, set()
    for j, old in relab.items():
        if j in skip: continue
        ok, nk = key(old), key(rows[j]['label'])
        if ok == nk: continue
        if ok in m and m[ok] != nk: bad.add(ok)
        m[ok] = nk
    for b in bad: m.pop(b, None)
    return m


def trial_apply(brief, ops, by=None):
    """Applies ops in memory and brings the statements and doc.json up to date, without saving or checking.
    -> (changed ids, removed ids, statement warnings)"""
    old = brief.facts()
    changed, removed, warns, hook_edits = apply_ops(brief, ops, by=by)
    new = brief.facts()
    warns += update_statements(brief, old, new, hook_edits)
    brief.rebuild()
    return changed, removed, warns


def commit(brief, warns, checks=None):
    """Saves a brief changed by trial_apply (one snapshot, one undo step). checks: the check lines already run on it."""
    if checks is None: checks = brief.run_check()
    brief.editor['warnings'] = dedupe_warnings([{k: w.get(k) for k in ('rowId', 'level', 'text')} for w in warns] + list(checks))
    brief.save(snapshot=True)


def full_apply(brief, ops, by=None):
    changed, removed, warns = trial_apply(brief, ops, by=by)
    commit(brief, warns)
    return changed, removed


def dedupe_warnings(ws):
    """The same warning once (the same text on the same row), in the order first given."""
    seen, out = set(), []
    for w in ws:
        k = (w.get('rowId'), w.get('level'), w.get('text'))
        if k in seen: continue
        seen.add(k); out.append(w)
    return out


def undo(folder):
    vs = list_versions(folder)
    if not vs: raise OpError('nothing_to_undo', 'There is nothing to undo.')
    p = os.path.join(folder, 'versions', f'{vs[-1]}.json')
    snap = json.loads(read_text(p))['files']
    for n in ('content.json', 'doc.json', 'editor.json'):
        if snap.get(n) is not None: write_atomic(os.path.join(folder, n), snap[n])
        elif os.path.exists(os.path.join(folder, n)) and n == 'content.json': os.remove(os.path.join(folder, n))
    os.remove(p)


# ------------------------------------------------------------------------------------------------ making a brief folder
def _stage(out):
    out = os.path.abspath(out)
    if os.path.exists(out) and os.listdir(out):
        raise OpError('exists', 'A brief already exists in that folder.')
    parent = os.path.dirname(out)
    os.makedirs(parent, exist_ok=True)
    return out, tempfile.mkdtemp(prefix='import-', dir=parent)   # no leading dot: see show()


def _finish(stage, out):
    if os.path.exists(out): os.rmdir(out)
    os.replace(stage, out)
    show(out)


def _first_check(folder):
    b = Brief(folder)
    b.editor['warnings'] = dedupe_warnings(b.run_check())
    write_atomic(os.path.join(folder, 'editor.json'), dump(b.editor, 1))
    return b


def guess_week(doc, rows, kind, runtime, db):
    """Week settings for a brief that came from a .docx (the run's week.json is not there): enough for check.py to run;
    the runtime window and the sale's name are guessed, and the lines that depend on them are dropped."""
    prod = product_code(kv_value(doc, 'Product'))
    if prod == 'GEN': prod = 'COMP'
    style = STYLE_OF_KIND.get(kind, 'Other')
    text = ' '.join(r['line'] + ' ' + r['overlay'] for r in rows).lower() + ' ' + kv_value(doc, 'Format').lower()
    promo = any(key(r['label']) == 'OFFER' for r in rows) or bool(re.search(r'\bpromo\b|buy (two|2|one|1),? get', text))
    e = {'product': prod, 'style': style, 'medium': '', 'angle': '', 'campaign': 'Evergreen', 'ref_s': max(int(runtime), 1)}
    shared = {}
    if promo:
        counts = {s: text.count(s) for s in SALES}
        name = max(counts, key=counts.get) if any(counts.values()) else ''
        e.update(campaign=name.title() or 'Sale', window=[0, 100000], target=max(int(runtime), 1))
        shared['sale'] = {'name': name.title() or 'the sale', 'name_rx': re.escape(name) if name else '(?!)',
                          'hook_rx': re.escape(name) if name else '(?!)', 'season_neutral': False}
    if style == 'Drama':
        dialogue = ' '.join(r['line'] for r in rows if DRAMA_RX.match(r['label']))
        e.update(brand_spoken=max(1, len(re.findall(r'\bViasox\b', dialogue, re.I))), condition=None)
    return e, shared


def import_run(content_path, doc_path, week_path, name, format_id, out):
    content_text = read_text(content_path)
    doc_text = read_text(doc_path)
    content = json.loads(content_text)
    doc = json.loads(doc_text)
    week = json.loads(read_text(week_path)) if week_path else {}
    title = content['title']
    skill = skilllib.skill_for_format(format_id)
    out, stage = _stage(out)
    try:
        bl, db = skilllib.load(skill, stage)
        entry = (week.get('briefs') or {}).get(title)
        shared = {k: v for k, v in week.items() if k not in ('briefs', '_note')}
        drama = db.is_drama(content['rows'])
        pace = {}
        if drama:
            pace['drama'] = list((entry or {}).get('drama_pace') or (2.5, 0.6))
        else:
            pace['wpm'] = parse_wpm(content.get('duration', ''), ' '.join(content.get('spec', []) if isinstance(content.get('spec'), list) else []), ' '.join(content.get('bullets', []))) or 170
        editor = {'schema': 1, 'id': os.path.basename(out), 'name': name, 'formatId': format_id, 'skill': skill,
                  'origin': {'type': 'run', 'content': os.path.abspath(content_path), 'doc': os.path.abspath(doc_path),
                             'week': os.path.abspath(week_path) if week_path else None},
                  'title': title, 'kind': content.get('kind', 'editing'),
                  'rowIds': [f"r{i + 1}" for i in range(len(content['rows']))], 'nextId': len(content['rows']) + 1,
                  'pace': pace, 'runtimeOffset': 0.0,
                  'week': {'brief': entry, 'shared': shared, 'guessed': False} if entry else None,
                  'warnings': [], 'version': 0, 'createdAt': now(), 'updatedAt': now()}
        rebuilt = bl._dialogue_layout(bl.build(content))
        with open(os.path.join(stage, 'content.json'), 'w', encoding='utf-8') as f: f.write(content_text)
        with open(os.path.join(stage, 'doc.json'), 'w', encoding='utf-8') as f: f.write(doc_text)
        with open(os.path.join(stage, 'editor.json'), 'w', encoding='utf-8') as f: f.write(dump(editor, 1))
        b = Brief(stage)
        stated = first_runtime(content.get('duration', ''))
        if stated is not None: b.editor['runtimeOffset'] = stated - b.model_seconds()
        if not entry:
            e, sh = guess_week(doc, content['rows'], content.get('kind', ''), stated or b.model_seconds(), db)
            b.editor['week'] = {'brief': e, 'shared': dict(shared, **sh), 'guessed': True}
        w = b.run_check()
        if rebuilt != doc:
            w.insert(0, {'rowId': None, 'level': 'judge', 'text': "The run's document differs from what its content builds; the first change will rebuild it from the content."})
        b.editor['warnings'] = dedupe_warnings(w)
        write_atomic(os.path.join(stage, 'editor.json'), dump(b.editor, 1))
        _finish(stage, out)
    except Exception:
        shutil.rmtree(stage, ignore_errors=True)
        raise
    return out


def import_docx(docx_path, name, out, format_id=None):
    import docx_read
    try:
        doc = docx_read.read_document(docx_path)
    except docx_read.DocxError as e:
        raise OpError('bad_docx', str(e))
    sb = None
    for tab in doc['tabs']:
        for b in tab['blocks']:
            if b['kind'] == 'scriptTable' and sb is None: sb = b
    if sb is None: raise OpError('bad_docx', 'No script table with four columns was found in this document.')
    if not doc['title']: doc['title'] = name
    rows = sb['rows']
    is_dr = any(DRAMA_RX.match(r['label']) for r in rows)
    kind = 'drama' if is_dr else next((k for rx, k in KIND_OF_VISUAL if re.search(rx, sb['header'][1], re.I)), 'editing')
    if not format_id:
        format_id = FORMAT_OF_KIND.get(kind, 'editing')
        if kind == 'animation' and re.search(r'SUNG|LYRIC', ' '.join(sb['header']), re.I): format_id = 'ai-song'
    skill = skilllib.skill_for_format(format_id)
    out, stage = _stage(out)
    try:
        bl, db = skilllib.load(skill, stage)
        dur = kv_value(doc, 'Duration')
        pace = {}
        if is_dr:
            m = re.search(r'at (\d(?:\.\d+)?) a second', dur)
            pace['drama'] = [float(m.group(1)), 0.0] if m else [2.5, 0.6]
        else:
            spec = ' '.join(' '.join(r['value']) for tb in doc['tabs'] for b in tb['blocks'] if b['kind'] == 'kvTable' for r in b['rows'])
            pace['wpm'] = parse_wpm(dur, spec) or 170
        editor = {'schema': 1, 'id': os.path.basename(out), 'name': name, 'formatId': format_id, 'skill': skill,
                  'origin': {'type': 'docx', 'docx': os.path.abspath(docx_path)}, 'title': doc['title'], 'kind': kind,
                  'rowIds': [f"r{i + 1}" for i in range(len(rows))], 'nextId': len(rows) + 1,
                  'pace': pace, 'runtimeOffset': 0.0, 'week': None, 'warnings': [], 'version': 0,
                  'createdAt': now(), 'updatedAt': now()}
        with open(os.path.join(stage, 'doc.json'), 'w', encoding='utf-8') as f: f.write(dump(doc, 2))
        with open(os.path.join(stage, 'editor.json'), 'w', encoding='utf-8') as f: f.write(dump(editor, 1))
        b = Brief(stage)
        stated = first_runtime(dur)
        if stated is not None: b.editor['runtimeOffset'] = stated - b.model_seconds()
        e, sh = guess_week(doc, rows, kind, stated or b.model_seconds(), db)
        b.editor['week'] = {'brief': e, 'shared': sh, 'guessed': True}
        w = b.run_check()
        rt = next((x['text'] for tb in doc['tabs'] for x in tb['blocks'] if x['kind'] == 'readThrough'), None)
        if rt is None:
            w.insert(0, {'rowId': None, 'level': 'judge', 'text': 'No written-out script was found in the document; it will be written from the rows on the first change.'})
        b.editor['warnings'] = dedupe_warnings(w)
        write_atomic(os.path.join(stage, 'editor.json'), dump(b.editor, 1))
        _finish(stage, out)
    except Exception:
        shutil.rmtree(stage, ignore_errors=True)
        raise
    return out
