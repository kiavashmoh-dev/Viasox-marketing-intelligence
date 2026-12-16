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
import { FORMATS, isFormat, skillFor, shortFor, ruleFiles, quotedRuleFiles } from './formats.mjs';
import { parseAnswer } from './engine/index.mjs';
import { reopenUndone, latestReviewOf } from './reviews.mjs'; // circular on purpose: used only inside calls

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
    // Only a change moves updatedAt (an open, an export or a review start does not): the caller passes
    // extra.updatedAt for a change; a brief just made takes the program's own time.
    // Always UTC ("…Z"): GET /briefs sorts these as text, and the program's own time carries an offset.
    updatedAt: utcIso(extra.updatedAt || prev.updatedAt || brief.updatedAt),
    words: brief.facts?.words ?? prev.words ?? null,
    runtime: brief.facts?.runtime ?? prev.runtime ?? null,
  };
  writeJsonFile(path.join(dir, 'meta.json'), meta);
  return meta;
}

function utcIso(t) {
  const d = t ? new Date(t) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : nowIso();
}

function shape(id, brief) { return { ...brief, id }; }

export async function listBriefs(ctx) {
  const out = [];
  for (const id of ctx.ws.list('brief')) {
    const m = metaOf(ctx, id);
    if (!m) continue;
    out.push({ id, name: m.name, formatId: m.formatId, product: m.product, origin: m.origin || null, updatedAt: m.updatedAt, words: m.words, runtime: m.runtime, ...(m.reviewId ? { reviewId: m.reviewId } : {}), ...(m.supervisionId ? { supervisionId: m.supervisionId } : {}) });
  }
  out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return { briefs: out };
}

export async function openBrief(ctx, id) {
  const dir = exists(ctx, id);
  const r = await py(ctx.cfg, ['open', '--brief', dir]);
  const meta = remember(ctx, id, r.brief);
  // The supervisor's record of this brief's delivery (a review id GET /reviews/:id opens), when it has one.
  return { brief: { ...shape(id, r.brief), ...(meta.supervisionId ? { supervisionId: meta.supervisionId } : {}) } };
}

// by: 'strategist' for her own typing (POST /briefs/:id/ops): the brief program records those cells as hers
// (editor.authored), so a review or the supervisor can tell her words from a writer's.
async function applyOps(ctx, id, ops, by = null) {
  const dir = exists(ctx, id);
  const before = await py(ctx.cfg, ['open', '--brief', dir]).catch(() => null);
  const r = await py(ctx.cfg, ['apply', '--brief', dir, '--ops', '-', ...(by ? ['--by', by] : [])], JSON.stringify(ops));
  remember(ctx, id, r.brief, { updatedAt: nowIso() });
  let changed = Array.isArray(r.changed) ? r.changed : null;
  if (!changed) {
    const old = new Set((before?.brief?.rows || []).map((x) => x.id));
    changed = (r.brief.rows || []).filter((x) => !old.has(x.id)).map((x) => x.id);
    for (const o of ops) if (o.op === 'edit' && !changed.includes(o.rowId)) changed.push(o.rowId);
  }
  return { brief: shape(id, r.brief), changed };
}

// The cells a change may touch. A row's label is the brief's own (numbering, kind, references): never
// set from outside, so a 'label' field is refused instead of being passed on.
export const EDIT_FIELDS = ['shot', 'line', 'overlay'];
const badField = (f) => err(400, 'bad_field', `A change can set only these cells: ${EDIT_FIELDS.join(', ')}. "${String(f).slice(0, 40)}" is not one of them.`);

function checkOp(body) {
  const op = body.op;
  if (op === 'edit') {
    if (body.field != null && !EDIT_FIELDS.includes(body.field)) throw badField(body.field);
    if ('label' in body) throw badField('label');
    if (typeof body.rowId !== 'string' || typeof body.field !== 'string' || typeof body.value !== 'string') throw err(400, 'bad_op', 'An edit needs a row, a cell (shot, line or overlay) and the new text.');
    if (body.value.length > SHORT * 5) throw err(413, 'too_large', 'That text is too long for one cell.');
    return { op, rowId: body.rowId, field: body.field, value: body.value };
  }
  if (op === 'insert') {
    const row = body.row || {};
    for (const k of Object.keys(row)) if (!EDIT_FIELDS.includes(k) && k !== 'labelHint') throw badField(k);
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
      remember(ctx, id, b, { updatedAt: nowIso() });
      // Suggestions whose accepted change was just undone go back to open; the answer carries the
      // brief's latest review (when it has one) so the editor shows the corrected states at once.
      const reopened = reopenUndone(ctx, id, Number(b.version));
      const review = latestReviewOf(ctx, id);
      return { brief: shape(id, b), ...(review ? { review } : {}), ...(reopened.length ? { reopened } : {}) };
    }
    const op = checkOp(body); // replace-text (a change outside the table) is refused here: it only comes through a suggestion
    const out = await applyOps(ctx, id, [op], 'strategist');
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
  // The short must-read files go in as text, read from the installed skill now; the rest are named.
  const short = shortFor(ctx.cfg, formatId);
  const quoted = quotedRuleFiles(formatId, { promo, short });
  const quotedRules = quoted.map((f) => {
    const p = path.join(skillDir, f);
    let text = null;
    try { text = fs.readFileSync(p, 'utf8').trim(); } catch { /* missing: said below */ }
    return text == null
      ? `(The file \`${p}\` is not in the installed skill; go on without it.)`
      : `<<<FILE ${p}>>>\n${text}\n<<<END FILE ${f}>>>`;
  }).join('\n\n');
  const onNeed = ruleFiles(formatId, { promo, short }).filter((f) => !quoted.includes(f) && fs.existsSync(path.join(skillDir, f)));
  const [prime] = split('regen.md');
  return fill(prime, {
    formatLabel: FORMATS[formatId], skill, skillDir,
    quotedRules,
    onNeedFiles: onNeed.map((f) => `- \`${path.join(skillDir, f)}\``).join('\n') || '- (none)',
    briefDir: ctx.ws.briefDir(id),
  });
}

// Raised when the first prompt changes: a session primed with an older one is not resumed (since 2:
// the product truth and the format's line rules are quoted into it).
const PRIME_VERSION = 2;

// Runs one call in the brief's engine session: primes it the first time, resumes it after.
async function sessionCall(ctx, id, perCall, purpose, hint) {
  const meta = metaOf(ctx, id) || {};
  const saved = engineState(ctx, id);
  const st = saved.primeVersion === PRIME_VERSION ? saved : { ...saved, sessionId: null };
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
  if (r.sessionId && r.sessionId !== st.sessionId) saveEngineState(ctx, id, { ...st, sessionId: r.sessionId, primedAt: nowIso(), primeVersion: PRIME_VERSION });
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

// The engine writes an accepted suggestion with her note (used by reviews.mjs). -> {text} (the new text of
// the cell, or the replacement for the quoted words of a place outside the table) or {row} (the whole new
// row of an add-row). warnings: on a second try, the problems the first try would have added.
export async function rewriteFromSuggestion(ctx, id, suggestion, instruction, { warnings = [] } = {}) {
  const kind = suggestion.kind;
  const field = suggestion.field || 'line';
  const { render } = await import('./prompts.mjs');
  let context; let current = {}; let target; let shape;
  if (kind === 'change-place') {
    const pl = await py(ctx.cfg, ['places', '--brief', ctx.ws.briefDir(id)]);
    const place = (pl.places || []).find((p) => p.placeId === suggestion.placeId) || null;
    context = dataBlock('the place', JSON.stringify({ place: suggestion.placeName || suggestion.row || suggestion.placeId, text: place ? place.text : '(not found)' }, null, 1));
    target = 'the quoted words of that place (the text that replaces exactly the words in `current`; the rest of the place stays as it is)';
    shape = '{"text": "<the words that replace the quoted words, and nothing else of the place>"}';
  } else {
    const anchor = kind === 'add-row' ? (suggestion.afterRowId || suggestion.rowId) : suggestion.rowId;
    const c = await contextFor(ctx, id, anchor);
    context = dataBlock('the rows', c.text); current = c.row;
    if (kind === 'add-row') { target = 'a whole new row after the current row: its picture (never empty), its spoken line and its on-screen text'; shape = ANSWER_SHAPE.row; }
    else { target = field; shape = `{"field": "${field}", "text": "<the new text of that cell, the whole cell>"}`; }
  }
  const prompt = render('accept.md', {
    suggestion: dataBlock('the suggestion', JSON.stringify({ kind, row: suggestion.row, place: suggestion.placeName || undefined, field: kind === 'change-place' ? undefined : field, current: suggestion.current, proposed: suggestion.proposed, cells: suggestion.cells, instruction: suggestion.instruction, title: suggestion.title, why: suggestion.why }, null, 1)),
    context,
    instruction: dataBlock('her note', instruction),
    field: target,
    warnings: warnings.length
      ? `## A first try was refused\n\nWritten as before, this change would have added these problems to the brief (data):\n\n${dataBlock('the problems', warnings.map((w) => `- ${typeof w === 'string' ? w : w.text}`).join('\n'))}\n\nWrite it so that none of them happens.\n`
      : '',
    answerShape: shape,
  });
  const ans = await sessionCall(ctx, id, prompt, 'accept', { suggestion, current, instruction, warnings });
  if (kind === 'add-row') {
    const row = ans.row && typeof ans.row === 'object' ? ans.row : null;
    const clean = (v) => (typeof v === 'string' ? v : '');
    if (!row || !clean(row.shot).trim()) throw err(502, 'engine_answer', 'The engine did not return a whole new row. Try again.');
    return { row: { shot: clean(row.shot), line: clean(row.line), overlay: clean(row.overlay) } };
  }
  const text = typeof ans.text === 'string' ? ans.text : typeof ans[field] === 'string' ? ans[field] : null;
  if (text == null) throw err(502, 'engine_answer', 'The engine did not return the new text. Try again.');
  return { text };
}

// "Apply it" on a card outside the script table (contract Part 6): the engine works out the exact changes to
// the brief's places from the suggestion, every place of the brief, the table as it stands and her note, in
// the brief's own session (prompts/accept-place.md). Its answer is data: checkPlaceAnswer() refuses anything
// that names an unknown place, quotes words not found exactly once, or is too large, and nothing changes.
// -> {changes, adds, todo}
export const PLACE_LIMITS = { changes: 12, adds: 6, current: 1000, value: 4000, addValue: 2000, todo: 600 };

export async function writePlaceChanges(ctx, id, suggestion, instruction, { warnings = [] } = {}) {
  const dir = ctx.ws.briefDir(id);
  const places = (await py(ctx.cfg, ['places', '--brief', dir])).places || [];
  const opened = await py(ctx.cfg, ['open', '--brief', dir]);
  const rows = (opened.brief?.rows || []).map((r) => ({ label: r.label, shot: r.shot, line: r.line, overlay: r.overlay }));
  const { render } = await import('./prompts.mjs');
  const pick = (({ kind, row, current, proposed, instruction: ins, title, why, cells }) => ({ kind, row, current, proposed, instruction: ins, title, why, cells }))(suggestion);
  const prompt = render('accept-place.md', {
    suggestion: dataBlock('the suggestion', JSON.stringify(pick, null, 1)),
    places: dataBlock('the places', JSON.stringify(places.map((p) => ({ placeId: p.placeId, name: p.name, text: p.text })), null, 1)),
    rows: dataBlock('the script table', JSON.stringify(rows, null, 1)),
    instruction: dataBlock('her note', instruction || '(no note: carry out the suggestion as it is written)'),
    warnings: warnings.length
      ? `## A first try was refused\n\nWritten as before, these changes would have added these problems to the brief (data):\n\n${dataBlock('the problems', warnings.map((w) => `- ${typeof w === 'string' ? w : w.text}`).join('\n'))}\n\nWrite them so that none of them happens.\n`
      : '',
  });
  const ans = await sessionCall(ctx, id, prompt, 'accept-place', { suggestion, places, rows, instruction, warnings });
  return checkPlaceAnswer(ans, places);
}

// The engine's answer checked as data against the brief's places. -> {changes, adds, todo}; throws 502
// engine_answer (with the reason, nothing changed) on anything else.
export function checkPlaceAnswer(ans, places) {
  const L = PLACE_LIMITS;
  const refuse = (why) => err(502, 'engine_answer', `The engine's answer could not be used: ${why} Nothing was changed. Try again.`);
  if (!ans || typeof ans !== 'object' || Array.isArray(ans)) throw refuse('it was not one object.');
  const changes = ans.changes == null ? [] : ans.changes;
  const adds = ans.adds == null ? [] : ans.adds;
  if (!Array.isArray(changes) || !Array.isArray(adds)) throw refuse('its changes were not lists.');
  if (changes.length > L.changes) throw refuse(`it changes more than ${L.changes} places.`);
  if (adds.length > L.adds) throw refuse(`it adds more than ${L.adds} entries.`);
  const todo = ans.todo == null ? '' : ans.todo;
  if (typeof todo !== 'string' || todo.length > L.todo) throw refuse('what it left for you to do was not one short sentence.');
  const byId = new Map(places.map((p) => [p.placeId, p]));
  const seen = new Set();
  const now = new Map(); // each place's text as the answer's earlier changes leave it
  const outC = changes.map((c) => {
    if (!c || typeof c !== 'object') throw refuse('a change could not be read.');
    const { placeId, current, value } = c;
    if (typeof placeId !== 'string' || typeof current !== 'string' || typeof value !== 'string' || !current) throw refuse('a change is missing its place, its words or its new words.');
    const p = byId.get(placeId);
    if (!p) throw refuse(`it names a place that is not in the brief (${placeId.slice(0, 60)}).`);
    if (current.length > L.current || value.length > L.value) throw refuse('a change is too long.');
    const n = p.text.split(current).length - 1;
    if (n !== 1) throw refuse(n === 0 ? `the words it replaces are not in ${p.name}.` : `the words it replaces appear more than once in ${p.name}.`);
    const k = `${placeId}\u0000${current}`;
    if (seen.has(k)) throw refuse('it changes the same words twice.');
    seen.add(k);
    const text = now.has(placeId) ? now.get(placeId) : p.text;
    if (text.split(current).length - 1 !== 1) throw refuse('its changes overlap: one replaces words another change has already changed.');
    now.set(placeId, text.replace(current, () => value));
    return { placeId, current, value };
  });
  const outA = adds.map((a) => {
    if (!a || typeof a !== 'object') throw refuse('a new entry could not be read.');
    const { afterPlace, value } = a;
    if (typeof afterPlace !== 'string' || typeof value !== 'string' || !value.trim()) throw refuse('a new entry is missing its place or its words.');
    if (!byId.has(afterPlace)) throw refuse(`a new entry follows a place that is not in the brief (${afterPlace.slice(0, 60)}).`);
    if (!/\[\d+\]$/.test(afterPlace) || afterPlace.startsWith('strategy')) throw refuse('a new entry can only follow an entry of a list (Cast, Sets, the spec, the notes).');
    if (value.length > L.addValue) throw refuse('a new entry is too long.');
    return { afterPlace, value };
  });
  return { changes: outC, adds: outA, todo: todo.trim() };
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
