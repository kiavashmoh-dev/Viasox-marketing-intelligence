/**
 * The hand-off from Script Writing to Review: the brief she sent to review,
 * held at module level until the Review module takes it. Memory only (a
 * reload forgets it; the brief itself stays in the engine's list).
 *
 *   Script Writing: handBriefToReview(briefId), then onOpen('review').
 *   Review:         takeBriefForReview() once on mount → the brief id or
 *                   null; or useBriefForReview() to watch it.
 */

import { useSyncExternalStore } from 'react';

let pending: string | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of listeners) {
    try {
      l();
    } catch (err) {
      console.error('[reviewHandoff] listener failed', err);
    }
  }
}

/** Script Writing: this brief should open in Review. */
export function handBriefToReview(briefId: string): void {
  pending = briefId;
  notify();
}

/** Review: the brief waiting to be reviewed, without taking it. */
export function peekBriefForReview(): string | null {
  return pending;
}

/** Review: takes the brief waiting to be reviewed (it is then gone). */
export function takeBriefForReview(): string | null {
  const id = pending;
  if (id !== null) {
    pending = null;
    notify();
  }
  return id;
}

export function subscribeReviewHandoff(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The brief waiting to be reviewed (null when none). */
export function useBriefForReview(): string | null {
  return useSyncExternalStore(subscribeReviewHandoff, peekBriefForReview, peekBriefForReview);
}
