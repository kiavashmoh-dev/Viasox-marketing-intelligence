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
 */

import { useSyncExternalStore } from 'react';
import type { Review, ReviewSuggestion } from '../engine/engineTypes';
import type { EngineErrorCode } from '../engine/engineTypes';
import { noteEngineError } from '../engine/engineConnection';
import { isAbortError, toEngineError } from '../engine/engineErrors';
import { editorClient } from './editorClient';
import { afterKey, runOnBrief } from './briefStore';
import type { ActionResult } from './briefStore';
import { suggestionAnchor } from './editorFormat';

export interface SuggestionWork {
  phase: 'waiting' | 'working' | 'error';
  action: 'accept' | 'note' | 'write' | 'dismiss';
  message: string | null;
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
  try {
    const review = await editorClient().getReview(id);
    set(id, { review, load: 'ready' });
    if (review.status === 'running') follow(id);
  } catch (err) {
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
  action: SuggestionWork['action'],
  instruction: string | null,
): Promise<ActionResult> {
  const review = getReviewState(reviewId).review;
  if (!review) return Promise.resolve({ ok: false, message: 'The review is not loaded.', code: 'not_found' });
  const anchor = suggestionAnchor(sug);
  const key = sug.kind === 'add-row' && anchor ? afterKey(anchor) : (anchor ?? `suggestion:${sug.id}`);
  const writes = action === 'note' || action === 'write';
  setWork(reviewId, sug.id, { phase: 'waiting', action, message: null });
  return runOnBrief(review.briefId, {
    key,
    work: 'suggestion',
    phase: writes ? 'writing' : 'saving',
    flash: action !== 'dismiss',
    onStart: () => setWork(reviewId, sug.id, { phase: 'working', action, message: null }),
    run: async () => {
      const body =
        action === 'dismiss'
          ? ({ action: 'dismiss' } as const)
          : instruction
            ? ({ action: 'accept', instruction } as const)
            : ({ action: 'accept' } as const);
      const out = await editorClient().resolveSuggestion(reviewId, sug.id, body);
      replaceSuggestion(reviewId, out.suggestion);
      return { brief: out.brief, changed: out.changed };
    },
  }).then((r) => {
    setWork(reviewId, sug.id, r.ok ? null : { phase: 'error', action, message: r.message });
    return r;
  });
}

/** Applies the proposed words as they are. */
export function acceptSuggestion(reviewId: string, sug: ReviewSuggestion): Promise<ActionResult> {
  return act(reviewId, sug, 'accept', null);
}

/** The engine rewrites the row from the suggestion and her note. */
export function acceptWithNote(reviewId: string, sug: ReviewSuggestion, note: string): Promise<ActionResult> {
  return act(reviewId, sug, 'note', note.trim());
}

/** A suggestion with no exact words: the engine writes it from the suggestion alone. */
export function writeSuggestion(reviewId: string, sug: ReviewSuggestion): Promise<ActionResult> {
  return act(reviewId, sug, 'write', 'Make the change the suggestion asks for, as it is written.');
}

export function dismissSuggestion(reviewId: string, sug: ReviewSuggestion): Promise<ActionResult> {
  return act(reviewId, sug, 'dismiss', null);
}

export function clearSuggestionError(reviewId: string, sid: string): void {
  if (getReviewState(reviewId).work[sid]?.phase === 'error') setWork(reviewId, sid, null);
}
