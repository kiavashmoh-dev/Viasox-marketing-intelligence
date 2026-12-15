// Briefs the editor works on: list, open, change, regenerate with the engine, import a .docx, export.
// Every brief operation goes through py/brief_ops.py; this file adds ids, a lock per brief, a small
// meta.json for the list, the engine session used for regenerations, and per-brief events.
import fs from 'node:fs';
import path from 'node:path';
import { brief as py } from './py.mjs';
import { err } from './http.mjs';
import { newId, readJsonFile, writeJsonFile, withLock, nowIso } from './store.mjs';
import { logFor } from './events.mjs';
import { split, fill, dataBlock } from './prompts.mjs';
import { FORMATS, isFormat, skillFor, ruleFiles } from './formats.mjs';
import { parseAnswer } from './engine/index.mjs';

const FIELD_OF_TARGET = { line: 'line', visual: 'shot', overlay: 'overlay' };
const SHORT = 4000;

export function briefEvents(ctx, id) {
  return logFor(`brief:${id}`, path.join(ctx.ws.briefDir(id), 'events.jsonl'));
}

export function metaOf(ctx, id) {
  return readJsonFile(path.join(ctx.ws.briefDir(id), 'meta.json'), null);
}

function exists(ctx, id) {
  const dir = ctx.ws.briefDir(id);
  if (!fs.existsSync(path.join(dir, 'editor.json'))) throw err(404, 'not_found', 'That brief is not in the workspace.');
  return dir;
}

// Keeps meta.json (what GET /briefs lists) in step with the brief the program returned.
export function remember(ctx, id, brief, extra = {}) {
  const dir = ctx.ws.briefDir(id);
  const prev = readJsonFile(path.join(dir, 'meta.json'), {});
  const meta = {
    ...prev, ...extra,
    id,
    name: brief.name ?? prev.name,
    formatId: brief.formatId ?? prev.formatId ?? null,
    product: brief.product ?? prev.product ?? '',
    updatedAt: nowIso(),
    words: brief.facts?.words ?? prev.words ?? null,
    runtime: brief.facts?.runtime ?? prev.runtime ?? null,
  };
  writeJsonFile(path.join(dir, 'meta.json'), meta);
  return meta;
}

function shape(id, brief) { return { ...brief, id }; }

export async function listBriefs(ctx) {
  const out = [];
  for (const id of ctx.ws.list('brief')) {
    const m = metaOf(ctx, id);
    if (!m) continue;
    out.push({ id, name: m.name, formatId: m.formatId, product: m.product, origin: m.origin || null, updatedAt: m.updatedAt, words: m.words, runtime: m.runtime, ...(m.reviewId ? { reviewId: m.reviewId } : {}) });
  }
  out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return { briefs: out };
}

export async function openBrief(ctx, id) {
  const dir = exists(ctx, id);
  const r = await py(ctx.cfg, ['open', '--brief', dir]);
  remember(ctx, id, r.brief);
  return { brief: shape(id, r.brief) };
}

async function applyOps(ctx, id, ops) {
  const dir = exists(ctx, id);
  const before = await py(ctx.cfg, ['open', '--brief', dir]).catch(() => null);
  const r = await py(ctx.cfg, ['apply', '--brief', dir, '--ops', '-'], JSON.stringify(ops));
  remember(ctx, id, r.brief);
  let changed = Array.isArray(r.changed) ? r.changed : null;
  if (!changed) {
    const old = new Set((before?.brief?.rows || []).map((x) => x.id));
    changed = (r.brief.rows || []).filter((x) => !old.has(x.id)).map((x) => x.id);
    for (const o of ops) if (o.op === 'edit' && !changed.includes(o.rowId)) changed.push(o.rowId);
  }
  return { brief: shape(id, r.brief), changed };
}

function checkOp(body) {
  const op = body.op;
  if (op === 'edit') {
    if (typeof body.rowId !== 'string' || !['label', 'shot', 'line', 'overlay'].includes(body.field) || typeof body.value !== 'string') throw err(400, 'bad_op', 'An edit needs a row, a cell (shot, line or overlay) and the new text.');
    if (body.value.length > SHORT * 5) throw err(413, 'too_large', 'That text is too long for one cell.');
    return { op, rowId: body.rowId, field: body.field, value: body.value };
  }
  if (op === 'insert') {
    const row = body.row || {};
    for (const k of ['shot', 'line', 'overlay', 'labelHint']) if (row[k] != null && typeof row[k] !== 'string') throw err(400, 'bad_op', 'A new row\'s cells must be text.');
    if (body.afterRowId != null && typeof body.afterRowId !== 'string') throw err(400, 'bad_op', 'Say which row the new one follows.');
    return { op, afterRowId: body.afterRowId ?? null, row: { shot: row.shot || '', line: row.line || '', overlay: row.overlay || '', ...(row.labelHint ? { labelHint: row.labelHint } : {}) } };
  }
  if (op === 'delete') {
    if (typeof body.rowId !== 'string') throw err(400, 'bad_op', 'Say which row to delete.');
    return { op, rowId: body.rowId };
  }
  throw err(400, 'bad_op', 'Unknown change. Use edit, insert, delete or undo.');
}

export async function briefOps(ctx, id, body) {
  exists(ctx, id);
  return withLock(`brief:${id}`, async () => {
    if (body.op === 'undo') {
      const dir = ctx.ws.briefDir(id);
      const r = await py(ctx.cfg, ['undo', '--brief', dir]);
      const b = r.brief || (await py(ctx.cfg, ['open', '--brief', dir])).brief;
      remember(ctx, id, b);
      return { brief: shape(id, b) };
    }
    const op = checkOp(body);
    const out = await applyOps(ctx, id, [op]);
    return out;
  });
}

// ---------------------------------------------------------------- the engine session for one brief
function engineState(ctx, id) { return readJsonFile(path.join(ctx.ws.briefDir(id), 'engine.json'), {}); }
function saveEngineState(ctx, id, s) { writeJsonFile(path.join(ctx.ws.briefDir(id), 'engine.json'), s); }

function primeText(ctx, id, meta) {
  const formatId = isFormat(meta.formatId) ? meta.formatId : 'editing';
  const skill = skillFor(ctx.cfg, formatId);
  const skillDir = path.join(ctx.cfg.skillsDir, skill);
  const promo = /sale|promo|black friday|cyber monday|prime day|we made too much/i.test(`${meta.name} ${meta.campaign || ''}`);
  const files = ruleFiles(formatId, { promo }).filter((f) => fs.existsSync(path.join(skillDir, f)));
  const [prime] = split('regen.md');
  return fill(prime, {
    formatLabel: FORMATS[formatId], skill, skillDir,
    ruleFiles: files.map((f, i) => `${i + 1}. \`${path.join(skillDir, f)}\``).join('\n'),
    briefDir: ctx.ws.briefDir(id),
  });
}

// Runs one call in the brief's engine session: primes it the first time, resumes it after.
async function sessionCall(ctx, id, perCall, purpose, hint) {
  const meta = metaOf(ctx, id) || {};
  const st = engineState(ctx, id);
  const run = (resume) => ctx.engine.run({
    cwd: ctx.ws.briefDir(id),
    prompt: resume ? perCall : `${primeText(ctx, id, meta)}\n${perCall}`,
    resumeSessionId: resume || undefined,
    tools: ctx.cfg.tools.regen,
    timeoutMs: ctx.cfg.timeoutsMinutes.regen * 60000,
    purpose, hint,
    onEvent: () => {},
  });
  let r = await run(st.sessionId);
  if (!r.ok && st.sessionId && !r.cancelled) r = await run(null); // the old session may be gone: prime a new one
  if (!r.ok) throw err(502, 'engine', r.error || 'The engine could not write this.');
  if (r.sessionId && r.sessionId !== st.sessionId) saveEngineState(ctx, id, { ...st, sessionId: r.sessionId, primedAt: nowIso() });
  const ans = parseAnswer(r.resultText);
  if (!ans) throw err(502, 'engine_answer', 'The engine\'s answer could not be read. Try again.');
  return ans;
}

async function contextFor(ctx, id, rowId) {
  const dir = ctx.ws.briefDir(id);
  const c = await py(ctx.cfg, ['context', '--brief', dir, '--row', rowId, '--around', '3']);
  const { ok, ...rest } = c;
  const body = rest.context && typeof rest.context === 'object' ? rest.context : rest;
  const row = body.row && typeof body.row === 'object' ? body.row : {};
  const { before = [], after = [], position, columns, name, title, product, formatId, facts } = body;
  const text = JSON.stringify({ brief: { name, title, product, formatId, facts, columns }, position, before, currentRow: row, after }, null, 1);
  return { text, row };
}

const ANSWER_SHAPE = {
  line: '{"line": "<the new spoken line, the whole cell>"}',
  shot: '{"shot": "<the new picture, the whole cell>"}',
  overlay: '{"overlay": "<the new on-screen text, the whole cell; empty string for none>"}',
  row: '{"row": {"shot": "<picture>", "line": "<spoken line, or empty for a silent row>", "overlay": "<on-screen text, or empty>"}}',
  insert: '{"row": {"shot": "<picture>", "line": "<spoken line, or empty for a silent row>", "overlay": "<on-screen text, or empty>", "labelHint": "<optional: the label the new row should take, e.g. BODY or S03>"}}',
};

export async function regen(ctx, id, body) {
  exists(ctx, id);
  const target = body.target;
  const instruction = typeof body.instruction === 'string' ? body.instruction.slice(0, SHORT) : '';
  if (!['line', 'visual', 'overlay', 'row', 'insert'].includes(target)) throw err(400, 'bad_target', 'Choose what to regenerate: line, visual, overlay, row or insert.');
  const anchor = target === 'insert' ? body.afterRowId : body.rowId;
  if (typeof anchor !== 'string' || !anchor) throw err(400, 'bad_row', 'Say which row.');
  const events = briefEvents(ctx, id);
  events.emit('working', { rowId: anchor, target, state: 'start' });
  try {
    return await withLock(`brief:${id}`, async () => {
      const c = await contextFor(ctx, id, anchor);
      const field = FIELD_OF_TARGET[target];
      const task = target === 'insert'
        ? 'Write one new row to go straight after the row marked as the current row below.'
        : target === 'row' ? 'Rewrite the whole row marked as the current row below: its picture, its spoken line and its on-screen text.'
          : `Rewrite the ${{ line: 'spoken line (SCRIPT LINE cell)', shot: 'picture (VISUAL cell)', overlay: 'on-screen text (ON-SCREEN TEXT cell)' }[field]} of the row marked as the current row below. Keep its other cells as they are.`;
      const [, perCall] = split('regen.md');
      const prompt = fill(perCall, {
        task,
        context: dataBlock('the rows', c.text),
        instruction: dataBlock('her instruction', instruction || '(no instruction: write a better version that keeps the row\'s job)'),
        answerShape: ANSWER_SHAPE[field || target],
      });
      const ans = await sessionCall(ctx, id, prompt, 'regen', { target, current: c.row, instruction });
      let ops;
      if (target === 'insert' || target === 'row') {
        const row = ans.row && typeof ans.row === 'object' ? ans.row : null;
        if (!row) throw err(502, 'engine_answer', 'The engine did not return a row. Try again.');
        const clean = (v) => (typeof v === 'string' ? v : '');
        if (target === 'insert') ops = [{ op: 'insert', afterRowId: anchor, row: { shot: clean(row.shot), line: clean(row.line), overlay: clean(row.overlay), ...(typeof row.labelHint === 'string' && row.labelHint ? { labelHint: row.labelHint } : {}) } }];
        else ops = ['shot', 'line', 'overlay'].filter((k) => typeof row[k] === 'string').map((k) => ({ op: 'edit', rowId: anchor, field: k, value: row[k] }));
      } else {
        const v = ans[field];
        if (typeof v !== 'string') throw err(502, 'engine_answer', 'The engine did not return the new text. Try again.');
        ops = [{ op: 'edit', rowId: anchor, field, value: v }];
      }
      const out = await applyOps(ctx, id, ops);
      events.emit('working', { rowId: anchor, target, state: 'done', changed: out.changed });
      return out;
    });
  } catch (e) {
    events.emit('working', { rowId: anchor, target, state: 'failed', message: e.message });
    throw e;
  }
}

// The engine rewrites one row from a review suggestion plus her note (used by reviews.mjs).
export async function rewriteFromSuggestion(ctx, id, suggestion, instruction) {
  const anchor = suggestion.kind === 'add-row' ? (suggestion.afterRowId || suggestion.rowId) : suggestion.rowId;
  const c = await contextFor(ctx, id, anchor);
  const field = suggestion.field || 'line';
  const { render } = await import('./prompts.mjs');
  const shape = `{"field": "${field}", "text": "<the new text of that cell, the whole cell>"}`;
  const prompt = render('accept.md', {
    suggestion: dataBlock('the suggestion', JSON.stringify({ kind: suggestion.kind, row: suggestion.row, field, current: suggestion.current, proposed: suggestion.proposed, instruction: suggestion.instruction, title: suggestion.title, why: suggestion.why }, null, 1)),
    context: dataBlock('the rows', c.text),
    instruction: dataBlock('her note', instruction),
    field: suggestion.kind === 'add-row' ? `${field}, in a new row after the current row` : field,
    answerShape: shape,
  });
  const ans = await sessionCall(ctx, id, prompt, 'accept', { suggestion, current: c.row, instruction });
  const text = typeof ans.text === 'string' ? ans.text : typeof ans[field] === 'string' ? ans[field] : null;
  if (text == null) throw err(502, 'engine_answer', 'The engine did not return the new text. Try again.');
  return text;
}

// ---------------------------------------------------------------- import and export
export async function importRun(ctx, { content, doc, week, name, formatId, origin }) {
  const id = newId('brief');
  const dir = ctx.ws.briefDir(id);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  try {
    const args = ['import-run', '--content', content, '--doc', doc, '--week', week || '', '--name', name, '--format', formatId, '--out', dir];
    const r = await py(ctx.cfg, args);
    remember(ctx, id, r.brief || {}, { origin, name, formatId });
    return { id, brief: r.brief };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

export async function importDocx(ctx, file, name, formatId) {
  const id = newId('brief');
  const dir = ctx.ws.briefDir(id);
  try {
    const args = ['import-docx', '--docx', file, '--name', name, '--out', dir];
    if (isFormat(formatId)) args.push('--format', formatId);
    const r = await py(ctx.cfg, args);
    remember(ctx, id, r.brief || {}, { origin: { kind: 'upload' } });
    const b = r.brief || (await py(ctx.cfg, ['open', '--brief', dir])).brief;
    return { brief: shape(id, b) };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

export async function exportDocx(ctx, id) {
  const dir = exists(ctx, id);
  return withLock(`brief:${id}`, async () => {
    const r = await py(ctx.cfg, ['export', '--brief', dir]);
    const file = r.path || r.docx || r.file;
    if (typeof file !== 'string' || !fs.existsSync(file)) throw err(502, 'export', 'The brief could not be turned into a Word document.');
    const meta = metaOf(ctx, id) || {};
    return { file, name: `${meta.name || r.name || 'brief'}.docx` };
  });
}
