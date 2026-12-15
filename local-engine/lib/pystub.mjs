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
  wr(path.join(dir, 'versions', `${ed.version}.json`), { rows: ed.rows });
}

function syncDoc(dir, ed) {
  const f = path.join(dir, 'doc.json');
  if (!fs.existsSync(f)) return;
  const doc = rd(f); const t = scriptTable(doc);
  if (t) t.rows = ed.rows.map(({ label, shot, line, overlay }) => ({ label, shot, line, overlay }));
  wr(f, doc);
}

function applyOps(dir, ops) {
  const f = path.join(dir, 'editor.json'); const ed = rd(f);
  snapshot(dir, ed);
  for (const op of ops) {
    if (op.op === 'edit') {
      const r = ed.rows.find((x) => x.id === op.rowId);
      if (!r) return { ok: false, error: { message: 'That row is no longer in the brief.' } };
      if (!['shot', 'line', 'overlay'].includes(op.field)) return { ok: false, error: { message: 'That cell cannot be edited.' } };
      r[op.field] = String(op.value ?? '');
    } else if (op.op === 'insert') {
      const i = ed.rows.findIndex((x) => x.id === op.afterRowId);
      if (i < 0) return { ok: false, error: { message: 'That row is no longer in the brief.' } };
      const max = Math.max(0, ...ed.rows.map((x) => Number(x.id.slice(1)) || 0));
      const label = op.row?.labelHint || `${ed.rows[i].label} (added)`;
      ed.rows.splice(i + 1, 0, { id: `r${String(max + 1).padStart(3, '0')}`, label, kind: kindOf(label), shot: op.row?.shot || '', line: op.row?.line || '', overlay: op.row?.overlay || '' });
    } else if (op.op === 'delete') {
      const i = ed.rows.findIndex((x) => x.id === op.rowId);
      if (i < 0) return { ok: false, error: { message: 'That row is no longer in the brief.' } };
      ed.rows.splice(i, 1);
    } else return { ok: false, error: { message: `Unknown change "${op.op}".` } };
  }
  wr(f, ed); syncDoc(dir, ed);
  return { ok: true, brief: view(dir) };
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
      return applyOps(dir, Array.isArray(v) ? v : v.ops || [v]);
    }
    case 'undo': {
      const f = path.join(dir, 'editor.json'); const ed = rd(f);
      if (!ed.version) return { ok: false, error: { message: 'Nothing to undo.' } };
      const snap = rd(path.join(dir, 'versions', `${ed.version}.json`));
      fs.rmSync(path.join(dir, 'versions', `${ed.version}.json`));
      ed.rows = snap.rows; ed.version -= 1; wr(f, ed); syncDoc(dir, ed);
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
      const suggestions = (rv.suggestions || []).map((s) => {
        const row = ed.rows.find((r) => r.label === (s.kind === 'add-row' ? s.afterRow || s.row : s.row));
        const field = s.field || 'line';
        const found = row && s.current ? String(row[field] || '').includes(s.current) : false;
        const kind = s.kind;
        const canApply = kind === 'instruction' ? false : kind === 'add-row' || kind === 'remove-row' ? !!row : found;
        return { ...s, rowId: row?.id, afterRowId: kind === 'add-row' ? row?.id : s.afterRowId, field, applicable: canApply && (kind === 'remove-row' || s.proposed != null) };
      });
      return { ok: true, suggestions };
    }
    case 'apply-suggestion': {
      const s = JSON.parse(a.suggestion);
      const text = typeof a.text === 'string' ? a.text : null;
      if (s.kind === 'remove-row') return applyOps(dir, [{ op: 'delete', rowId: s.rowId }]);
      if (s.kind === 'add-row') {
        let row = { line: text ?? s.proposed ?? '' };
        if (text) { try { const j = JSON.parse(text); if (j && typeof j === 'object') row = j; } catch { /* plain text */ } }
        return applyOps(dir, [{ op: 'insert', afterRowId: s.afterRowId || s.rowId, row }]);
      }
      const ed = rd(path.join(dir, 'editor.json')); const r = ed.rows.find((x) => x.id === s.rowId);
      if (!r) return { ok: false, error: { message: 'That row is no longer in the brief.' } };
      const field = s.field || 'line';
      let value = text;
      if (value == null) {
        if (s.proposed == null) return { ok: false, error: { message: 'This suggestion has no ready text; accept it with a note.' } };
        value = s.current && r[field].includes(s.current) ? r[field].replace(s.current, s.proposed) : s.proposed;
      }
      return applyOps(dir, [{ op: 'edit', rowId: s.rowId, field, value }]);
    }
    default: return { ok: false, error: { message: `Unknown command ${a._}.` } };
  }
}
