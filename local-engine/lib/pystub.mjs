// DEVELOPMENT STAND-IN for py/brief_ops.py, used only when VX_PY_STUB=1.
// It keeps the command contract (same commands, same JSON answers) with simple logic:
// no renumbering, no brieflib word counts, no check.py. The real program replaces all of it.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { childEnv } from './config.mjs';

const KIND_RX = [[/^HOOK/i, 'hook'], [/^SCENE/i, 'scene'], [/^S\d+\s*·/, 'beat'], [/^BODY/i, 'body'], [/^OFFER/i, 'offer'], [/^CTA/i, 'cta']];
const kindOf = (label) => (KIND_RX.find(([rx]) => rx.test(label || '')) || [null, 'other'])[1];

function argv(args) {
  const o = { _: args[0] };
  for (let i = 1; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const k = args[i].slice(2);
      const v = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : true;
      o[k] = v;
    }
  }
  return o;
}

const rd = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const wr = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2));

function scriptTable(doc) {
  for (const t of doc.tabs || []) for (const b of t.blocks || []) if (b.kind === 'scriptTable') return b;
  return null;
}

function rowsFrom(content, doc) {
  const src = content?.rows || scriptTable(doc)?.rows || [];
  let n = 0;
  return src.map((r) => ({ id: `r${String(++n).padStart(3, '0')}`, label: r.label || '', kind: kindOf(r.label), shot: r.shot || '', line: r.line || '', overlay: r.overlay || '' }));
}

function view(dir) {
  const ed = rd(path.join(dir, 'editor.json'));
  const spoken = ed.rows.filter((r) => r.line && r.line.trim());
  const words = spoken.reduce((a, r) => a + r.line.replace(/^[A-Z][A-Z .'-]+:\s*/, '').split(/\s+/).filter(Boolean).length, 0);
  const secs = Math.round(words / 3);
  return {
    id: path.basename(dir), name: ed.name, formatId: ed.formatId, product: ed.product,
    rows: ed.rows,
    script: spoken.map((r) => ({ rowId: r.id, text: r.line })),
    facts: { words, runtime: `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`, clips: ed.rows.length },
    warnings: [{ text: 'Development stand-in: word count and runtime are rough; checks were not run.' }],
    canUndo: (ed.version || 0) > 0,
    version: ed.version || 0,
  };
}

function snapshot(dir, ed) {
  fs.mkdirSync(path.join(dir, 'versions'), { recursive: true });
  ed.version = (ed.version || 0) + 1;
  const c = path.join(dir, 'content.json');
  wr(path.join(dir, 'versions', `${ed.version}.json`), { rows: ed.rows, ...(fs.existsSync(c) ? { content: fs.readFileSync(c, 'utf8') } : {}) });
}

function syncDoc(dir, ed) {
  const f = path.join(dir, 'doc.json');
  if (!fs.existsSync(f)) return;
  const doc = rd(f); const t = scriptTable(doc);
  if (t) t.rows = ed.rows.map(({ label, shot, line, overlay }) => ({ label, shot, line, overlay }));
  wr(f, doc);
}

function applyOps(dir, ops, by = null) {
  const f = path.join(dir, 'editor.json'); const ed = rd(f);
  snapshot(dir, ed);
  const changed = [];
  for (const op of ops) {
    if (op.op === 'edit') {
      const r = ed.rows.find((x) => x.id === op.rowId);
      if (!r) return { ok: false, error: { message: 'That row is no longer in the brief.' } };
      if (!['shot', 'line', 'overlay'].includes(op.field)) return { ok: false, error: { message: 'That cell cannot be edited.' } };
      r[op.field] = String(op.value ?? '');
      changed.push(r.id);
      if (by === 'strategist') { ed.authored = ed.authored || {}; ed.authored[r.id] = { ...(ed.authored[r.id] || {}), [op.field]: r[op.field] }; }
    } else if (op.op === 'replace-text') {
      const c = path.join(dir, 'content.json'); const content = rd(c);
      const slot = placeSlot(content, op.place);
      if (!slot || slot.text.split(op.current).length !== 2) return { ok: false, error: { code: 'not_applicable', message: 'The words are not found once in that place.' } };
      slot.set(slot.text.replace(op.current, op.value));
      wr(c, content);
    } else if (op.op === 'add-text') {
      // a new entry after an entry of a list place (only through apply-suggestion --places)
      const c = path.join(dir, 'content.json'); const content = rd(c);
      const at = listSlot(content, op.afterPlace);
      if (!at || typeof op.value !== 'string' || !op.value.trim()) return { ok: false, error: { code: 'not_applicable', message: 'A new entry can only follow an entry of a list.' } };
      at.arr.splice(at.i + 1, 0, op.value);
      wr(c, content);
    } else if (op.op === 'insert') {
      const i = ed.rows.findIndex((x) => x.id === op.afterRowId);
      if (i < 0) return { ok: false, error: { message: 'That row is no longer in the brief.' } };
      const max = Math.max(0, ...ed.rows.map((x) => Number(x.id.slice(1)) || 0));
      const label = op.row?.labelHint || `${ed.rows[i].label} (added)`;
      const nid = `r${String(max + 1).padStart(3, '0')}`;
      ed.rows.splice(i + 1, 0, { id: nid, label, kind: kindOf(label), shot: op.row?.shot || '', line: op.row?.line || '', overlay: op.row?.overlay || '' });
      changed.push(nid);
      if (by === 'strategist') { ed.authored = ed.authored || {}; ed.authored[nid] = Object.fromEntries(['shot', 'line', 'overlay'].filter((k) => op.row?.[k]).map((k) => [k, op.row[k]])); }
    } else if (op.op === 'delete') {
      const i = ed.rows.findIndex((x) => x.id === op.rowId);
      if (i < 0) return { ok: false, error: { message: 'That row is no longer in the brief.' } };
      ed.rows.splice(i, 1);
      if (ed.authored) delete ed.authored[op.rowId];
    } else return { ok: false, error: { message: `Unknown change "${op.op}".` } };
  }
  wr(f, ed); syncDoc(dir, ed);
  return { ok: true, brief: view(dir), changed };
}

// The stand-in's places: every string of content.json outside the rows, by its key path (bullets[1], spec[2]…).
function placeList(content) {
  const out = [];
  for (const [k, v] of Object.entries(content || {})) {
    if (k === 'rows' || k === 'kind' || k === 'product') continue;
    if (typeof v === 'string' && v.trim()) out.push({ placeId: k, name: k, text: v });
    else if (Array.isArray(v)) v.forEach((x, i) => { if (typeof x === 'string' && x.trim()) out.push({ placeId: `${k}[${i}]`, name: `${k} ${i + 1}`, text: x }); });
  }
  return out;
}

function placeSlot(content, pid) {
  const m = /^(\w+)(?:\[(\d+)\])?$/.exec(String(pid || ''));
  if (!m) return null;
  const [, k, i] = m;
  if (i == null) return typeof content[k] === 'string' ? { text: content[k], set: (t) => { content[k] = t; } } : null;
  const arr = content[k];
  return Array.isArray(arr) && typeof arr[i] === 'string' ? { text: arr[i], set: (t) => { arr[i] = t; } } : null;
}

// The list and index of an entry a new entry may follow (sets[2], cast[0]…; never a lone string).
function listSlot(content, pid) {
  const m = /^(\w+)\[(\d+)\]$/.exec(String(pid || ''));
  if (!m || m[1] === 'strategy') return null;
  const arr = content[m[1]]; const i = Number(m[2]);
  return Array.isArray(arr) && typeof arr[i] === 'string' && arr.every((x) => typeof x === 'string') ? { arr, i } : null;
}

// The ops for the engine's answer on a card outside the table, checked first (nothing applies when one fails).
function placeOps(dir, ans) {
  const c = path.join(dir, 'content.json');
  const content = fs.existsSync(c) ? rd(c) : {};
  const changes = Array.isArray(ans?.changes) ? ans.changes : []; const adds = Array.isArray(ans?.adds) ? ans.adds : [];
  if (!changes.length && !adds.length) return { error: 'The answer changes nothing.' };
  if (changes.length > 12 || adds.length > 6) return { error: 'The answer changes too much.' };
  for (const x of changes) {
    const slot = placeSlot(content, x?.placeId);
    if (!slot || typeof x.current !== 'string' || !x.current || slot.text.split(x.current).length !== 2 || typeof x.value !== 'string') return { error: 'The words to replace are not found once in that place.' };
  }
  for (const x of adds) if (!listSlot(content, x?.afterPlace) || typeof x.value !== 'string' || !x.value.trim()) return { error: 'A new entry can only follow an entry of a list.' };
  const order = adds.map((x, k) => ({ x, k, i: Number(/\[(\d+)\]$/.exec(x.afterPlace)[1]), list: x.afterPlace.replace(/\[\d+\]$/, '') }))
    .sort((a, b) => a.list.localeCompare(b.list) || b.i - a.i || b.k - a.k);
  return { ops: [...changes.map((x) => ({ op: 'replace-text', place: x.placeId, current: x.current, value: x.value })), ...order.map(({ x }) => ({ op: 'add-text', afterPlace: x.afterPlace, value: x.value }))] };
}

const STUB_CAP = 34;
const words = (t) => String(t || '').split(/\s+/).filter(Boolean).length;
// The stand-in's checker: a picture over the cap, and (on a drama) a picture that does not start AI/REAL/CARD.
function stubProblems(ed, row) {
  const out = [];
  const drama = ed.rows.some((r) => /^S\d+\s*·/.test(r.label));
  if (words(row.shot) > STUB_CAP) out.push(`${row.label}: picture over ${STUB_CAP} words (${words(row.shot)})`);
  if (drama && /^S\d+\s*·/.test(row.label) && row.shot && !/^(AI|REAL|CARD)\b/.test(row.shot)) out.push(`${row.label}: picture must start with AI, REAL or CARD`);
  return out;
}

function resolveOne(dir, ed, s) {
  const kind = s.kind;
  if (kind === 'change-place') {
    const content = fs.existsSync(path.join(dir, 'content.json')) ? rd(path.join(dir, 'content.json')) : {};
    const slot = placeSlot(content, s.place || s.placeId);
    const once = slot && s.current && slot.text.split(s.current).length === 2;
    return { ...s, rowId: null, afterRowId: null, placeId: once ? (s.place || s.placeId) : null, applicable: !!once && s.proposed != null, ...(once ? {} : { reason: 'That place was not found in the brief: advice only.' }) };
  }
  const row = (s.rowId && ed.rows.find((r) => r.id === (kind === 'add-row' ? s.afterRowId || s.rowId : s.rowId))) || ed.rows.find((r) => r.label === (kind === 'add-row' ? s.afterRow || s.row : s.row));
  const field = s.field || 'line';
  if (kind === 'add-row') {
    const ok = !!row && !!(s.cells && typeof s.cells.shot === 'string' && s.cells.shot.trim());
    return { ...s, rowId: null, afterRowId: row?.id ?? null, field, applicable: ok, ...(ok ? {} : { reason: 'The new row has no picture: advice only.' }) };
  }
  const found = row && s.current ? String(row[field] || '').includes(s.current) : false;
  const canApply = kind === 'instruction' ? false : kind === 'remove-row' ? !!row : found;
  const her = !!(row && ed.authored && ed.authored[row.id] && Object.keys(ed.authored[row.id]).length);
  return { ...s, rowId: row?.id, afterRowId: s.afterRowId, field, applicable: canApply && (kind === 'remove-row' || s.proposed != null), ...(her ? { herWords: true } : {}) };
}

// The ops for one resolved suggestion (text: the engine's words for a note; row: an added row's whole row).
function opsFor(ed, s, text, row) {
  if (s.kind === 'remove-row') return [{ op: 'delete', rowId: s.rowId }];
  if (s.kind === 'add-row') {
    const cells = row || s.cells;
    if (!cells || !String(cells.shot || '').trim()) return null;
    return [{ op: 'insert', afterRowId: s.afterRowId || s.rowId, row: { shot: cells.shot || '', line: cells.line || '', overlay: cells.overlay || '' } }];
  }
  if (s.kind === 'change-place') return s.placeId ? [{ op: 'replace-text', place: s.placeId, current: s.current, value: text ?? s.proposed }] : null;
  const r = ed.rows.find((x) => x.id === s.rowId);
  if (!r) return null;
  const field = s.field || 'line';
  let value = text;
  if (value == null) {
    if (s.proposed == null) return null;
    value = s.current && r[field].includes(s.current) ? r[field].replace(s.current, s.proposed) : s.proposed;
  }
  return [{ op: 'edit', rowId: s.rowId, field, value }];
}

// What applying these ops would add, tried on a copy of the rows: [{text, level, rowId, sids}].
function tryOps(ed, steps) {
  const rows = ed.rows.map((r) => ({ ...r }));
  const out = [];
  let n = 0;
  for (const { sid, ops } of steps) {
    for (const op of ops) {
      let row = null;
      if (op.op === 'edit') { row = rows.find((x) => x.id === op.rowId); if (row) row[op.field] = op.value; }
      else if (op.op === 'insert') {
        const i = rows.findIndex((x) => x.id === op.afterRowId);
        row = { id: `new${++n}`, label: `${rows[i]?.label || ''} (added)`, ...op.row };
        rows.splice(i + 1, 0, row);
      }
      if (!row) continue;
      const was = ed.rows.find((x) => x.id === row.id);
      const before = new Set(was ? stubProblems(ed, was) : []);
      for (const t of stubProblems({ rows }, row)) if (!before.has(t)) out.push({ text: t, level: 'problem', rowId: row.id, sids: [sid], groups: [], how: 'row', soft: false });
    }
  }
  return out;
}

export async function runStub(cfg, args, input) {
  const a = argv(args);
  const dir = a.brief || a.out;
  switch (a._) {
    case 'import-run': {
      fs.mkdirSync(a.out, { recursive: true });
      const content = rd(a.content); const doc = rd(a.doc);
      wr(path.join(a.out, 'content.json'), content); wr(path.join(a.out, 'doc.json'), doc);
      wr(path.join(a.out, 'editor.json'), { name: a.name, formatId: a.format, product: content.product || '', origin: 'batch', version: 0, rows: rowsFrom(content, doc) });
      return { ok: true, brief: view(a.out) };
    }
    case 'import-docx': return { ok: false, error: { message: 'Reading a .docx needs the real brief program.' } };
    case 'open': return { ok: true, brief: view(dir) };
    case 'apply': {
      const raw = a.ops === '-' ? input : fs.readFileSync(a.ops, 'utf8');
      const v = JSON.parse(raw);
      const ops = Array.isArray(v) ? v : v.ops || [v];
      if (ops.some((o) => o && o.op === 'add-text')) return { ok: false, error: { code: 'bad_op', message: 'A new entry outside the table comes only from the engine.' } };
      return applyOps(dir, ops, a.by === 'strategist' ? 'strategist' : null);
    }
    case 'places': {
      const f = path.join(dir, 'content.json');
      return { ok: true, places: fs.existsSync(f) ? placeList(rd(f)) : [] };
    }
    case 'trial-suggestions': {
      const ed = rd(path.join(dir, 'editor.json')); const rv = rd(a.review);
      const only = typeof a.only === 'string' ? new Set(a.only.split(',')) : null;
      const open = (rv.suggestions || []).filter((s) => (!only || only.has(s.id)) && (!s.state || s.state === 'open'));
      const res = open.map((s) => resolveOne(dir, ed, s));
      const steps = []; const skipped = [];
      for (const r of res) {
        const ops = r.applicable ? opsFor(ed, r, null, null) : null;
        if (ops) steps.push({ sid: r.id, ops }); else skipped.push({ sid: r.id, reason: r.reason || 'Advice only.' });
      }
      const fresh = tryOps(ed, steps);
      for (const n of fresh) n.groups = [...new Set(n.sids.map((sid) => (open.find((x) => x.id === sid) || {}).group || sid))];
      return { ok: true, checked: true, applied: steps.map((x) => x.sid), failed: [], skipped, new: fresh, fixed: [], excluded: [] };
    }
    case 'apply-suggestions': {
      const ed = rd(path.join(dir, 'editor.json'));
      const raw = a.suggestions === '-' ? input : a.suggestions;
      const list = JSON.parse(raw);
      const res = (Array.isArray(list) ? list : list.suggestions || []).map((s) => resolveOne(dir, ed, s));
      const steps = res.map((r) => ({ sid: r.id, ops: r.applicable ? opsFor(ed, r, null, null) : null })).filter((x) => x.ops);
      if (!steps.length) return { ok: false, error: { code: 'not_applicable', message: 'None of these can be applied.' } };
      if (a.guard === true) {
        const fresh = tryOps(ed, steps);
        if (fresh.length) return { ok: false, error: { code: 'would_regress', message: 'The change would make the brief worse, so it was not applied.' }, new: fresh, checked: true };
      }
      const out = applyOps(dir, steps.flatMap((x) => x.ops));
      if (!out.ok) return out;
      return { ...out, applied: steps.map((x) => x.sid), failed: [], removed: [], suggestions: res, check: a.guard === true ? { checked: true, new: [], fixed: [] } : null };
    }
    case 'undo': {
      const f = path.join(dir, 'editor.json'); const ed = rd(f);
      if (!ed.version) return { ok: false, error: { message: 'Nothing to undo.' } };
      const snap = rd(path.join(dir, 'versions', `${ed.version}.json`));
      fs.rmSync(path.join(dir, 'versions', `${ed.version}.json`));
      ed.rows = snap.rows; ed.version -= 1; wr(f, ed); syncDoc(dir, ed);
      if (typeof snap.content === 'string') fs.writeFileSync(path.join(dir, 'content.json'), snap.content);
      return { ok: true, brief: view(dir) };
    }
    case 'context': {
      const ed = rd(path.join(dir, 'editor.json'));
      const i = ed.rows.findIndex((x) => x.id === a.row);
      if (i < 0) return { ok: false, error: { message: 'That row is no longer in the brief.' } };
      const n = Number(a.around) || 3;
      return { ok: true, row: ed.rows[i], before: ed.rows.slice(Math.max(0, i - n), i), after: ed.rows.slice(i + 1, i + 1 + n) };
    }
    case 'export': {
      const ed = rd(path.join(dir, 'editor.json'));
      const tmp = path.join(dir, 'export'); const json = path.join(tmp, 'json');
      fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(json, { recursive: true });
      fs.copyFileSync(path.join(dir, 'doc.json'), path.join(json, 'brief.json'));
      const renderer = path.join(cfg.skillsDir, 'weekly-scripts', 'scripts', 'render-briefs.mjs');
      const r = spawnSync(cfg.node, [renderer, json, tmp], { env: childEnv(cfg), encoding: 'utf8' });
      const docx = fs.readdirSync(tmp).find((x) => x.endsWith('.docx'));
      if (!docx) return { ok: false, error: { message: `The renderer made no file. ${(r.stderr || '').slice(-300)}` } };
      return { ok: true, path: path.join(tmp, docx), name: ed.name };
    }
    case 'resolve-suggestions': {
      const ed = rd(path.join(dir, 'editor.json')); const rv = rd(a.review);
      const suggestions = (rv.suggestions || []).map((s) => resolveOne(dir, ed, s));
      return { ok: true, suggestions, applicable: suggestions.filter((x) => x.applicable).length };
    }
    case 'apply-suggestion': {
      const ed = rd(path.join(dir, 'editor.json'));
      const s = resolveOne(dir, ed, JSON.parse(a.suggestion));
      const before = new Set(ed.rows.map((r) => r.id));
      const added = (out) => out.brief.rows.filter((r) => !before.has(r.id)).map((r) => r.id);
      if (typeof a.places === 'string') {
        const p = placeOps(dir, JSON.parse(a.places));
        if (p.error) return { ok: false, error: { code: 'not_applicable', message: p.error } };
        const out = applyOps(dir, p.ops);
        return out.ok ? { ...out, removed: [], suggestion: s, added: [], ...(a.guard === true ? { check: { checked: true, new: [], fixed: [] } } : {}) } : out;
      }
      if (s.kind === 'add-row' && typeof a['after-rows'] === 'string' && s.afterRowId) {
        // after the last of the rows the review's earlier adds after the same row became (the review's order)
        const ids = ed.rows.map((r) => r.id); const at = ids.indexOf(s.afterRowId);
        const later = JSON.parse(a['after-rows']).map((x) => ids.indexOf(x)).filter((k) => k > at);
        if (later.length) s.afterRowId = ids[Math.max(...later)];
      }
      const text = typeof a.text === 'string' ? a.text : null;
      let row = null;
      if (typeof a.row === 'string') { const j = JSON.parse(a.row); row = j && j.row ? j.row : j; }
      if (s.kind === 'add-row' && text) { try { const j = JSON.parse(text); if (j && typeof j === 'object') row = j; } catch { /* plain text */ } }
      const ops = opsFor(ed, s, s.kind === 'add-row' ? null : text, row);
      if (!ops) return { ok: false, error: { code: 'not_applicable', message: s.reason || 'This suggestion has no ready text; accept it with a note.' } };
      if (a.guard === true) {
        const fresh = tryOps(ed, [{ sid: s.id, ops }]);
        if (fresh.length) return { ok: false, error: { code: 'would_regress', message: 'The change would make the brief worse, so it was not applied.' }, new: fresh, checked: true };
      }
      const out = applyOps(dir, ops);
      return out.ok ? { ...out, removed: [], suggestion: s, added: added(out), ...(a.guard === true ? { check: { checked: true, new: [], fixed: [] } } : {}) } : out;
    }
    default: return { ok: false, error: { message: `Unknown command ${a._}.` } };
  }
}
