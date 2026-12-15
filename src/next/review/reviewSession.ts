/**
 * Review: everything the module shows, held at module level so leaving the
 * module (which unmounts it) and coming back loses nothing. Spec:
 * docs/superpowers/specs/2026-12-14-writing-and-review-modules.md, section 6.
 * Screens read it with useReviewSession() (useSyncExternalStore); every
 * snapshot is a new object.
 *
 *   start    choose a brief from the engine's list, or upload a Word
 *            document; choose the depth; "Review this brief".
 *   working  the review's progress lines as they come. The engine keeps
 *            working when she leaves; the review is read again every few
 *            seconds while this screen is on.
 *   review   the editor page in review mode (BriefEditor, reviewStore).
 *
 * The engine's state is the truth. No action throws into a screen: every
 * failure lands in the snapshot as a sentence she can read.
 */

import { useSyncExternalStore } from 'react';
import { getClient, noteEngineError } from '../engine/engineConnection';
import { EngineError, isAbortError } from '../engine/engineErrors';
import type { Brief, BriefSummary, Review, ReviewStatus } from '../engine/engineTypes';
import { adFormatLabel } from '../core/adFormats';
import { byNewest, docxProblem, mergeLines, plural, statusIsLive } from './reviewFormat';
import type { ReviewDepth } from './reviewFormat';

// ─── Shape ──────────────────────────────────────────────────────────────────

export type ReviewScreen = 'start' | 'working' | 'review';

export interface UploadState {
  busy: boolean;
  fileName: string | null;
  error: string | null;
  /** What the engine read from the last document, in words. */
  added: { briefId: string; name: string; summary: string } | null;
}

/** The review in hand (on the working or review screen). */
export interface CurrentReview {
  reviewId: string;
  briefId: string;
  briefName: string;
  depth: ReviewDepth;
  /** When it was started from this page (ms), or null when it was opened. */
  startedAt: number | null;
}

export interface RunState {
  status: ReviewStatus | null;
  /** Progress lines, oldest first. */
  lines: string[];
  /** The engine's reason, when the review stopped. */
  error: string | null;
  /** The last read failed; reading again. */
  lost: string | null;
  /** The review is gone from the engine: stop reading. */
  gone: boolean;
  stop: { busy: boolean; error: string | null };
}

export interface ReviewSnapshot {
  screen: ReviewScreen;
  briefs: { state: 'idle' | 'loading' | 'ready' | 'error'; list: BriefSummary[]; error: string | null };
  selectedId: string | null;
  /** The selected brief came from Script Writing. */
  handedOver: boolean;
  query: string;
  depth: ReviewDepth;
  upload: UploadState;
  starting: boolean;
  startError: string | null;
  /** A review being opened from the list (its id), and why it did not open. */
  opening: string | null;
  openError: { reviewId: string; message: string } | null;
  current: CurrentReview | null;
  run: RunState;
}

const BLANK_RUN: RunState = { status: null, lines: [], error: null, lost: null, gone: false, stop: { busy: false, error: null } };

const INITIAL: ReviewSnapshot = {
  screen: 'start',
  briefs: { state: 'idle', list: [], error: null },
  selectedId: null,
  handedOver: false,
  query: '',
  depth: 'default',
  upload: { busy: false, fileName: null, error: null, added: null },
  starting: false,
  startError: null,
  opening: null,
  openError: null,
  current: null,
  run: BLANK_RUN,
};

let snapshot: ReviewSnapshot = INITIAL;
const listeners = new Set<() => void>();
let notifyQueued = false;

function notify(): void {
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(() => {
    notifyQueued = false;
    for (const l of listeners) {
      try {
        l();
      } catch (err) {
        console.error('[reviewSession] listener failed', err);
      }
    }
  });
}

function set(patch: Partial<ReviewSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  notify();
}

function setRun(patch: Partial<RunState>): void {
  set({ run: { ...snapshot.run, ...patch } });
}

export function getReviewSnapshot(): ReviewSnapshot {
  return snapshot;
}

export function subscribeReviewSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useReviewSession(): ReviewSnapshot {
  return useSyncExternalStore(subscribeReviewSession, getReviewSnapshot, getReviewSnapshot);
}

function errorText(err: unknown): string {
  if (err instanceof EngineError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong. Try again.';
}

function nameOf(briefId: string): string {
  const listed = snapshot.briefs.list.find((b) => b.id === briefId)?.name;
  if (listed) return listed;
  const added = snapshot.upload.added;
  return added && added.briefId === briefId ? added.name : 'the brief';
}

// ─── Start: the list ────────────────────────────────────────────────────────

let listController: AbortController | null = null;

/** Reads the engine's briefs (newest change first). */
export async function loadBriefs(): Promise<void> {
  listController?.abort();
  const controller = new AbortController();
  listController = controller;
  set({ briefs: { ...snapshot.briefs, state: 'loading', error: null } });
  try {
    const list = await getClient().listBriefs(controller.signal);
    if (controller.signal.aborted) return;
    set({ briefs: { state: 'ready', list: [...list].sort(byNewest), error: null } });
  } catch (err) {
    if (controller.signal.aborted || isAbortError(err)) return;
    noteEngineError(err);
    set({ briefs: { ...snapshot.briefs, state: 'error', error: errorText(err) } });
  } finally {
    if (listController === controller) listController = null;
  }
  void refreshCurrent();
}

/** On Start: how the review in hand stands now (for the "is running" line). */
export async function refreshCurrent(): Promise<void> {
  const cur = snapshot.current;
  if (!cur || !statusIsLive(snapshot.run.status) || attached) return;
  try {
    const review = await getClient().getReview(cur.reviewId);
    if (snapshot.current?.reviewId !== cur.reviewId) return;
    takeReview(review);
  } catch {
    /* the line stays as it was; opening the review reads it again */
  }
}

export function selectBrief(briefId: string): void {
  set({ selectedId: briefId, handedOver: false, startError: null });
}

export function setQuery(query: string): void {
  set({ query });
}

export function setDepth(depth: ReviewDepth): void {
  set({ depth });
}

/** A brief handed over from Script Writing: chosen on Start, ready to review. */
export function preselectBrief(briefId: string): void {
  set({ screen: 'start', selectedId: briefId, handedOver: true, query: '', startError: null });
  void loadBriefs();
}

export function showStart(): void {
  set({ screen: 'start', openError: null });
  void loadBriefs();
}

// ─── Start: upload ──────────────────────────────────────────────────────────

let uploadController: AbortController | null = null;

const LAYOUT_HELP =
  'Use a brief in the usual layout: the Word document with the brief’s tabs and the script table of four columns (line, visual, script line, on-screen text).';

/** The engine reads a Word document into a brief, which is then chosen. */
export async function uploadDocx(file: File): Promise<void> {
  if (snapshot.upload.busy) return;
  const problem = docxProblem(file);
  if (problem) {
    set({ upload: { ...snapshot.upload, error: problem, fileName: file.name } });
    return;
  }
  uploadController?.abort();
  const controller = new AbortController();
  uploadController = controller;
  set({ upload: { busy: true, fileName: file.name, error: null, added: null } });
  try {
    const brief: Brief = await getClient().importDocx(file, { signal: controller.signal });
    if (controller.signal.aborted) return;
    const rows = brief.rows.length;
    const summary = [adFormatLabel(brief.formatId), brief.product, plural(rows, 'row', 'rows')].filter(Boolean).join(' · ');
    set({
      upload: { busy: false, fileName: file.name, error: null, added: { briefId: brief.id, name: brief.name, summary } },
      selectedId: brief.id,
      handedOver: false,
      query: '',
      startError: null,
    });
    void loadBriefs();
  } catch (err) {
    if (controller.signal.aborted || isAbortError(err)) return;
    noteEngineError(err);
    let message = errorText(err);
    // 415 and 422: the engine opened the file and found no brief it knows.
    if (err instanceof EngineError && (err.status === 415 || err.status === 422)) {
      message = `This is not a brief the engine can read. ${err.message ? `${err.message} ` : ''}${LAYOUT_HELP}`;
    }
    set({ upload: { busy: false, fileName: file.name, error: message, added: null } });
  } finally {
    if (uploadController === controller) uploadController = null;
  }
}

export function cancelUpload(): void {
  uploadController?.abort();
  uploadController = null;
  set({ upload: { ...snapshot.upload, busy: false } });
}

export function clearUploadMessage(): void {
  set({ upload: { ...snapshot.upload, error: null, added: null } });
}

// ─── Starting and opening a review ──────────────────────────────────────────

/** Starts the review of the chosen brief and opens its working screen. */
export async function startReview(): Promise<void> {
  const briefId = snapshot.selectedId;
  if (!briefId || snapshot.starting) return;
  const depth = snapshot.depth;
  set({ starting: true, startError: null });
  try {
    const reviewId = await getClient().startReview(briefId, depth);
    set({
      starting: false,
      handedOver: false,
      current: { reviewId, briefId, briefName: nameOf(briefId), depth, startedAt: Date.now() },
      run: { ...BLANK_RUN, status: 'running' },
      screen: 'working',
    });
    // The list now shows this brief's newest review.
    void loadBriefs();
  } catch (err) {
    noteEngineError(err);
    set({ starting: false, startError: `The review did not start. ${errorText(err)}` });
  }
}

function takeReview(review: Review): void {
  const prev = snapshot.run;
  setRun({
    status: review.status,
    lines: mergeLines(prev.lines, review.progress ?? []),
    error: review.error,
    lost: null,
  });
}

/** Opens a brief's latest review: the editor when it is done, else its progress. */
export async function openReview(reviewId: string, briefId: string): Promise<void> {
  if (snapshot.opening) return;
  set({ opening: reviewId, openError: null });
  try {
    const review = await getClient().getReview(reviewId);
    set({
      opening: null,
      current: {
        reviewId,
        briefId: review.briefId || briefId,
        briefName: nameOf(review.briefId || briefId),
        depth: review.depth === 'deep' ? 'deep' : 'default',
        startedAt: null,
      },
      run: { ...BLANK_RUN, status: review.status, lines: [...(review.progress ?? [])], error: review.error },
      screen: review.status === 'done' ? 'review' : 'working',
    });
  } catch (err) {
    noteEngineError(err);
    set({ opening: null, openError: { reviewId, message: `The review did not open. ${errorText(err)}` } });
  }
}

/** From a review that stopped: the same brief and depth, again. */
export function reviewAgain(): void {
  const cur = snapshot.current;
  if (!cur) return;
  set({ selectedId: cur.briefId, depth: cur.depth });
  void startReview();
}

/** The working screen's way back into the editor once the review is done. */
export function showReview(): void {
  if (snapshot.current && snapshot.run.status === 'done') set({ screen: 'review' });
}

// ─── Working: reading the review while it runs ──────────────────────────────

const READ_EVERY_MS = 2_500;
const READ_AFTER_MISS_MS = 5_000;

let attached = false;
let reading: AbortController | null = null;

/** The working screen is on: read the review now and every few seconds until it stops. */
export function attachWorking(): void {
  attached = true;
  if (!reading) void readLoop();
}

/** The working screen is off: stop reading (the engine keeps working). */
export function detachWorking(): void {
  attached = false;
  reading?.abort();
  reading = null;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}

async function readLoop(): Promise<void> {
  const controller = new AbortController();
  reading = controller;
  const { signal } = controller;
  try {
    for (;;) {
      const cur = snapshot.current;
      if (!cur || signal.aborted) return;
      let wait = READ_EVERY_MS;
      try {
        const review = await getClient().getReview(cur.reviewId, signal);
        if (signal.aborted || snapshot.current?.reviewId !== cur.reviewId) return;
        takeReview(review);
        if (!statusIsLive(review.status)) {
          // Done: straight into the editor, unless she has moved on.
          if (review.status === 'done' && snapshot.screen === 'working') set({ screen: 'review' });
          return;
        }
      } catch (err) {
        if (signal.aborted || isAbortError(err)) return;
        noteEngineError(err);
        if (err instanceof EngineError && err.code === 'not_found') {
          setRun({ gone: true, lost: null, error: 'This review is no longer on your Mac.' });
          return;
        }
        setRun({ lost: `Lost touch with the engine. Trying again. ${errorText(err)}` });
        wait = READ_AFTER_MISS_MS;
      }
      await sleep(wait, signal);
    }
  } finally {
    if (reading === controller) reading = null;
  }
}

/** Stops the review. Nothing in the brief has changed. */
export async function stopReview(): Promise<boolean> {
  const cur = snapshot.current;
  if (!cur || snapshot.run.stop.busy) return false;
  setRun({ stop: { busy: true, error: null } });
  try {
    const review = await getClient().cancelReview(cur.reviewId);
    if (snapshot.current?.reviewId === cur.reviewId) takeReview(review);
    setRun({ stop: { busy: false, error: null } });
    return true;
  } catch (err) {
    noteEngineError(err);
    setRun({ stop: { busy: false, error: `The review was not stopped. ${errorText(err)}` } });
    return false;
  }
}

// DEV only: a hot swap of this file would hand the screens a fresh, empty
// store while the old one still reads a review. Reload instead.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    window.location.reload();
  });
}
