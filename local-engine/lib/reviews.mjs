// Reviews: the comprehensive-review skill run on a brief's .docx; REVIEW.json mapped onto the brief's
// rows by the brief program; suggestions accepted (as written, or rewritten with her note) or dismissed.
// Since 2026-12-15 (contract docs/superpowers/specs/2026-12-15-supervisor-and-review-guard.md): every
// suggestion is tried on a copy of the brief before the review is shown (the trial, CHECK.json), the review's
// own session rewrites the ones that would add a problem (repair rounds), and an accept is guarded the same
// way (409 would_regress, unless she says "Apply anyway"). Each decision is written to the decisions record.
import fs from 'node:fs';
import path from 'node:path';
import { err } from './http.mjs';
import { newId, checkId, readJsonFile, writeJsonFile, nowIso, withLock } from './store.mjs';
import { logFor } from './events.mjs';
import { render, dataBlock, template } from './prompts.mjs';
import { cellLimits } from './formats.mjs';
import { brief as py } from './py.mjs';
import { metaOf, remember, rewriteFromSuggestion, writePlaceChanges, briefEvents } from './briefs.mjs';
import { record, decisionEntry } from './decisions.mjs';
import { superviseReview } from './supervise.mjs';
import { runPlace } from './engine/index.mjs';

const live = new Map(); // reviewId → AbortController (held from the run's start until it is done, repairs included)
const pointer = (ctx, id) => path.join(ctx.ws.root, 'reviews', `${checkId('review', id)}.json`);

// A review's pointer names its brief; the supervisor's record of a delivery (kind 'supervision') has the same
// shape and a review id, and lives in the brief's supervision/ folder instead of review/.
function locate(ctx, id) {
  const p = readJsonFile(pointer(ctx, id), null);
  if (!p || !p.briefId) throw err(404, 'not_found', 'No such review.');
  const dir = p.kind === 'supervision' ? ctx.ws.supervisionDir(p.briefId, id) : ctx.ws.reviewDir(p.briefId, id);
  return { briefId: p.briefId, dir };
}

export const reviewEvents = (ctx, id) => { const { dir } = locate(ctx, id); return logFor(`review:${id}`, path.join(dir, 'events.jsonl')); };
export const stateOf = (dir) => readJsonFile(path.join(dir, 'state.json'), {});
export const saveState = (dir, s) => writeJsonFile(path.join(dir, 'state.json'), s);

// The files a review (and later the supervisor) reads beside the brief: PLACES.json {places:[{placeId, name,
// text}]} (every place outside the script table, from the brief program) and AUTHORED.json {authored:{rowId:
// {field: text}}} (the cells she typed herself). Written before the run starts.
export async function writeBriefFiles(ctx, briefId, dir) {
  const bdir = ctx.ws.briefDir(briefId);
  let places = [];
  try { places = (await py(ctx.cfg, ['places', '--brief', bdir])).places || []; } catch (e) { console.error('[review] places:', e.message); }
  writeJsonFile(path.join(dir, 'PLACES.json'), { places });
  const ed = readJsonFile(path.join(bdir, 'editor.json'), {}) || {};
  writeJsonFile(path.join(dir, 'AUTHORED.json'), { authored: ed.authored && typeof ed.authored === 'object' ? ed.authored : {} });
}

export async function createReview(ctx, body) {
  const briefId = checkId('brief', body.briefId);
  const bdir = ctx.ws.briefDir(briefId);
  if (!fs.existsSync(path.join(bdir, 'editor.json'))) throw err(404, 'not_found', 'That brief is not in the workspace.');
  const depth = body.depth === 'deep' ? 'deep' : 'default';
  const id = newId('review');
  const dir = ctx.ws.reviewDir(briefId, id);
  fs.mkdirSync(dir, { recursive: true });
  writeJsonFile(pointer(ctx, id), { briefId });
  const meta = metaOf(ctx, briefId) || {};
  const name = meta.name || 'brief';

  // The reviewer reads the brief as it stands now, rendered by the skill's own renderer.
  const exp = await withLock(`brief:${briefId}`, async () => {
    const e = await py(ctx.cfg, ['export', '--brief', bdir]);
    await writeBriefFiles(ctx, briefId, dir);
    return e;
  });
  const src = exp.path || exp.docx || exp.file;
  if (!src || !fs.existsSync(src)) throw err(502, 'export', 'The brief could not be turned into a Word document for the review.');
  const docxName = `${name.replace(/[\u0000-\u001f/\\:]+/g, ' ').trim() || 'brief'}.docx`;
  fs.copyFileSync(src, path.join(dir, docxName));

  saveState(dir, { id, briefId, depth, by: 'review', status: 'running', createdAt: nowIso(), progressOffset: 0, lines: [], suggestionStates: {} });
  remember(ctx, briefId, {}, { reviewId: id });
  const events = logFor(`review:${id}`, path.join(dir, 'events.jsonl'));
  events.emit('status', { status: 'running', depth });
  const controller = new AbortController();
  live.set(id, controller);
  run(ctx, id, briefId, dir, docxName, depth, controller)
    .catch((e) => console.error('[review]', e))
    .finally(() => { if (live.get(id) === controller) live.delete(id); });
  return { reviewId: id };
}

// A progress line of the review: kept in state.json (the last ten) and sent as an event.
export function sayer(dir, events) {
  return (line) => {
    const s = stateOf(dir);
    s.lines = [...(s.lines || []), line].slice(-10);
    saveState(dir, s);
    events.emit('progress', { line });
  };
}

// Follows PROGRESS.jsonl, which the run appends to, every 0.7 s while it runs. -> stop()
export function followProgress(dir, events) {
  const poll = () => {
    const s = stateOf(dir);
    const pf = path.join(dir, 'PROGRESS.jsonl');
    if (!fs.existsSync(pf)) return;
    const text = fs.readFileSync(pf, 'utf8');
    const lines = text.split('\n').filter(Boolean);
    const seen = s.progressOffset || 0;
    if (lines.length <= seen) return;
    for (const raw of lines.slice(seen)) {
      let p; try { p = JSON.parse(raw); } catch { continue; }
      const line = typeof p?.line === 'string' ? p.line.slice(0, 400) : '';
      if (!line) continue;
      s.lines = [...(s.lines || []), line].slice(-10);
      events.emit('progress', { line });
    }
    s.progressOffset = lines.length;
    saveState(dir, s);
  };
  const timer = setInterval(poll, 700);
  return () => { clearInterval(timer); poll(); };
}

const keepSession = (dir, sessionId) => {
  if (!sessionId) return;
  const s = stateOf(dir);
  if (s.sessionId !== sessionId) { s.sessionId = sessionId; saveState(dir, s); }
};

async function run(ctx, id, briefId, dir, docxName, depth, controller) {
  const events = logFor(`review:${id}`, path.join(dir, 'events.jsonl'));
  const say = sayer(dir, events);
  const skill = ctx.cfg.skills.review;
  const meta = metaOf(ctx, briefId) || {};
  const opened = await py(ctx.cfg, ['open', '--brief', ctx.ws.briefDir(briefId)]).catch(() => null);
  const limits = cellLimits(ctx.cfg, meta.formatId);
  const prompt = render('review.md', {
    skill, skillDir: path.join(ctx.cfg.skillsDir, skill), skillsDir: ctx.cfg.skillsDir, reviewDir: dir, docx: docxName,
    depthLabel: depth === 'deep' ? 'deep review (the three extra ledger readers)' : 'default review',
    briefNote: dataBlock('about the brief', `Brief name: ${meta.name || ''}\nAd format chosen in the app: ${meta.formatId || 'not set'}\nProduct: ${meta.product || ''}`),
    cellLimits: limits,
    jsonForm: template('review-json-form.md'),
  });
  const stop = followProgress(dir, events);
  const r = await ctx.engine.run({
    ...runPlace(ctx.cfg, dir), prompt, tools: ctx.cfg.tools.review, timeoutMs: ctx.cfg.timeoutsMinutes.review * 60000, signal: controller.signal,
    purpose: 'review', hint: { titles: [meta.name, opened?.brief?.title], rows: opened?.brief?.rows || [], depth },
    onEvent: (ev) => {
      if (ev.type === 'progress') events.emit('engine', { line: ev.text });
      if (ev.type === 'session') keepSession(dir, ev.sessionId);
    },
  });
  stop();
  keepSession(dir, r.sessionId); // the review's own session: a repair round resumes it
  const fail = (status, message) => {
    const s = stateOf(dir);
    s.status = status; s.error = message; saveState(dir, s);
    events.emit('error', { status, message });
  };
  if (!r.ok) return fail(r.cancelled ? 'cancelled' : 'failed', r.error || 'The review stopped.');
  const rj = path.join(dir, 'REVIEW.json');
  if (!fs.existsSync(rj)) return fail('failed', `The review finished without its suggestions file.${r.stopReason ? ` ${r.stopReason}` : ''}`);

  // Place, try, repair (the status stays 'running' through all of it), then the supervisor's place.
  let out;
  try {
    out = await checkAndRepair(ctx, { id, briefId, dir, controller, say, events, limits, meta });
  } catch (e) {
    return fail('failed', `The suggestions could not be placed on the brief: ${e.message}`);
  }
  if (out.cancelled || controller.signal.aborted) return fail('cancelled', 'Stopped.');
  const sv = await superviseReview(ctx, {
    id, briefId, dir, signal: controller.signal, say,
    resolvedFile: path.join(dir, 'resolved.json'), checkFile: path.join(dir, 'CHECK.json'),
    placesFile: path.join(dir, 'PLACES.json'), authoredFile: path.join(dir, 'AUTHORED.json'),
  }).catch((e) => { console.error('[supervise]', e); return { ran: false }; });
  if (sv?.cancelled || controller.signal.aborted) return fail('cancelled', 'Stopped.');

  const s = stateOf(dir);
  s.status = 'done'; s.finishedAt = nowIso(); saveState(dir, s);
  const v = view(ctx, id);
  events.emit('done', { status: 'done', verdict: v.verdict, counts: v.counts, suggestions: v.suggestions.length, check: v.check || null });
}

// ---------------------------------------------------------------- the trial and the repair rounds
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function checkLine(t) {
  if (!t.checked) return 'The suggestions could not be checked on a copy of the brief.';
  const hard = (t.new || []).filter((n) => !n.soft).length;
  const soft = (t.new || []).length - hard;
  if (!hard && !soft) return `Accepting every suggestion adds no new problem${t.fixed?.length ? ` and fixes ${plural(t.fixed.length, 'problem', 'problems')}` : ''}.`;
  return `Accepting every suggestion would add ${plural(hard, 'problem', 'problems')}${soft ? ` and ${plural(soft, 'thing to look at', 'things to look at')}` : ''}.`;
}

// Resolve → trial → CHECK.json; while the trial finds something new and rounds are left, the review's own
// session rewrites the suggestions that caused it. Then each suggestion is marked with its check.
// -> {cancelled?, check}
async function checkAndRepair(ctx, { id, briefId, dir, controller, say, events, limits, meta }) {
  const bdir = ctx.ws.briefDir(briefId);
  const rj = path.join(dir, 'REVIEW.json');
  const resolvedFile = path.join(dir, 'resolved.json');
  const maxRounds = Math.max(0, Math.floor(Number(ctx.cfg.review?.repairRounds ?? 2)) || 0);
  const history = [];
  let round = 0; let trial = null; let stopped = null;
  for (;;) {
    if (controller.signal.aborted) return { cancelled: true };
    say(round ? `Placing the rewritten suggestions on the brief (round ${round}).` : 'Placing the suggestions on the brief.');
    const res = await py(ctx.cfg, ['resolve-suggestions', '--brief', bdir, '--review', rj]);
    writeJsonFile(resolvedFile, res);
    if (controller.signal.aborted) return { cancelled: true };
    say('Trying every suggestion on a copy of the brief.');
    try {
      trial = await py(ctx.cfg, ['trial-suggestions', '--brief', bdir, '--review', resolvedFile]);
    } catch (e) {
      trial = { checked: false, applied: [], failed: [], skipped: [], new: [], fixed: [], excluded: [], error: e.message };
    }
    history.push({ round, checked: !!trial.checked, newCount: (trial.new || []).length, fixedCount: (trial.fixed || []).length });
    writeJsonFile(path.join(dir, 'CHECK.json'), { ...stripOk(trial), rounds: round, history });
    say(checkLine(trial));
    if (!trial.checked || !(trial.new || []).length || round >= maxRounds) break;
    const sessionId = stateOf(dir).sessionId;
    if (!sessionId) { stopped = 'The review\'s session was not kept, so it could not rewrite them.'; break; }
    round += 1;
    say(`Repair round ${round}: the review rewrites the suggestions that would add a problem.`);
    const rr = await repairRound(ctx, { dir, controller, events, sessionId, round, maxRounds, trial, limits, meta });
    if (rr.cancelled) return { cancelled: true };
    if (!rr.ok) { stopped = rr.error; round -= 1; break; } // rounds counts the repairs that ran
  }
  if (stopped) say(`${stopped} The suggestions that would add a problem are marked instead.`);
  const summary = markChecks(resolvedFile, trial, round);
  const s = stateOf(dir);
  s.check = summary; s.repairRounds = round; if (stopped) s.repairStopped = stopped;
  saveState(dir, s);
  return { check: summary };
}

const stripOk = (o) => { const { ok, ...rest } = o || {}; return rest; };

// One repair round: the review's session is resumed with the problems and the suggestions that caused them.
// Only those suggestions may change (and new ones in their groups); every other suggestion is put back
// exactly as it was, whatever the run wrote. -> {ok, error?, cancelled?}
async function repairRound(ctx, { dir, controller, events, sessionId, round, maxRounds, trial, limits, meta }) {
  const rj = path.join(dir, 'REVIEW.json');
  const beforeText = fs.readFileSync(rj, 'utf8');
  let before;
  try { before = JSON.parse(beforeText); } catch { return { ok: false, error: 'The suggestions file could not be read.' }; }
  fs.writeFileSync(path.join(dir, `REVIEW.before-repair-${round}.json`), beforeText);
  const list = Array.isArray(before.suggestions) ? before.suggestions : [];
  const sids = new Set((trial.new || []).flatMap((n) => n.sids || []));
  const flagged = list.filter((x) => sids.has(x.id));
  if (!flagged.length) return { ok: false, error: 'No suggestion could be named as the cause.' };
  const problems = (trial.new || []).map((n) => ({ text: n.text, level: n.level, soft: !!n.soft, rowId: n.rowId ?? null, suggestions: n.sids || [], how: n.how || null }));
  writeJsonFile(path.join(dir, 'REPAIR.json'), { round, problems, suggestions: flagged });
  const prompt = render('review-repair.md', {
    round, rounds: maxRounds, reviewDir: dir, cellLimits: limits,
    problems: dataBlock('the problems', problems.map((p) => `- [${p.soft ? 'to look at' : 'problem'}] ${p.text} (caused by: ${p.suggestions.join(', ') || 'unknown'})`).join('\n')),
    suggestions: dataBlock('the suggestions to rewrite', JSON.stringify(flagged, null, 1)),
  });
  const stop = followProgress(dir, events);
  const r = await ctx.engine.run({
    ...runPlace(ctx.cfg, dir), prompt, resumeSessionId: sessionId, tools: ctx.cfg.tools.review,
    timeoutMs: ctx.cfg.timeoutsMinutes.review * 60000, signal: controller.signal, purpose: 'review-repair',
    hint: { round, problems, sids: [...sids], formatId: meta.formatId || null },
    onEvent: (ev) => { if (ev.type === 'progress') events.emit('engine', { line: ev.text }); },
  });
  stop();
  if (r.cancelled) { fs.writeFileSync(rj, beforeText); return { cancelled: true }; }
  if (!r.ok) {
    fs.writeFileSync(rj, beforeText);
    return { ok: false, error: r.resumeFailed ? 'The review\'s session could not be resumed.' : `The review could not rewrite them (${r.error || 'it stopped'}).` };
  }
  keepSession(dir, r.sessionId);
  let after;
  try { after = JSON.parse(fs.readFileSync(rj, 'utf8')); } catch { after = null; }
  if (!after || !Array.isArray(after.suggestions)) {
    fs.writeFileSync(rj, beforeText);
    return { ok: false, error: 'The rewritten suggestions file could not be read.' };
  }
  writeJsonFile(rj, mergeRepair(before, after, sids));
  return { ok: true };
}

// The review after a repair: the run's version of the flagged suggestions (a flagged one it dropped stays as
// it was), every other suggestion exactly as before, and new suggestions only in a flagged one's group.
export function mergeRepair(before, after, sids) {
  const byId = new Map(after.suggestions.filter((x) => x && typeof x === 'object' && typeof x.id === 'string').map((x) => [x.id, x]));
  const oldIds = new Set(before.suggestions.map((x) => x.id));
  const groups = new Set(before.suggestions.filter((x) => sids.has(x.id)).map((x) => x.group || x.id));
  const out = before.suggestions.map((x) => (sids.has(x.id) && byId.has(x.id) ? byId.get(x.id) : x));
  for (const x of after.suggestions) {
    if (!x || oldIds.has(x.id) || typeof x.id !== 'string' || !groups.has(x.group)) continue;
    oldIds.add(x.id); // an id the run repeated among its new suggestions is kept once (state is keyed by id)
    let at = -1;
    out.forEach((y, i) => { if ((y.group || y.id) === x.group) at = i; });
    out.splice(at + 1, 0, x);
  }
  return { ...before, ...(after.counts ? { counts: after.counts } : {}), ...(after.gate ? { gate: after.gate } : {}), suggestions: out };
}

// Each suggestion's check in resolved.json, from the last trial: a hard problem caused by it (by its row or
// its group alone) → {ok:false, warnings}: shown as advice, "Apply anyway" only. A problem found only in
// combination, or one to look at, → {ok:true, warnings}. -> the review's check summary
export function markChecks(resolvedFile, trial, rounds) {
  const res = readJsonFile(resolvedFile, {}) || {};
  const list = res.suggestions || [];
  const checked = !!trial?.checked;
  if (checked) {
    const hard = new Map(); const soft = new Map();
    const add = (m, sid, t) => { if (!m.has(sid)) m.set(sid, []); if (!m.get(sid).includes(t)) m.get(sid).push(t); };
    for (const n of trial.new || []) for (const sid of n.sids || []) add(!n.soft && n.how !== 'combination' ? hard : soft, sid, n.text);
    const applied = new Set(trial.applied || []);
    for (const x of list) {
      delete x.check;
      if (x.state && x.state !== 'open') continue; // applied already (the supervisor's own changes at delivery)
      if (hard.has(x.id)) x.check = { ok: false, warnings: [...hard.get(x.id), ...(soft.get(x.id) || [])] };
      else if (soft.has(x.id) || applied.has(x.id)) x.check = { ok: true, warnings: soft.get(x.id) || [] };
    }
  }
  const hardCount = (trial?.new || []).filter((n) => !n.soft).length;
  const summary = { checked, newCount: (trial?.new || []).length, hardCount, softCount: (trial?.new || []).length - hardCount, fixedCount: (trial?.fixed || []).length, rounds };
  writeJsonFile(resolvedFile, { ...res, suggestions: list, check: summary });
  return summary;
}

// ---------------------------------------------------------------- the supervisor's word on a review
const STAMPS = new Set(['endorsed', 'corrected', 'not-recommended']);
const str = (v, n = 4000) => (typeof v === 'string' ? v.slice(0, n) : '');
const cellsOf = (c) => (c && typeof c === 'object' && !Array.isArray(c) && typeof c.shot === 'string'
  ? { shot: str(c.shot), line: str(c.line), overlay: str(c.overlay) } : null);

// The supervisor's own suggestions, made safe to place beside a review's: source 'supervisor', an id and a
// group that clash with none of the review's, `apply` kept only when asked (a delivery). -> [suggestion]
export function supervisorSuggestions(list, taken = [], { keepApply = false } = {}) {
  const ids = new Set(taken.map((x) => x.id));
  const groups = new Set(taken.map((x) => x.group).filter(Boolean));
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object' || typeof raw.kind !== 'string') continue;
    const x = { ...raw, source: 'supervisor' };
    let id = typeof x.id === 'string' && /^[\w.-]{1,50}$/.test(x.id) ? x.id : `sv${out.length + 1}`;
    if (ids.has(id)) { let n = 1; while (ids.has(`sv-${id}${n > 1 ? `-${n}` : ''}`)) n++; id = `sv-${id}${n > 1 ? `-${n}` : ''}`; }
    ids.add(id); x.id = id;
    if (typeof x.group === 'string' && x.group && groups.has(x.group)) x.group = `sv-${x.group}`;
    if (!x.group) x.group = id;
    const cells = cellsOf(x.cells); if (cells) x.cells = cells; else delete x.cells;
    if (keepApply) x.apply = x.apply === true; else delete x.apply;
    out.push(x);
  }
  return out;
}

// A review's suggestions with the supervisor's stamps on them (SUPERVISION.json `stamps`), and the
// supervisor's own suggestions after them. A corrected one keeps the review's words as reviewProposed /
// reviewCells and takes the supervisor's as proposed / cells (so Accept applies them). -> [suggestion]
export function mergeSupervision(reviewList, sv) {
  const stamps = new Map((Array.isArray(sv?.stamps) ? sv.stamps : []).filter((t) => t && typeof t.id === 'string' && STAMPS.has(t.stamp)).map((t) => [t.id, t]));
  const merged = (Array.isArray(reviewList) ? reviewList : []).map((x0) => {
    const x = { ...x0 };
    const t = stamps.get(x.id);
    if (!t) return x;
    x.supervisor = { stamp: t.stamp, reason: str(t.reason, 1000) };
    if (t.stamp !== 'corrected') return x;
    const cells = cellsOf(t.cells);
    if (cells && x.kind === 'add-row') {
      x.reviewCells = x.cells ?? null; x.reviewProposed = x.proposed ?? '';
      x.cells = cells; x.proposed = typeof t.proposed === 'string' ? t.proposed : cells[x.field || 'shot'] ?? cells.shot;
    } else if (typeof t.proposed === 'string') {
      x.reviewProposed = x.proposed ?? ''; x.proposed = t.proposed;
    }
    return x;
  });
  return [...merged, ...supervisorSuggestions(sv?.suggestions, merged)];
}

// The supervisor's verdict block as GET /reviews/:id gives it.
export function supervisorBlock(sv, notChecked = []) {
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    verdict: str(sv?.verdict, 300), verdictWhy: str(sv?.verdictWhy, 2000),
    missed: list(sv?.missed).filter((m) => m && typeof m === 'object').map((m) => ({ class: str(m.class, 200), where: str(m.where, 300), stage: str(m.stage, 60) })),
    gates: list(sv?.gates).filter((g) => g && typeof g === 'object').map((g) => ({ gate: str(g.gate, 8), present: g.present === true, obeyed: g.obeyed === true, note: str(g.note, 1000) })),
    notChecked: [...list(sv?.notChecked).filter((n) => typeof n === 'string').map((n) => n.slice(0, 1000)), ...notChecked],
  };
}

// The supervisor's record of a delivered brief: a review-shaped record (a review id, so GET /reviews/:id and
// the editor's review mode open it), in briefs/<briefId>/supervision/<id>/, with the brief's export,
// PLACES.json and AUTHORED.json. by 'supervisor'. -> {id, dir, docxName}
export async function createSupervision(ctx, { briefId, batchId = null, task = null }) {
  const id = newId('review');
  const dir = ctx.ws.supervisionDir(briefId, id);
  fs.mkdirSync(dir, { recursive: true });
  writeJsonFile(pointer(ctx, id), { briefId, kind: 'supervision' });
  const meta = metaOf(ctx, briefId) || {};
  const bdir = ctx.ws.briefDir(briefId);
  const exp = await withLock(`brief:${briefId}`, async () => {
    const e = await py(ctx.cfg, ['export', '--brief', bdir]);
    await writeBriefFiles(ctx, briefId, dir);
    return e;
  });
  const src = exp.path || exp.docx || exp.file;
  const docxName = `${(meta.name || 'brief').replace(/[\u0000-\u001f/\\:]+/g, ' ').trim() || 'brief'}.docx`;
  if (src && fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, docxName));
  saveState(dir, { id, briefId, depth: 'supervision', by: 'supervisor', status: 'running', createdAt: nowIso(), progressOffset: 0, lines: [], suggestionStates: {}, batchId, task });
  return { id, dir, docxName };
}

// Each suggestion as the review shows it: its state, and (Part 6) what the engine left for her to do when it
// carried out a card outside the table (`todo`; `nothingToChange` when it found nothing in the brief to change).
function suggestionsOf(dir) {
  const res = readJsonFile(path.join(dir, 'resolved.json'), null);
  const list = res?.suggestions || res?.review?.suggestions || [];
  const st = stateOf(dir);
  const states = st.suggestionStates || {};
  const todos = st.todos || {};
  return list.map((x) => {
    const t = todos[x.id];
    return { ...x, state: states[x.id] || (x.state && x.state !== 'open' ? x.state : 'open'), ...(t ? { todo: t.text, ...(t.nothing ? { nothingToChange: true } : {}) } : {}) };
  });
}

function view(ctx, id) {
  const { briefId, dir } = locate(ctx, id);
  const s = stateOf(dir);
  // The supervisor's record of a delivery has no REVIEW.json: its head is SUPERVISION.json.
  const raw = readJsonFile(path.join(dir, 'REVIEW.json'), null) || (s.by === 'supervisor' ? readJsonFile(path.join(dir, 'SUPERVISION.json'), null) : null) || {};
  const res = readJsonFile(path.join(dir, 'resolved.json'), {}) || {};
  const head = { ...raw, ...(res.review || {}) };
  const md = path.join(dir, 'REVIEW.md');
  const out = { id, briefId, depth: s.depth, by: s.by || 'review', status: s.status, progress: s.lines || [], error: s.error || null };
  if (s.status === 'done') {
    Object.assign(out, {
      verdict: head.verdict ?? null, verdictWhy: head.verdictWhy ?? null, labelled: head.labelled ?? null, reads: head.reads ?? null,
      counts: head.counts ?? {}, confirmBeforeBuild: head.confirmBeforeBuild ?? [], suggestions: suggestionsOf(dir),
      toRule: head.toRule ?? [], keptByRule: head.keptByRule ?? [], holdsUp: head.holdsUp ?? [],
      reportMarkdown: fs.existsSync(md) ? fs.readFileSync(md, 'utf8') : '',
    });
    const check = s.check || res.check; // older reviews have neither
    if (check) out.check = check;
    if (s.supervisor) out.supervisor = s.supervisor; // the supervisor's pass (absent when it did not run)
    if (Array.isArray(s.changedBeforeDelivery)) out.changedBeforeDelivery = s.changedBeforeDelivery;
  }
  return out;
}

export function getReview(ctx, id) { return { review: view(ctx, id) }; }

// ---------------------------------------------------------------- her decisions
function noteDecision(ctx, { briefId, reviewId, sug, action, note, written, todo, via }) {
  record(ctx, decisionEntry(sug, { action, note, written, todo, via, reviewId, briefId, meta: metaOf(ctx, briefId) || {} }));
}

// An add-row with a picture of its own (older reviews' resolved.json can mark a row with no cells applicable).
const hasPicture = (x) => !!(x.cells && typeof x.cells === 'object' && typeof x.cells.shot === 'string' && x.cells.shot.trim());

// The texts of a would_regress refusal, for a second try with her note.
const problemTexts = (e) => (Array.isArray(e?.extra?.new) ? e.extra.new : []).map((n) => (typeof n === 'string' ? n : n?.text)).filter(Boolean);

export async function actOnSuggestion(ctx, id, sid, body) {
  const { briefId, dir } = locate(ctx, id);
  const s0 = stateOf(dir);
  if (s0.status !== 'done') throw err(409, 'not_ready', 'The review is not finished yet.');
  if (typeof sid !== 'string' || !/^[\w.-]{1,60}$/.test(sid)) throw err(404, 'not_found', 'No such suggestion.');
  const sug = suggestionsOf(dir).find((x) => x.id === sid);
  if (!sug) throw err(404, 'not_found', 'No such suggestion.');
  const action = body.action;
  const bdir = ctx.ws.briefDir(briefId);
  // step: the brief's version after the change an accept made (its undo step); an undo back past it reopens it.
  const setState = (state, step) => {
    const s = stateOf(dir);
    s.suggestionStates = { ...(s.suggestionStates || {}), [sid]: state };
    const steps = { ...(s.suggestionSteps || {}) };
    if (state === 'accepted' && Number.isFinite(step)) steps[sid] = step; else delete steps[sid];
    s.suggestionSteps = steps;
    saveState(dir, s);
    return suggestionsOf(dir).find((x) => x.id === sid) || { ...sug, state };
  };
  const decided = (act, extra = {}) => noteDecision(ctx, { briefId, reviewId: id, sug, action: act, ...extra });

  // done (Part 6.3): handled by her, nothing changed in the brief; counts as handled, never as accepted.
  if (action === 'dismiss' || action === 'reopen' || action === 'done') {
    if (action === 'reopen' && sug.state === 'accepted') throw err(409, 'accepted', 'That suggestion is applied. Undo the change to reopen it.');
    if (action === 'done' && sug.state === 'accepted') throw err(409, 'already', 'That suggestion is already accepted.');
    const b = await py(ctx.cfg, ['open', '--brief', bdir]);
    const out = { brief: { ...b.brief, id: briefId }, suggestion: setState({ dismiss: 'dismissed', reopen: 'open', done: 'done' }[action]) };
    decided(action);
    return out;
  }
  if (action !== 'accept') throw err(400, 'bad_action', 'Choose accept, done, dismiss or reopen.');
  if (sug.state === 'accepted') throw err(409, 'already', 'That suggestion is already accepted.');
  const override = body.override === true; // "Apply anyway": the guard is skipped, and the record says so
  const anchor = sug.kind === 'change-place' ? sug.placeId : sug.kind === 'add-row' ? (sug.afterRowId || sug.rowId) : sug.rowId;
  const instruction = typeof body.instruction === 'string' ? body.instruction.trim().slice(0, 4000) : '';
  const noteAsTyped = typeof body.instruction === 'string' ? body.instruction : ''; // the decisions record keeps it verbatim
  const events = briefEvents(ctx, briefId);
  const guard = override ? [] : ['--guard'];
  const place = { ctx, id, briefId, dir, sid, sug, instruction, noteAsTyped, override, setState, decided, events, guard };
  // A card outside the table (Part 6): no row, a row that is no longer in the brief, or no place the brief program
  // can find (a change-place whose words are not found once any more). The engine works out the changes to the
  // brief's places, with or without her note. Decided on the brief as it is now, as the browser decides it.
  if (await isOutside(ctx, bdir, sug, anchor)) return acceptPlace(place);
  // Rows the review's earlier adds after the same row became: a new row goes after the last of them.
  const afterRows = sug.kind === 'add-row' ? earlierAdds(dir, sug) : [];
  const afterArgs = afterRows.length ? ['--after-rows', JSON.stringify(afterRows)] : [];
  const keepAdded = (r) => {
    if (sug.kind !== 'add-row' || !Array.isArray(r?.added) || !r.added.length) return;
    const s = stateOf(dir); s.inserted = { ...(s.inserted || {}), [sid]: r.added }; saveState(dir, s);
  };

  if (!instruction) {
    if (sug.kind === 'instruction' || (sug.kind !== 'remove-row' && sug.kind !== 'add-row' && sug.proposed == null)) throw err(409, 'needs_note', 'This suggestion has no ready text. Accept it with a note.');
    if (sug.kind === 'add-row' && (sug.applicable === false || !hasPicture(sug))) throw err(409, 'needs_note', 'This new row has no picture. Accept it with a note and the engine writes the whole row.');
    if (sug.applicable === false || sug.canAccept === false) throw err(409, 'not_found_in_row', 'The words this suggestion changes are no longer in the row. Accept it with a note instead.');
    const done = await withLock(`brief:${briefId}`, async () => {
      let r;
      try {
        r = await py(ctx.cfg, ['apply-suggestion', '--brief', bdir, '--suggestion', JSON.stringify(sug), ...afterArgs, ...guard]);
      } catch (e) {
        // its place's words have moved on since the review, or its row is gone: the engine carries it out instead
        if ((sug.kind === 'change-place' && e.code === 'not_applicable') || e.code === 'unknown_row') return null;
        throw e;
      }
      keepAdded(r);
      remember(ctx, briefId, r.brief, { updatedAt: nowIso() });
      const out = { brief: { ...r.brief, id: briefId }, suggestion: setState('accepted', r.brief?.version), ...(r.changed ? { changed: r.changed } : {}) };
      decided(override ? 'override' : 'accept');
      return out;
    });
    return done || acceptPlace(place);
  }

  // With her note: the engine writes it; a first try the guard refuses gets one more try with the problems
  // in the prompt, then the refusal (409 would_regress with the list) stands.
  // "Apply anyway" after a refused note applies the rewrite that was refused (kept in state.refused[sid] with
  // its note), never a new one nobody has seen; with no kept rewrite for the same note it writes one.
  const rowAnchor = sug.kind === 'change-place' ? null : anchor;
  events.emit('working', { rowId: rowAnchor, target: 'suggestion', suggestionId: sid, state: 'start' });
  const keepRefused = (w) => {
    const s = stateOf(dir);
    s.refused = { ...(s.refused || {}), [sid]: { instruction, ...(w.row ? { row: w.row } : { text: w.text }), at: nowIso() } };
    saveState(dir, s);
  };
  const dropRefused = () => {
    const s = stateOf(dir);
    if (!s.refused || !s.refused[sid]) return;
    const { [sid]: _gone, ...rest } = s.refused; s.refused = rest; saveState(dir, s);
  };
  try {
    const out = await withLock(`brief:${briefId}`, async () => {
      const applyWritten = async (w) => {
        const args = ['apply-suggestion', '--brief', bdir, '--suggestion', JSON.stringify(sug), ...(w.row ? ['--row', JSON.stringify(w.row)] : ['--text', w.text]), ...afterArgs, ...guard];
        try {
          return { r: await py(ctx.cfg, args), written: w.row || w.text };
        } catch (e) {
          if (e.code === 'would_regress') keepRefused(w);
          throw e;
        }
      };
      const tryOnce = async (warnings) => applyWritten(await rewriteFromSuggestion(ctx, briefId, sug, instruction, { warnings }));
      const kept = override ? (stateOf(dir).refused || {})[sid] : null;
      let got;
      if (kept && kept.instruction === instruction && (kept.row || typeof kept.text === 'string')) {
        got = await applyWritten(kept.row ? { row: kept.row } : { text: kept.text });
      } else {
        try {
          got = await tryOnce([]);
        } catch (e) {
          if (e.code !== 'would_regress' || override) throw e;
          got = await tryOnce(problemTexts(e));
        }
      }
      dropRefused();
      keepAdded(got.r);
      remember(ctx, briefId, got.r.brief, { updatedAt: nowIso() });
      const res = { brief: { ...got.r.brief, id: briefId }, suggestion: setState('accepted', got.r.brief?.version), ...(got.r.changed ? { changed: got.r.changed } : {}) };
      decided(override ? 'override' : 'accept-with-note', { note: noteAsTyped, written: got.written });
      return res;
    });
    events.emit('working', { rowId: rowAnchor, target: 'suggestion', suggestionId: sid, state: 'done' });
    return out;
  } catch (e) {
    events.emit('working', { rowId: rowAnchor, target: 'suggestion', suggestionId: sid, state: 'failed', message: e.message });
    throw e;
  }
}

// True when a suggestion has nothing in the brief as it is now to be applied to: no anchor; a row anchor that is
// no longer in the brief (deleted since the review: the browser shows such a card outside the table too); a
// change-place whose quoted words are no longer found exactly once in its place, nor once in any one other place
// (the brief program's own rule, suggestions._resolve_place).
async function isOutside(ctx, bdir, sug, anchor) {
  if (!anchor) return true;
  if (sug.kind === 'change-place') {
    if (sug.applicable === false) return true;
    const cur = typeof sug.current === 'string' ? sug.current : '';
    if (!cur) return true;
    const places = (await py(ctx.cfg, ['places', '--brief', bdir])).places || [];
    const count = (t) => (typeof t === 'string' ? t.split(cur).length - 1 : 0);
    const own = places.find((p) => p.placeId === anchor);
    if (own && count(own.text) === 1) return false;
    const hits = places.filter((p) => count(p.text) > 0);
    return !(hits.length === 1 && count(hits[0].text) === 1);
  }
  return !(await rowIdsOf(ctx, bdir)).has(anchor);
}

const rowIdsOf = async (ctx, bdir) => new Set(((await py(ctx.cfg, ['open', '--brief', bdir])).brief?.rows || []).map((r) => r.id));

// The rows the same review's earlier adds after the same row became (state.inserted, kept since Part 6): the
// review's order is kept when its added rows are accepted one at a time. Earlier = before it in the review's list.
function earlierAdds(dir, sug) {
  const list = suggestionsOf(dir);
  const at = list.findIndex((x) => x.id === sug.id);
  const anchor = sug.afterRowId || sug.rowId;
  const inserted = stateOf(dir).inserted || {};
  return list.slice(0, Math.max(0, at))
    .filter((x) => x.kind === 'add-row' && x.state === 'accepted' && (x.afterRowId || x.rowId) === anchor)
    .flatMap((x) => (Array.isArray(inserted[x.id]) ? inserted[x.id] : []));
}

// "Apply it" (or "Apply with my note") on a card outside the table (contract Part 6.2): the engine writes the
// changes to the brief's places (briefs.writePlaceChanges, checked as data there), they go in as one guarded
// save and one undo step; a first try the guard refuses is written once more with the problems, then the
// refusal stands. No change and a sentence for her → 409 nothing_to_change (the sentence is kept as the card's
// todo). "Apply anyway" applies the answer that was refused (kept in state.refused), never a new one.
async function acceptPlace({ ctx, id, briefId, dir, sid, sug, instruction, noteAsTyped, override, setState, decided, events, guard }) {
  const bdir = ctx.ws.briefDir(briefId);
  const keepTodo = (text, nothing) => {
    const s = stateOf(dir);
    const todos = { ...(s.todos || {}) };
    if (text || nothing) todos[sid] = { text, ...(nothing ? { nothing: true } : {}) }; else delete todos[sid];
    s.todos = todos; saveState(dir, s);
  };
  const refusedOf = () => (stateOf(dir).refused || {})[sid];
  const keepRefused = (w) => { const s = stateOf(dir); s.refused = { ...(s.refused || {}), [sid]: { instruction, places: w, at: nowIso() } }; saveState(dir, s); };
  const dropRefused = () => { const s = stateOf(dir); if (s.refused?.[sid]) { const { [sid]: _g, ...rest } = s.refused; s.refused = rest; saveState(dir, s); } };
  // The card keeps only the engine's own sentence as her todo (an empty one when it gave none: the card then says
  // there was nothing to change and offers her note, without repeating itself).
  const nothing = (w) => {
    keepTodo(w.todo || '', true);
    return err(409, 'nothing_to_change', w.todo || 'The engine found nothing in the brief to change for this one.');
  };
  events.emit('working', { rowId: null, target: 'suggestion', suggestionId: sid, state: 'start' });
  try {
    const out = await withLock(`brief:${briefId}`, async () => {
      const apply = async (w) => {
        try {
          return await py(ctx.cfg, ['apply-suggestion', '--brief', bdir, '--suggestion', JSON.stringify(sug), '--places', JSON.stringify({ changes: w.changes, adds: w.adds }), ...guard]);
        } catch (e) {
          if (e.code === 'would_regress') keepRefused(w);
          // The brief program's own check of the answer (changes that overlap, a computed figure changed): the
          // engine's answer could not be used, the brief is as it was, and a new try writes a new answer.
          if (e.code === 'not_applicable' || e.code === 'bad_op') {
            const why = String(e.message || 'it could not be applied.').trim();
            throw err(502, 'engine_answer', `The engine's answer could not be used: ${why.charAt(0).toLowerCase()}${why.slice(1)} Nothing was changed. Try again.`);
          }
          throw e;
        }
      };
      const kept = override ? refusedOf() : null;
      let w; let r;
      if (kept && kept.instruction === instruction && kept.places) {
        w = kept.places; r = await apply(w);
      } else {
        w = await writePlaceChanges(ctx, briefId, sug, instruction);
        if (!w.changes.length && !w.adds.length) throw nothing(w);
        try {
          r = await apply(w);
        } catch (e) {
          if (e.code !== 'would_regress' || override) throw e;
          w = await writePlaceChanges(ctx, briefId, sug, instruction, { warnings: problemTexts(e) });
          if (!w.changes.length && !w.adds.length) throw nothing(w);
          r = await apply(w);
        }
      }
      dropRefused();
      keepTodo(w.todo, false);
      remember(ctx, briefId, r.brief, { updatedAt: nowIso() });
      const res = { brief: { ...r.brief, id: briefId }, suggestion: setState('accepted', r.brief?.version), ...(r.changed ? { changed: r.changed } : {}) };
      decided(override ? 'override' : instruction ? 'accept-with-note' : 'accept', { ...(instruction ? { note: noteAsTyped } : {}), written: { changes: w.changes, adds: w.adds }, todo: w.todo });
      return res;
    });
    events.emit('working', { rowId: null, target: 'suggestion', suggestionId: sid, state: 'done' });
    return out;
  } catch (e) {
    events.emit('working', { rowId: null, target: 'suggestion', suggestionId: sid, state: 'failed', message: e.message });
    throw e;
  }
}

// POST /reviews/:id/sets/:group: every open member of a group that can go in as written, in the safe order,
// one guard, one save (one undo step; an undo reopens every member). body {action:'accept', override?}.
// -> {brief, suggestions: [every member, as the review shows it now], changed}
export async function acceptSet(ctx, id, group, body) {
  const { briefId, dir } = locate(ctx, id);
  if (stateOf(dir).status !== 'done') throw err(409, 'not_ready', 'The review is not finished yet.');
  if (typeof group !== 'string' || !group || group.length > 200) throw err(404, 'not_found', 'No such set of suggestions.');
  if ((body.action || 'accept') !== 'accept') throw err(400, 'bad_action', 'A set can only be accepted.');
  const override = body.override === true;
  const members = suggestionsOf(dir).filter((x) => x.group === group);
  if (!members.length) throw err(404, 'not_found', 'No such set of suggestions.');
  const ready = (x) => x.state === 'open' && x.applicable !== false && x.canAccept !== false && x.kind !== 'instruction'
    && (x.kind !== 'add-row' || hasPicture(x))
    && (x.kind === 'remove-row' || x.kind === 'add-row' || x.proposed != null) && (override || x.check?.ok !== false)
    && (x.kind === 'change-place' ? !!x.placeId : x.kind === 'add-row' ? !!(x.afterRowId || x.rowId) : !!x.rowId);
  const bdir = ctx.ws.briefDir(briefId);
  // A member whose row is no longer in the brief is a card outside the table now: never placed again by its label.
  const ids = await rowIdsOf(ctx, bdir);
  const take = members.filter((x) => ready(x) && (x.kind === 'change-place' || ids.has(x.kind === 'add-row' ? (x.afterRowId || x.rowId) : x.rowId)));
  if (!take.length) throw err(409, 'advice_only', 'None of this set can be applied as written.');
  return withLock(`brief:${briefId}`, async () => {
    const r = await py(ctx.cfg, ['apply-suggestions', '--brief', bdir, '--suggestions', '-', ...(override ? [] : ['--guard'])], JSON.stringify(take));
    remember(ctx, briefId, r.brief, { updatedAt: nowIso() });
    const applied = new Set(Array.isArray(r.applied) ? r.applied : take.map((x) => x.id));
    const s = stateOf(dir);
    s.suggestionStates = { ...(s.suggestionStates || {}) };
    s.suggestionSteps = { ...(s.suggestionSteps || {}) };
    for (const sid of applied) {
      s.suggestionStates[sid] = 'accepted';
      if (Number.isFinite(r.brief?.version)) s.suggestionSteps[sid] = r.brief.version;
    }
    saveState(dir, s);
    for (const x of take) if (applied.has(x.id)) noteDecision(ctx, { briefId, reviewId: id, sug: x, action: override ? 'override' : 'accept', via: 'set' });
    const now = suggestionsOf(dir).filter((x) => x.group === group);
    return { brief: { ...r.brief, id: briefId }, suggestions: now, changed: Array.isArray(r.changed) ? r.changed : [] };
  });
}

// After an undo of the brief: every suggestion (in any of the brief's reviews) whose accept made a step
// that is now undone goes back to open. `version` is the brief's version after the undo; an accept
// recorded step v (the version its change made), so v > version means that change is gone. Several
// steps undone at once reopen all of theirs (a set's members share one step). -> [{reviewId, suggestionId}]
export function reopenUndone(ctx, briefId, version) {
  const out = [];
  if (!Number.isFinite(version)) return out;
  // The supervisor's own changes at delivery are undo steps too: their cards reopen the same way.
  const dirs = [];
  for (const [sub, at] of [['review', (r) => ctx.ws.reviewDir(briefId, r)], ['supervision', (r) => ctx.ws.supervisionDir(briefId, r)]]) {
    const root = path.join(ctx.ws.briefDir(briefId), sub);
    if (!fs.existsSync(root)) continue;
    for (const rid of fs.readdirSync(root)) if (/^rv_[a-z0-9]{12}$/.test(rid)) dirs.push([rid, at(rid)]);
  }
  for (const [rid, dir] of dirs) {
    const s = stateOf(dir);
    const steps = s.suggestionSteps || {};
    const reopened = [];
    for (const [sid, step] of Object.entries(steps)) {
      if (step > version && (s.suggestionStates || {})[sid] === 'accepted') {
        s.suggestionStates[sid] = 'open'; delete steps[sid]; reopened.push(sid);
        out.push({ reviewId: rid, suggestionId: sid });
      }
    }
    if (reopened.length) {
      s.suggestionSteps = steps; saveState(dir, s);
      const all = suggestionsOf(dir);
      for (const sid of reopened) {
        const sug = all.find((x) => x.id === sid);
        if (sug) noteDecision(ctx, { briefId, reviewId: rid, sug, action: 'reopen', via: 'undo' });
      }
    }
  }
  return out;
}

// The brief's latest review as GET /reviews/:id gives it, or null (used by the undo answer).
export function latestReviewOf(ctx, briefId) {
  const rid = metaOf(ctx, briefId)?.reviewId;
  if (!rid) return null;
  try { return view(ctx, rid); } catch { return null; }
}

// At the helper's start: a review or a supervision record left 'running' by a helper that closed can never
// finish (its run is gone, and cancel cannot reach it). A review whose suggestions were already placed and
// tried (state.check written) opens as done, not supervised; any other ends failed. -> [reviewId]
export function recoverReviews(ctx) {
  const root = path.join(ctx.ws.root, 'reviews');
  const out = [];
  if (!fs.existsSync(root)) return out;
  for (const f of fs.readdirSync(root)) {
    const m = /^(rv_[a-z0-9]{12})\.json$/.exec(f);
    if (!m || live.has(m[1])) continue;
    let dir;
    try { ({ dir } = locate(ctx, m[1])); } catch { continue; }
    const s = stateOf(dir);
    if (s.status !== 'running') continue;
    const why = 'Not supervised: the helper closed.';
    const placed = s.by !== 'supervisor' && s.check && fs.existsSync(path.join(dir, 'resolved.json')) && fs.existsSync(path.join(dir, 'CHECK.json'));
    if (placed) {
      s.status = 'done'; s.finishedAt = nowIso();
      if (!s.supervisor) s.supervisor = supervisorBlock(null, [why]);
    } else {
      s.status = 'failed';
      s.error = s.by === 'supervisor' ? why : 'The helper closed before the review finished. Start the review again.';
      if (s.by === 'supervisor') s.supervisor = supervisorBlock(null, [why]);
    }
    saveState(dir, s);
    out.push(m[1]);
  }
  return out;
}

export function cancelReview(ctx, id) {
  locate(ctx, id);
  const c = live.get(id);
  if (c) c.abort();
  return getReview(ctx, id);
}
