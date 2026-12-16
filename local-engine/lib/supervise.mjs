// The supervisor's two places in the flow (contract docs/superpowers/specs/2026-12-15-supervisor-and-review-
// guard.md, Part 4). The handbook is the installed `supervisor` skill; the engine only starts it (run kind
// 'supervise', always on SUPERVISOR_MODEL), hands it file paths, and enforces what happens to its answer.
//
// superviseReview(ctx, review): called by reviews.mjs run() after the trial and the repair rounds, and before
//   the review is marked done (its status is still 'running'). review = {id, briefId, dir, signal, say(line),
//   resolvedFile, checkFile, placesFile, authoredFile}. The run writes SUPERVISION.json (stamps, its own
//   suggestions, missed); the engine merges it into resolved.json and runs the trial again. -> {ran, cancelled?}
//
// superviseDelivery(ctx, delivery): called by batches.mjs for a delivered task whose brief is imported, as a
//   job of the batch's queue (so it runs after the writing run). delivery = {batchId, task, briefId, formatId,
//   signal?}. The run writes SUPERVISION.json; the engine applies its `apply: true` changes that add nothing
//   new, stores the whole as a review-shaped record (by 'supervisor'), sets the brief's supervisionId and
//   appends recordEntry and missed to the lessons folder. -> {ran, line, cancelled?, supervisionId?}
//
// With supervisor.enabled false nothing here runs (`supervisorState` says 'off'); with the skill folder
// missing the passes are skipped with a plain note.
import fs from 'node:fs';
import path from 'node:path';
import { readJsonFile, writeJsonFile, withLock, nowIso } from './store.mjs';
import { logFor } from './events.mjs';
import { render, dataBlock } from './prompts.mjs';
import { brief as py } from './py.mjs';
import { metaOf, remember } from './briefs.mjs';
import {
  stateOf, saveState, followProgress, markChecks, mergeSupervision, supervisorSuggestions, supervisorBlock,
  createSupervision, sayer,
} from './reviews.mjs'; // circular on purpose: used only inside calls
import { runPlace } from './engine/index.mjs';

export const RECORD_FILE = 'record-additions.jsonl';
// The record of briefs newer than the supervisor skill's own list (its record.py reads it with --additions).
export const recordFile = (cfg) => path.join(cfg.lessonsDir, RECORD_FILE);
export const MISSED_FILE = 'missed.jsonl';
const NOT_INSTALLED = 'Not supervised: the supervisor skill is not installed.';

// The installed supervisor skill's folder (skills.supervisor under skillsDir; an absolute path is used as is).
export function supervisorSkillDir(cfg) {
  return path.resolve(cfg.skillsDir || '', (cfg.skills || {}).supervisor || 'supervisor');
}

// {on: true} | {on: false, why: 'off'} (supervisor.enabled false: everything as before) |
// {on: false, why: 'missing', note} (the skill is not installed: skipped with a plain note).
export function supervisorState(cfg) {
  if (!cfg.supervisor || cfg.supervisor.enabled === false) return { on: false, why: 'off' };
  if (!fs.existsSync(path.join(supervisorSkillDir(cfg), 'SKILL.md'))) return { on: false, why: 'missing', note: NOT_INSTALLED };
  return { on: true };
}

// Appends JSON lines to a file of the lessons folder (outside the repository; written by the helper only).
function appendLessons(ctx, file, entries) {
  const dir = ctx.cfg.lessonsDir;
  if (!dir || !entries.length) return false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, file), entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
    return true;
  } catch (e) {
    console.error(`[supervise] could not write ${file} in ${dir}: ${e.message}`);
    return false;
  }
}

function missedLines(sv, extra) {
  return (Array.isArray(sv?.missed) ? sv.missed : []).filter((m) => m && typeof m === 'object').map((m) => ({ time: nowIso(), ...extra, class: m.class ?? null, where: m.where ?? null, stage: m.stage ?? null }));
}

const readSupervision = (dir) => {
  const sv = readJsonFile(path.join(dir, 'SUPERVISION.json'), null);
  return sv && typeof sv === 'object' && !Array.isArray(sv) ? sv : null;
};

// One supervise run in `dir`. -> the engine's result
async function runSupervisor(ctx, { dir, purpose, prompt, signal, hint, events }) {
  const stop = followProgress(dir, events);
  try {
    return await ctx.engine.run({
      ...runPlace(ctx.cfg, dir), prompt, tools: (ctx.cfg.tools || {}).supervise, purpose, hint, signal,
      timeoutMs: Number((ctx.cfg.timeoutsMinutes || {}).supervise || 90) * 60000,
      onEvent: (ev) => { if (ev.type === 'progress') events.emit('engine', { line: ev.text }); },
    });
  } finally { stop(); }
}

const tryTrial = async (ctx, bdir, file, only) => {
  try {
    return await py(ctx.cfg, ['trial-suggestions', '--brief', bdir, '--review', file, ...(only && only.length ? ['--only', only.join(',')] : [])]);
  } catch (e) {
    return { checked: false, applied: [], failed: [], skipped: [], new: [], fixed: [], excluded: [], error: e.message };
  }
};
const stripOk = (o) => { const { ok, ...rest } = o || {}; return rest; };

// ---------------------------------------------------------------- after a review
export async function superviseReview(ctx, review) {
  const st = supervisorState(ctx.cfg);
  const { id, briefId, dir, signal, say } = review;
  const s0 = stateOf(dir);
  if (!st.on) {
    if (st.why === 'missing') { s0.supervisor = supervisorBlock(null, [st.note]); saveState(dir, s0); }
    return { ran: false };
  }
  const events = logFor(`review:${id}`, path.join(dir, 'events.jsonl'));
  const meta = metaOf(ctx, briefId) || {};
  const bdir = ctx.ws.briefDir(briefId);
  const notSupervised = (why) => {
    const s = stateOf(dir);
    s.supervisor = supervisorBlock(null, [`Not supervised: ${why}`]);
    saveState(dir, s);
    say(`Not supervised: ${why}`);
    return { ran: false };
  };
  const docx = fs.readdirSync(dir).find((f) => f.endsWith('.docx')) || '';
  const opened = await py(ctx.cfg, ['open', '--brief', bdir]).catch(() => null);
  say('The supervisor is checking the review.');
  const prompt = render('supervise-review.md', {
    skillDir: supervisorSkillDir(ctx.cfg), skillsDir: ctx.cfg.skillsDir, recordFile: recordFile(ctx.cfg), svDir: dir, docx, briefDir: bdir,
    briefNote: dataBlock('about the brief', `Brief name: ${meta.name || ''}\nAd format chosen in the app: ${meta.formatId || 'not set'}\nProduct: ${meta.product || ''}`),
  });
  try { fs.rmSync(path.join(dir, 'SUPERVISION.json'), { force: true }); } catch { /* none */ }
  const r = await runSupervisor(ctx, { dir, purpose: 'supervise-review', prompt, signal, events, hint: { titles: [meta.name, opened?.brief?.title], rows: opened?.brief?.rows || [], formatId: meta.formatId || null } });
  if (r.cancelled || signal?.aborted) return { ran: false, cancelled: true };
  if (!r.ok) return notSupervised(`the supervisor's run stopped (${r.error || 'no reason given'}).`);
  const sv = readSupervision(dir);
  if (!sv) return notSupervised('the supervisor finished without writing its file.');

  // The merge: stamps on the review's suggestions, the supervisor's own after them; placed and tried again.
  const rj = readJsonFile(path.join(dir, 'REVIEW.json'), {}) || {};
  const merged = mergeSupervision(rj.suggestions || [], sv);
  const mergedFile = path.join(dir, 'SUPERVISED.json');
  writeJsonFile(mergedFile, { ...rj, suggestions: merged });
  let res;
  try { res = await py(ctx.cfg, ['resolve-suggestions', '--brief', bdir, '--review', mergedFile]); }
  catch (e) { return notSupervised(`its suggestions could not be placed on the brief (${e.message}).`); }
  const prev = readJsonFile(review.resolvedFile, {}) || {};
  writeJsonFile(review.resolvedFile, { ...prev, ...res });
  if (signal?.aborted) return { ran: false, cancelled: true };
  say('Trying the supervised suggestions on a copy of the brief.');
  const trial = await tryTrial(ctx, bdir, review.resolvedFile);
  const check = readJsonFile(review.checkFile, {}) || {};
  const rounds = Number.isFinite(check.rounds) ? check.rounds : (stateOf(dir).repairRounds || 0);
  const history = [...(Array.isArray(check.history) ? check.history : []), { round: 'supervisor', checked: !!trial.checked, newCount: (trial.new || []).length, fixedCount: (trial.fixed || []).length }];
  writeJsonFile(review.checkFile, { ...stripOk(trial), rounds, history, supervised: true });
  const summary = markChecks(review.resolvedFile, trial, rounds);
  const s = stateOf(dir);
  s.check = summary;
  s.supervisor = supervisorBlock(sv);
  saveState(dir, s);
  appendLessons(ctx, MISSED_FILE, missedLines(sv, { source: 'supervise-review', briefId, briefName: meta.name ?? null, formatId: meta.formatId ?? null, reviewId: id }));
  const stamped = merged.filter((x) => x.supervisor).length;
  const own = merged.filter((x) => x.source === 'supervisor').length;
  say(`The supervisor stamped ${stamped} ${stamped === 1 ? 'suggestion' : 'suggestions'} and added ${own}.`);
  return { ran: true };
}

// ---------------------------------------------------------------- after a writing run delivers
// What one applied change was, for "What the supervisor changed before delivery".
function changeLine(x) {
  const cellText = (c) => (c ? [c.shot, c.line, c.overlay].filter(Boolean).join(' | ') : '');
  const after = x.kind === 'remove-row' ? '' : x.kind === 'add-row' ? cellText(x.cells) : (x.proposed ?? '');
  return { id: x.id, title: x.title || '', rule: x.rule || '', kind: x.kind, row: x.placeName || x.row || '', before: x.kind === 'add-row' ? '' : (x.current ?? ''), after };
}

const canApply = (x) => x.apply === true && x.applicable !== false && x.kind !== 'instruction' && !x.herWords
  && (x.kind === 'remove-row' || x.kind === 'add-row' || x.proposed != null)
  && (x.kind === 'change-place' ? !!x.placeId : x.kind === 'add-row' ? !!(x.afterRowId || x.rowId) : !!x.rowId);

// The writing run's four gate files for one task (.pipeline/SUPERVISOR/<gate>-<task>.md): a gate whose file is
// missing, or whose helper did not run on Fable (its first line reads "Model: other ..."), is reported in
// notChecked. Nothing in the run can enforce the model; this makes a fallback visible. -> [line]
export function gateNotes(batchDir, task) {
  if (!batchDir || !task) return [];
  const sdir = path.join(batchDir, '.pipeline', 'SUPERVISOR');
  const out = [];
  for (const gate of ['A', 'B', 'C1', 'C2']) {
    const f = path.join(sdir, `${gate}-${task}.md`);
    if (!fs.existsSync(f)) { out.push(`The writing run's supervisor gate ${gate} left no file for this task.`); continue; }
    let first = '';
    try { first = (fs.readFileSync(f, 'utf8').split('\n').find((l) => l.trim()) || '').trim(); } catch { /* unreadable: treated as written */ }
    if (/^model:\s*other\b/i.test(first)) out.push(`The writing run's supervisor gate ${gate} did not run on Fable 5.2 (the tool refused it).`);
  }
  return out;
}

export async function superviseDelivery(ctx, delivery) {
  const st = supervisorState(ctx.cfg);
  if (!st.on) return { ran: false, ...(st.note ? { line: `Delivered. The brief is ready to open. ${st.note}` } : {}) };
  const { batchId, task, briefId, signal } = delivery;
  const meta = metaOf(ctx, briefId) || {};
  const bdir = ctx.ws.briefDir(briefId);
  let rec;
  try { rec = await createSupervision(ctx, { briefId, batchId, task }); }
  catch (e) { return { ran: false, line: `Delivered. Not supervised: the brief could not be prepared for the supervisor (${e.message}).` }; }
  const { id, dir, docxName } = rec;
  const events = logFor(`review:${id}`, path.join(dir, 'events.jsonl'));
  const say = sayer(dir, events);
  const fail = (why) => {
    const s = stateOf(dir);
    s.status = 'failed'; s.error = why; s.supervisor = supervisorBlock(null, [`Not supervised: ${why}`]); saveState(dir, s);
    events.emit('error', { status: 'failed', message: why });
    return { ran: false, line: `Delivered. Not supervised: ${why}` };
  };
  const batchDir = batchId ? ctx.ws.batchDir(batchId) : null;
  const opened = await py(ctx.cfg, ['open', '--brief', bdir]).catch(() => null);
  const prompt = render('supervise-brief.md', {
    skillDir: supervisorSkillDir(ctx.cfg), skillsDir: ctx.cfg.skillsDir, recordFile: recordFile(ctx.cfg), svDir: dir, docx: docxName, briefDir: bdir,
    batchDir: batchDir || '(none)', pipelineDir: batchDir ? path.join(batchDir, '.pipeline') : '(none)',
    requestFile: batchDir ? path.join(batchDir, 'request.json') : '(none)',
    progressFile: batchDir ? path.join(batchDir, 'PROGRESS.jsonl') : '(none)',
    logsDir: batchDir ? path.join(batchDir, '.engine') : '(none)',
    deliveryDir: batchDir ? path.join(batchDir, 'delivery') : '(none)',
    task: task || meta.name || '',
    briefNote: dataBlock('about the brief', `Task: ${task || ''}\nBrief name: ${meta.name || ''}\nAd format chosen in the app: ${meta.formatId || 'not set'}\nProduct: ${meta.product || ''}`),
  });
  say('The supervisor is checking the brief.');
  const r = await runSupervisor(ctx, { dir, purpose: 'supervise-batch', prompt, signal, events, hint: { titles: [meta.name, opened?.brief?.title], rows: opened?.brief?.rows || [], formatId: meta.formatId || null, task } });
  if (r.cancelled || signal?.aborted) { fail('the run was stopped.'); return { ran: false, cancelled: true, line: 'Delivered. Not supervised: the run was stopped.' }; }
  if (!r.ok) return fail(`the supervisor's run stopped (${r.error || 'no reason given'}).`);
  const sv = readSupervision(dir);
  if (!sv) return fail('the supervisor finished without writing its file.');

  // Place its suggestions (its `apply` kept), try the ones it marks apply: true, apply those that add nothing.
  const list = supervisorSuggestions(sv.suggestions, [], { keepApply: true });
  const svFile = path.join(dir, 'SUPERVISED.json');
  writeJsonFile(svFile, { suggestions: list });
  const resolvedFile = path.join(dir, 'resolved.json');
  let res;
  try { res = await py(ctx.cfg, ['resolve-suggestions', '--brief', bdir, '--review', svFile]); }
  catch (e) { return fail(`its suggestions could not be placed on the brief (${e.message}).`); }
  const auto = ctx.cfg.supervisor?.autoApply !== false;
  const placed = res.suggestions || [];
  const wanted = auto ? placed.filter(canApply) : [];
  const changed = []; const notes = [];
  if (wanted.length) {
    say(`Trying the supervisor's ${wanted.length} ${wanted.length === 1 ? 'change' : 'changes'} on a copy of the brief.`);
    writeJsonFile(resolvedFile, res);
    const first = await tryTrial(ctx, bdir, resolvedFile, wanted.map((x) => x.id));
    const blamed = new Set((first.new || []).flatMap((n) => n.sids || []));
    const ok = first.checked ? wanted.filter((x) => (first.applied || []).includes(x.id) && !blamed.has(x.id)) : [];
    if (!first.checked) notes.push('Its changes were not applied: they could not be checked on a copy of the brief.');
    // Applied one at a time, each guarded: a change only goes in when nothing hard gets worse.
    await withLock(`brief:${briefId}`, async () => {
      for (const x of ok) {
        try {
          const a = await py(ctx.cfg, ['apply-suggestion', '--brief', bdir, '--suggestion', JSON.stringify(x), '--guard']);
          remember(ctx, briefId, a.brief, { updatedAt: nowIso() });
          x.state = 'accepted'; x.step = a.brief?.version;
          changed.push(changeLine(x));
        } catch (e) {
          notes.push(`A change was not applied (${x.title || x.id}): ${e.code === 'would_regress' ? 'it would add a problem to the brief.' : e.message}`);
        }
      }
    });
    for (const x of wanted) if (x.state !== 'accepted' && !ok.includes(x)) notes.push(`A change was left as a card (${x.title || x.id}): it would add a problem to the brief.`);
  }
  // The record: every suggestion, the applied ones accepted (one undo step each, so an undo reopens its card).
  const byId = new Map(placed.map((x) => [x.id, x]));
  for (const x of wanted) if (x.state === 'accepted') byId.set(x.id, { ...byId.get(x.id), state: 'accepted' });
  writeJsonFile(resolvedFile, { ...res, suggestions: placed.map((x) => byId.get(x.id)) });
  const trial = await tryTrial(ctx, bdir, resolvedFile);
  writeJsonFile(path.join(dir, 'CHECK.json'), { ...stripOk(trial), rounds: 0, history: [{ round: 0, checked: !!trial.checked, newCount: (trial.new || []).length, fixedCount: (trial.fixed || []).length }] });
  const summary = markChecks(resolvedFile, trial, 0);
  const s = stateOf(dir);
  s.suggestionStates = { ...(s.suggestionStates || {}) }; s.suggestionSteps = { ...(s.suggestionSteps || {}) };
  for (const x of wanted) if (x.state === 'accepted') { s.suggestionStates[x.id] = 'accepted'; if (Number.isFinite(x.step)) s.suggestionSteps[x.id] = x.step; }
  s.check = summary;
  s.supervisor = supervisorBlock(sv, [...notes, ...gateNotes(batchDir, task)]);
  s.changedBeforeDelivery = changed;
  s.status = 'done'; s.finishedAt = nowIso();
  saveState(dir, s);
  remember(ctx, briefId, {}, { supervisionId: id });

  // The lessons folder: the brief's entry for the record of past briefs, and what the run missed.
  const base = { source: 'supervise-batch', briefId, briefName: meta.name ?? null, formatId: meta.formatId ?? null, batchId: batchId || null, task: task || null, supervisionId: id };
  if (sv.recordEntry && typeof sv.recordEntry === 'object' && !Array.isArray(sv.recordEntry)) appendLessons(ctx, RECORD_FILE, [{ time: nowIso(), ...base, entry: sv.recordEntry }]);
  appendLessons(ctx, MISSED_FILE, missedLines(sv, base));
  const open = placed.filter((x) => x.state !== 'accepted').length;
  events.emit('done', { status: 'done', verdict: sv.verdict ?? null, suggestions: placed.length, check: summary });
  const parts = [changed.length ? `changed ${changed.length} ${changed.length === 1 ? 'thing' : 'things'}` : 'changed nothing', open ? `left ${open} ${open === 1 ? 'suggestion' : 'suggestions'} for you` : null].filter(Boolean);
  return { ran: true, supervisionId: id, line: `Delivered. The supervisor checked it and ${parts.join(' and ')}.` };
}
