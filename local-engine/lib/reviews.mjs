// Reviews: the comprehensive-review skill run on a brief's .docx; REVIEW.json mapped onto the brief's
// rows by the brief program; suggestions accepted (as written, or rewritten with her note) or dismissed.
import fs from 'node:fs';
import path from 'node:path';
import { err } from './http.mjs';
import { newId, checkId, readJsonFile, writeJsonFile, nowIso, withLock } from './store.mjs';
import { logFor } from './events.mjs';
import { render, dataBlock, template } from './prompts.mjs';
import { brief as py } from './py.mjs';
import { metaOf, remember, rewriteFromSuggestion, briefEvents } from './briefs.mjs';
import { runPlace } from './engine/index.mjs';

const live = new Map(); // reviewId → AbortController
const pointer = (ctx, id) => path.join(ctx.ws.root, 'reviews', `${checkId('review', id)}.json`);

function locate(ctx, id) {
  const p = readJsonFile(pointer(ctx, id), null);
  if (!p || !p.briefId) throw err(404, 'not_found', 'No such review.');
  const dir = ctx.ws.reviewDir(p.briefId, id);
  return { briefId: p.briefId, dir };
}

export const reviewEvents = (ctx, id) => { const { dir } = locate(ctx, id); return logFor(`review:${id}`, path.join(dir, 'events.jsonl')); };
const stateOf = (dir) => readJsonFile(path.join(dir, 'state.json'), {});
const saveState = (dir, s) => writeJsonFile(path.join(dir, 'state.json'), s);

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
  const exp = await withLock(`brief:${briefId}`, () => py(ctx.cfg, ['export', '--brief', bdir]));
  const src = exp.path || exp.docx || exp.file;
  if (!src || !fs.existsSync(src)) throw err(502, 'export', 'The brief could not be turned into a Word document for the review.');
  const docxName = `${name.replace(/[\u0000-\u001f/\\:]+/g, ' ').trim() || 'brief'}.docx`;
  fs.copyFileSync(src, path.join(dir, docxName));

  saveState(dir, { id, briefId, depth, status: 'running', createdAt: nowIso(), progressOffset: 0, lines: [], suggestionStates: {} });
  remember(ctx, briefId, {}, { reviewId: id });
  const events = logFor(`review:${id}`, path.join(dir, 'events.jsonl'));
  events.emit('status', { status: 'running', depth });
  run(ctx, id, briefId, dir, docxName, depth).catch((e) => console.error('[review]', e));
  return { reviewId: id };
}

async function run(ctx, id, briefId, dir, docxName, depth) {
  const events = logFor(`review:${id}`, path.join(dir, 'events.jsonl'));
  const skill = ctx.cfg.skills.review;
  const meta = metaOf(ctx, briefId) || {};
  const opened = await py(ctx.cfg, ['open', '--brief', ctx.ws.briefDir(briefId)]).catch(() => null);
  const prompt = render('review.md', {
    skill, skillDir: path.join(ctx.cfg.skillsDir, skill), skillsDir: ctx.cfg.skillsDir, reviewDir: dir, docx: docxName,
    depthLabel: depth === 'deep' ? 'deep review (the three extra ledger readers)' : 'default review',
    briefNote: dataBlock('about the brief', `Brief name: ${meta.name || ''}\nAd format chosen in the app: ${meta.formatId || 'not set'}\nProduct: ${meta.product || ''}`),
    jsonForm: template('review-json-form.md'),
  });
  const controller = new AbortController();
  live.set(id, controller);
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
  const r = await ctx.engine.run({
    ...runPlace(ctx.cfg, dir), prompt, tools: ctx.cfg.tools.review, timeoutMs: ctx.cfg.timeoutsMinutes.review * 60000, signal: controller.signal,
    purpose: 'review', hint: { titles: [meta.name, opened?.brief?.title], rows: opened?.brief?.rows || [], depth },
    onEvent: (ev) => { if (ev.type === 'progress') events.emit('engine', { line: ev.text }); },
  });
  clearInterval(timer); poll(); live.delete(id);
  const s = stateOf(dir);
  if (!r.ok) {
    s.status = r.cancelled ? 'cancelled' : 'failed'; s.error = r.error; saveState(dir, s);
    events.emit('error', { status: s.status, message: r.error || 'The review stopped.' });
    return;
  }
  const rj = path.join(dir, 'REVIEW.json');
  if (!fs.existsSync(rj)) {
    s.status = 'failed'; s.error = `The review finished without its suggestions file.${r.stopReason ? ` ${r.stopReason}` : ''}`; saveState(dir, s);
    events.emit('error', { status: 'failed', message: s.error });
    return;
  }
  try {
    const res = await py(ctx.cfg, ['resolve-suggestions', '--brief', ctx.ws.briefDir(briefId), '--review', rj]);
    writeJsonFile(path.join(dir, 'resolved.json'), res);
    s.status = 'done'; s.finishedAt = nowIso(); saveState(dir, s);
    const v = view(ctx, id);
    events.emit('done', { status: 'done', verdict: v.verdict, counts: v.counts, suggestions: v.suggestions.length });
  } catch (e) {
    s.status = 'failed'; s.error = `The suggestions could not be placed on the brief: ${e.message}`; saveState(dir, s);
    events.emit('error', { status: 'failed', message: s.error });
  }
}

function suggestionsOf(dir) {
  const res = readJsonFile(path.join(dir, 'resolved.json'), null);
  const list = res?.suggestions || res?.review?.suggestions || [];
  const states = stateOf(dir).suggestionStates || {};
  return list.map((x) => ({ ...x, state: states[x.id] || (x.state && x.state !== 'open' ? x.state : 'open') }));
}

function view(ctx, id) {
  const { briefId, dir } = locate(ctx, id);
  const s = stateOf(dir);
  const raw = readJsonFile(path.join(dir, 'REVIEW.json'), {}) || {};
  const res = readJsonFile(path.join(dir, 'resolved.json'), {}) || {};
  const head = { ...raw, ...(res.review || {}) };
  const md = path.join(dir, 'REVIEW.md');
  const out = { id, briefId, depth: s.depth, status: s.status, progress: s.lines || [], error: s.error || null };
  if (s.status === 'done') {
    Object.assign(out, {
      verdict: head.verdict ?? null, verdictWhy: head.verdictWhy ?? null, labelled: head.labelled ?? null, reads: head.reads ?? null,
      counts: head.counts ?? {}, confirmBeforeBuild: head.confirmBeforeBuild ?? [], suggestions: suggestionsOf(dir),
      toRule: head.toRule ?? [], keptByRule: head.keptByRule ?? [], holdsUp: head.holdsUp ?? [],
      reportMarkdown: fs.existsSync(md) ? fs.readFileSync(md, 'utf8') : '',
    });
  }
  return out;
}

export function getReview(ctx, id) { return { review: view(ctx, id) }; }

export async function actOnSuggestion(ctx, id, sid, body) {
  const { briefId, dir } = locate(ctx, id);
  const s0 = stateOf(dir);
  if (s0.status !== 'done') throw err(409, 'not_ready', 'The review is not finished yet.');
  if (typeof sid !== 'string' || !/^[\w.-]{1,60}$/.test(sid)) throw err(404, 'not_found', 'No such suggestion.');
  const sug = suggestionsOf(dir).find((x) => x.id === sid);
  if (!sug) throw err(404, 'not_found', 'No such suggestion.');
  const action = body.action;
  const bdir = ctx.ws.briefDir(briefId);
  const setState = (state) => { const s = stateOf(dir); s.suggestionStates = { ...(s.suggestionStates || {}), [sid]: state }; saveState(dir, s); return { ...sug, state }; };

  if (action === 'dismiss') {
    const b = await py(ctx.cfg, ['open', '--brief', bdir]);
    return { brief: { ...b.brief, id: briefId }, suggestion: setState('dismissed') };
  }
  if (action !== 'accept') throw err(400, 'bad_action', 'Choose accept or dismiss.');
  if (sug.state === 'accepted') throw err(409, 'already', 'That suggestion is already accepted.');
  const anchor = sug.kind === 'add-row' ? (sug.afterRowId || sug.rowId) : sug.rowId;
  if (!anchor) throw err(409, 'advice_only', 'This suggestion is about a place outside the script table, so it cannot be applied here.');
  const instruction = typeof body.instruction === 'string' ? body.instruction.trim().slice(0, 4000) : '';
  const events = briefEvents(ctx, briefId);

  if (!instruction) {
    if (sug.kind === 'instruction' || (sug.kind !== 'remove-row' && sug.proposed == null)) throw err(409, 'needs_note', 'This suggestion has no ready text. Accept it with a note.');
    if (sug.applicable === false || sug.canAccept === false) throw err(409, 'not_found_in_row', 'The words this suggestion changes are no longer in the row. Accept it with a note instead.');
    return withLock(`brief:${briefId}`, async () => {
      const r = await py(ctx.cfg, ['apply-suggestion', '--brief', bdir, '--suggestion', JSON.stringify(sug)]);
      remember(ctx, briefId, r.brief);
      return { brief: { ...r.brief, id: briefId }, suggestion: setState('accepted'), ...(r.changed ? { changed: r.changed } : {}) };
    });
  }

  events.emit('working', { rowId: anchor, target: 'suggestion', suggestionId: sid, state: 'start' });
  try {
    const out = await withLock(`brief:${briefId}`, async () => {
      const text = await rewriteFromSuggestion(ctx, briefId, sug, instruction);
      const r = await py(ctx.cfg, ['apply-suggestion', '--brief', bdir, '--suggestion', JSON.stringify(sug), '--text', text]);
      remember(ctx, briefId, r.brief);
      return { brief: { ...r.brief, id: briefId }, suggestion: setState('accepted'), ...(r.changed ? { changed: r.changed } : {}) };
    });
    events.emit('working', { rowId: anchor, target: 'suggestion', suggestionId: sid, state: 'done' });
    return out;
  } catch (e) {
    events.emit('working', { rowId: anchor, target: 'suggestion', suggestionId: sid, state: 'failed', message: e.message });
    throw e;
  }
}

export function cancelReview(ctx, id) {
  locate(ctx, id);
  const c = live.get(id);
  if (c) c.abort();
  return getReview(ctx, id);
}
