/**
 * The reviews open in the editor, held at module level and keyed by review
 * id (a hidden module unmounts; the review and its pending answers stay).
 * Screens read one with useReviewState(id).
 *
 * The review is what the engine returned. Accepting or dismissing a
 * suggestion goes through the brief's queue (briefStore.runOnBrief), so it
 * never runs at the same time as another change to that brief; the brief
 * and the suggestion are then replaced by the engine's answer.
 *
 * A review that is still running is followed through its events until it is
 * done, then read again.
 *
 * The engine checks every accept: a change that would add a problem to the
 * brief is refused (409 would_regress) and the brief does not move. The card
 * then keeps the list of problems (work.problems) and offers "Apply anyway",
 * which sends the same accept again with override.
 */

import { useSyncExternalStore } from 'react';
import type { RegressProblem, Review, ReviewSuggestion, SuggestionAction } from '../engine/engineTypes';
import type { EngineErrorCode } from '../engine/engineTypes';
import { noteEngineError } from '../engine/engineConnection';
import { isAbortError, toEngineError } from '../engine/engineErrors';
import { editorClient } from './editorClient';
import { afterKey, getBriefState, runOnBrief } from './briefStore';
import type { ActionResult } from './briefStore';
import { suggestionAnchor, suggestionMode } from './editorFormat';
import { setApplyOrder, setEngineMember, setKey } from './reviewView';

export interface SuggestionWork {
  phase: 'waiting' | 'working' | 'error';
  /** 'set': "Accept the set" (the error shows on the card that carries the button). 'apply': "Apply it" on a
   *  card outside the table (the engine works out the change). 'done': "Mark as done". */
  action: 'accept' | 'note' | 'write' | 'apply' | 'done' | 'dismiss' | 'reopen' | 'set';
  message: string | null;
  /** The engine refused the change: what it would have added to the brief. "Apply anyway" sends it again. */
  problems?: readonly RegressProblem[];
  /** The note she sent with it, so "Apply anyway" sends the same note. */
  note?: string;
}

export interface ReviewState {
  id: string;
  load: 'idle' | 'loading' | 'ready' | 'error';
  review: Review | null;
  loadError: string | null;
  loadErrorCode: EngineErrorCode | null;
  /** Per-suggestion work, keyed by suggestion id. */
  work: Readonly<Record<string, SuggestionWork>>;
  /** Following the review's progress while it runs. */
  following: boolean;
}

const states = new Map<string, ReviewState>();
const listeners = new Map<string, Set<() => void>>();
const follows = new Map<string, AbortController>();
/** The latest read of each review: an older answer that lands later is dropped. */
const reads = new Map<string, number>();

function blank(id: string): ReviewState {
  return { id, load: 'idle', review: null, loadError: null, loadErrorCode: null, work: {}, following: false };
}

export function getReviewState(id: string): ReviewState {
  let s = states.get(id);
  if (!s) {
    s = blank(id);
    states.set(id, s);
  }
  return s;
}

function set(id: string, patch: Partial<ReviewState> | ((s: ReviewState) => Partial<ReviewState>)): void {
  const cur = getReviewState(id);
  states.set(id, { ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) });
  for (const l of listeners.get(id) ?? []) {
    try {
      l();
    } catch (err) {
      console.error('[reviewStore] listener failed', err);
    }
  }
}

function setWork(id: string, sid: string, value: SuggestionWork | null): void {
  set(id, (s) => {
    const work = { ...s.work };
    if (value) work[sid] = value;
    else delete work[sid];
    return { work };
  });
}

export function subscribeReview(id: string, listener: () => void): () => void {
  let group = listeners.get(id);
  if (!group) {
    group = new Set();
    listeners.set(id, group);
  }
  group.add(listener);
  return () => {
    group.delete(listener);
  };
}

export function useReviewState(id: string): ReviewState {
  return useSyncExternalStore(
    (l) => subscribeReview(id, l),
    () => getReviewState(id),
    () => getReviewState(id),
  );
}

// ─── Loading and following ──────────────────────────────────────────────────

export async function loadReview(id: string, force = false): Promise<void> {
  const s = getReviewState(id);
  if (s.load === 'loading') return;
  if (s.review && s.review.status !== 'running' && !force) return;
  set(id, { load: s.review ? 'ready' : 'loading', loadError: null, loadErrorCode: null });
  const seq = (reads.get(id) ?? 0) + 1;
  reads.set(id, seq);
  try {
    const review = await editorClient().getReview(id);
    if (reads.get(id) !== seq) return;
    set(id, { review, load: 'ready' });
    if (review.status === 'running') follow(id);
  } catch (err) {
    if (reads.get(id) !== seq) return;
    const e = toEngineError(err);
    noteEngineError(e);
    if (getReviewState(id).review) set(id, { load: 'ready' });
    else set(id, { load: 'error', loadError: e.message, loadErrorCode: e.code });
  }
}

/** Follows a running review: progress lines as they come, then the result. */
function follow(id: string): void {
  if (follows.has(id)) return;
  const ctrl = new AbortController();
  follows.set(id, ctrl);
  set(id, { following: true });
  let ended = false;
  // The stream first replays every line from the start: those replace the lines
  // the read gave (else each would show twice), then new ones are added.
  let replaced = false;
  void editorClient()
    .reviewEvents(
      id,
      (ev) => {
        if (ev.type === 'progress') {
          const first = !replaced;
          replaced = true;
          set(id, (s) => (s.review ? { review: { ...s.review, progress: first ? [ev.line] : [...s.review.progress, ev.line] } } : {}));
        } else if (ev.type === 'done') {
          ended = true;
          ctrl.abort();
        }
      },
      ctrl.signal,
    )
    .catch((err: unknown) => {
      if (!isAbortError(err)) noteEngineError(toEngineError(err));
    })
    .finally(() => {
      follows.delete(id);
      set(id, { following: false });
      // Stopped by hand: leave it. Ended: read the result. Lost: look again shortly.
      if (ctrl.signal.aborted && !ended) return;
      setTimeout(() => void loadReview(id, true), ended ? 0 : 3_000);
    });
}

export function stopFollowing(id: string): void {
  follows.get(id)?.abort();
}

// ─── Acting on a suggestion ─────────────────────────────────────────────────

function replaceSuggestion(id: string, next: ReviewSuggestion): void {
  set(id, (s) => {
    if (!s.review?.suggestions) return {};
    return {
      review: {
        ...s.review,
        suggestions: s.review.suggestions.map((x) => (x.id === next.id ? { ...x, ...next } : x)),
      },
    };
  });
}

function act(
  reviewId: string,
  sug: ReviewSuggestion,
  action: Exclude<SuggestionWork['action'], 'set'>,
  instruction: string | null,
  override = false,
): Promise<ActionResult> {
  const review = getReviewState(reviewId).review;
  if (!review) return Promise.resolve({ ok: false, message: 'The review is not loaded.', code: 'not_found' });
  const anchor = suggestionAnchor(sug);
  const key = sug.kind === 'add-row' && anchor ? afterKey(anchor) : (anchor ?? `suggestion:${sug.id}`);
  const writes = action === 'note' || action === 'write' || action === 'apply';
  setWork(reviewId, sug.id, { phase: 'waiting', action, message: null });
  return runOnBrief(review.briefId, {
    key,
    work: 'suggestion',
    phase: writes ? 'writing' : 'saving',
    flash: action !== 'dismiss' && action !== 'reopen' && action !== 'done',
    onStart: () => setWork(reviewId, sug.id, { phase: 'working', action, message: null }),
    run: async () => {
      let body: SuggestionAction;
      if (action === 'dismiss' || action === 'reopen' || action === 'done') body = { action };
      else {
        body = instruction ? { action: 'accept', instruction } : { action: 'accept' };
        if (override) body.override = true;
      }
      const out = await editorClient().resolveSuggestion(reviewId, sug.id, body);
      replaceSuggestion(reviewId, out.suggestion);
      return { brief: out.brief, changed: out.changed };
    },
  }).then((r) => {
    // Nothing to change: the engine keeps the sentence on the suggestion (todo, nothingToChange); the card shows
    // it from there, with Mark as done and Dismiss.
    const nothing = !r.ok && r.code === 'nothing_to_change';
    setWork(reviewId, sug.id, r.ok || nothing ? null : failedWork(action, r, action === 'note' ? (instruction ?? undefined) : undefined));
    // A change can open, close or move other suggestions: read the whole review again.
    if (r.ok || nothing) void reloadReview(reviewId);
    return r;
  });
}

/** The card's state after a change failed; a refused one keeps its list of problems. */
function failedWork(action: SuggestionWork['action'], r: Extract<ActionResult, { ok: false }>, note?: string): SuggestionWork {
  const w: SuggestionWork = { phase: 'error', action, message: r.message };
  if (r.problems) w.problems = r.problems;
  if (note) w.note = note;
  return w;
}

/**
 * Reads a finished review again (after an accept, a dismiss or an undo), so
 * every card shows the engine's states: a suggestion whose change was undone
 * shows open again.
 */
export function reloadReview(reviewId: string): Promise<void> {
  const s = getReviewState(reviewId);
  if (!s.review || s.review.status !== 'done') return Promise.resolve();
  return loadReview(reviewId, true);
}

/** The reviews open on a brief (to read again after an undo on that brief). */
export function reviewsOfBrief(briefId: string): string[] {
  return [...states.values()].filter((s) => s.review?.briefId === briefId).map((s) => s.id);
}

/** Puts a dismissed suggestion back to open (an accepted one comes back by undoing its change). */
export function reopenSuggestion(reviewId: string, sug: ReviewSuggestion): Promise<ActionResult> {
  return act(reviewId, sug, 'reopen', null);
}

/** Applies the proposed words as they are. */
export function acceptSuggestion(reviewId: string, sug: ReviewSuggestion): Promise<ActionResult> {
  return act(reviewId, sug, 'accept', null);
}

/** The engine rewrites the row from the suggestion and her note. */
export function acceptWithNote(reviewId: string, sug: ReviewSuggestion, note: string): Promise<ActionResult> {
  return act(reviewId, sug, 'note', note.trim());
}

/** "Apply it" on a card outside the table: the engine works out the change in the brief's notes, cast, sets or
 *  export list and applies it as one undo step ("Apply with my note" is acceptWithNote). */
export function applySuggestion(reviewId: string, sug: ReviewSuggestion): Promise<ActionResult> {
  return act(reviewId, sug, 'apply', null);
}

/** "Mark as done": she handles it herself; nothing changes in the brief. */
export function markDone(reviewId: string, sug: ReviewSuggestion): Promise<ActionResult> {
  return act(reviewId, sug, 'done', null);
}

/** A suggestion with no exact words: the engine writes it from the suggestion alone. */
export function writeSuggestion(reviewId: string, sug: ReviewSuggestion): Promise<ActionResult> {
  return act(reviewId, sug, 'write', 'Make the change the suggestion asks for, as it is written.');
}

/**
 * "Apply anyway": the change the engine refused (or flagged before she tried
 * it) is sent again with override, so the engine skips its check. A refused
 * set is sent again as a set, a refused note with the same note: the engine
 * then applies the rewrite it refused (the one whose problems she saw), not a
 * new one.
 */
export function applyAnyway(reviewId: string, sug: ReviewSuggestion): Promise<ActionResult> {
  const w = getReviewState(reviewId).work[sug.id];
  if (w?.action === 'set') return acceptSet(reviewId, sug, true);
  if (w?.action === 'note' && w.note) return act(reviewId, sug, 'note', w.note, true);
  if (w?.action === 'apply') return act(reviewId, sug, 'apply', null, true);
  return act(reviewId, sug, 'accept', null, true);
}

export function dismissSuggestion(reviewId: string, sug: ReviewSuggestion): Promise<ActionResult> {
  return act(reviewId, sug, 'dismiss', null);
}

export function clearSuggestionError(reviewId: string, sid: string): void {
  if (getReviewState(reviewId).work[sid]?.phase === 'error') setWork(reviewId, sid, null);
}

/**
 * Accepts every member of a suggestion's set that can be applied as written,
 * in one call (POST /reviews/:id/sets/:group): the engine applies them in the
 * order that keeps rows in place (setApplyOrder: word changes first, then
 * rows added and removed from the bottom up), checks the brief once, and
 * makes one undo step. A member an earlier change has made inapplicable is
 * left open. When the engine refuses the set, the card that carries the
 * button keeps the list; `override` ("Apply anyway") skips the check.
 *
 * Then the set's members outside the table (setEngineMember) are carried out
 * one after another with "Apply it"; one the engine finds nothing to change
 * for stays open with its sentence. If the ready part is refused, none of
 * them runs; the first other failure stops the rest.
 */
export async function acceptSet(reviewId: string, sug: ReviewSuggestion, override = false): Promise<ActionResult> {
  const review = getReviewState(reviewId).review;
  const brief = review ? getBriefState(review.briefId).brief : null;
  if (!review?.suggestions || !brief) return { ok: false, message: 'The review is not loaded.', code: 'not_found' };
  const key = setKey(sug);
  const group = sug.group?.trim() ?? '';
  const rows = new Map(brief.rows.map((r) => [r.id, r] as const));
  const members = review.suggestions.filter((s) => setKey(s) === key && s.state === 'open');
  // With override a member held back only by the check goes in too.
  const acceptable = members.filter((s) => {
    const mode = suggestionMode(override ? { ...s, check: undefined } : s, rows);
    return mode === 'accept';
  });
  const engineIds = members.filter((s) => setEngineMember(s, rows)).map((s) => s.id);
  if (!group || (acceptable.length === 0 && engineIds.length === 0)) return { ok: false, message: 'Nothing in this set can be applied.', code: 'bad_request' };
  for (const id of engineIds) setWork(reviewId, id, { phase: 'waiting', action: 'apply', message: null });
  let r: ActionResult = { ok: true };
  if (acceptable.length > 0) {
    r = await acceptReady(reviewId, review.briefId, sug, key, group, setApplyOrder(brief, acceptable), override);
    if (!r.ok) {
      for (const id of engineIds) setWork(reviewId, id, null);
      return r;
    }
  }
  return applyOneByOne(reviewId, engineIds, r);
}

/** The set's ready members in one call (one check, one undo step). */
function acceptReady(
  reviewId: string,
  briefId: string,
  sug: ReviewSuggestion,
  key: string,
  group: string,
  order: readonly ReviewSuggestion[],
  override: boolean,
): Promise<ActionResult> {
  for (const s of order) setWork(reviewId, s.id, { phase: 'waiting', action: 'set', message: null });
  return runOnBrief(briefId, {
    key: `set:${key}`,
    work: 'suggestion',
    phase: 'saving',
    flash: true,
    onStart: () => {
      for (const s of order) setWork(reviewId, s.id, { phase: 'working', action: 'set', message: null });
    },
    run: async () => {
      const out = await editorClient().acceptSuggestionSet(reviewId, group, override ? { action: 'accept', override: true } : { action: 'accept' });
      for (const next of out.suggestions) replaceSuggestion(reviewId, next);
      return { brief: out.brief, changed: out.changed };
    },
  }).then((r) => {
    for (const s of order) setWork(reviewId, s.id, null);
    // An engine older than this page has no set call: its router answers "No such call." Then the set goes
    // in the way it did before, one member after another.
    if (!r.ok && isMissingCall(r)) return acceptSetOneByOne(reviewId, briefId, order, override);
    if (!r.ok) setWork(reviewId, sug.id, failedWork('set', r));
    // Read the whole review again: the set's members, and any other suggestion the change opened or closed.
    if (r.ok) void reloadReview(reviewId);
    return r;
  });
}

/** "Apply it" on each of these cards outside the table, one after another (each looked at again first). */
async function applyOneByOne(reviewId: string, ids: readonly string[], before: ActionResult): Promise<ActionResult> {
  for (let i = 0; i < ids.length; i++) {
    const now = getReviewState(reviewId).review?.suggestions?.find((x) => x.id === ids[i]);
    if (!now || now.state !== 'open' || now.nothingToChange) {
      setWork(reviewId, ids[i], null);
      continue;
    }
    const r = await act(reviewId, now, 'apply', null);
    if (r.ok || r.code === 'nothing_to_change') continue; // nothing to change: it stays open with its sentence
    for (const rest of ids.slice(i + 1)) setWork(reviewId, rest, null);
    return r;
  }
  return before;
}

/** The engine's router answer for a call it does not have (an engine older than this page). */
export function isMissingCall(r: ActionResult): boolean {
  return !r.ok && r.code === 'not_found' && r.message.trim() === 'No such call.';
}

/**
 * The set accepted the way an older engine allows: each member through the
 * one-suggestion call, in the given order. Before each one it looks again: a
 * member an earlier change has made inapplicable is left open. Stops at the
 * first that fails.
 */
async function acceptSetOneByOne(reviewId: string, briefId: string, order: readonly ReviewSuggestion[], override: boolean): Promise<ActionResult> {
  for (const s of order) setWork(reviewId, s.id, { phase: 'waiting', action: 'accept', message: null });
  let result: ActionResult = { ok: true };
  for (let i = 0; i < order.length; i++) {
    const now = getReviewState(reviewId).review?.suggestions?.find((x) => x.id === order[i].id);
    const nowBrief = getBriefState(briefId).brief;
    const nowRows = new Map((nowBrief?.rows ?? []).map((r) => [r.id, r] as const));
    if (!now || now.state !== 'open' || suggestionMode(override ? { ...now, check: undefined } : now, nowRows) !== 'accept') {
      setWork(reviewId, order[i].id, null);
      continue;
    }
    result = await act(reviewId, now, 'accept', null, override);
    if (!result.ok) {
      for (const rest of order.slice(i + 1)) setWork(reviewId, rest.id, null);
      break;
    }
  }
  return result;
}
