/**
 * Daily Ad Research Agent: the live session, held at module level.
 * Spec: docs/superpowers/specs/2026-12-10-daily-ad-research-agent.md
 * ("Version 2", Engine and session).
 *
 * The app renders only the active module, so leaving the screen unmounts
 * it. The session lives here instead, so a run keeps going when the
 * strategist opens another module and the screen re-attaches when they come
 * back. Screens read it with useSyncExternalStore(subscribe, getSnapshot);
 * every snapshot is a new object, never edited in place.
 *
 * The review: references found in a run arrive as unsorted candidates,
 * saved inside the run record. setBucket sorts them; confirmReview writes
 * the kept ones to the Reference Library; discardReview drops the review.
 *
 * Nothing in here throws into the screen: every failure lands in the
 * snapshot's error field (and, during a turn, as an error line in the
 * transcript).
 */

import type { AdFormatId } from '../core/adFormats';
import {
  confirmRun,
  discardRun,
  flushRunSaves,
  newRun,
  readLibraryKeys,
  saveRun,
  sendMessage,
  startNextRun,
  startSession,
} from './researchEngine';
import type { ResearchSession, RunHolder } from './researchEngine';
import { describeActivity, THINKING } from './researchActivity';
import { NO_PROGRESS } from './researchProgress';
import { RECORD_TOOL_NAME } from './researchPrompt';
import { newestOpenRun } from './researchStore';
import { buildSampleCandidates } from './sampleData';
import type {
  Candidate,
  CreditReadout,
  EngineEvent,
  ResearchProgress,
  ResearchRun,
  ReviewBucket,
  RunStatus,
  TranscriptEntry,
} from './researchTypes';

export { describeActivity, THINKING } from './researchActivity';

export type ResearchSessionStatus = 'idle' | 'starting' | 'ready' | 'running' | 'error';

/** Where the review on screen came from: this conversation, a run restored
 *  from storage (its conversation cannot go on), or the built-in samples. */
export type ReviewOrigin = 'live' | 'resumed' | 'sample';

export interface ResearchSnapshot {
  status: ResearchSessionStatus;
  /** The run on screen (live, resumed or sample). */
  run: ResearchRun | null;
  transcript: TranscriptEntry[];
  /** The reply text streaming in right now, not yet a transcript line. */
  streamingText: string;
  model: string | null;
  credits: CreditReadout | null;
  /** The run's references not yet confirmed, in the order they arrived. */
  candidates: Candidate[];
  review: 'none' | 'open' | 'confirmed';
  origin: ReviewOrigin;
  lastConfirm: { kept: number; discarded: number; sample: boolean } | null;
  /** The current status line; null when idle. */
  activity: string | null;
  /** The status lines of the current turn, in order (at most 500). */
  activityLog: string[];
  /** When the current turn was sent; null before the first one. */
  turnStartedAt: number | null;
  /** What the current turn has done so far. */
  progress: ResearchProgress;
  error: string | null;
}

/** Streaming text reaches the screen at most this often. */
const STREAM_FLUSH_MS = 50;
const ACTIVITY_LOG_MAX = 500;
const CANCELLED = 'Request was cancelled.';

const INITIAL: ResearchSnapshot = {
  status: 'idle',
  run: null,
  transcript: [],
  streamingText: '',
  model: null,
  credits: null,
  candidates: [],
  review: 'none',
  origin: 'live',
  lastConfirm: null,
  activity: null,
  activityLog: [],
  turnStartedAt: null,
  progress: NO_PROGRESS,
  error: null,
};

let snapshot: ResearchSnapshot = INITIAL;
const listeners = new Set<() => void>();

/** The live conversation. */
let session: ResearchSession | null = null;
/** A run on screen with no conversation behind it (resumed or sample). It
 *  wins over the live session while it is set. */
let detached: (RunHolder & { origin: 'resumed' | 'sample' }) | null = null;
let starting: Promise<ResearchSession | null> | null = null;
let startAbort: AbortController | null = null;
let turnAbort: AbortController | null = null;
let confirming: Promise<{ kept: number; discarded: number } | { error: string }> | null = null;
/** Bumped by newConversation, so a late result from the old one is ignored. */
let generation = 0;

let streamBuffer = '';
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let thinkingTimer: ReturnType<typeof setTimeout> | null = null;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function notify(): void {
  for (const l of listeners) {
    try {
      l();
    } catch (err) {
      console.error('[researchSession] listener failed', err);
    }
  }
}

function set(patch: Partial<ResearchSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  notify();
}

function appendEntry(entry: TranscriptEntry): void {
  set({ transcript: [...snapshot.transcript, entry] });
}

function activeHolder(): RunHolder | null {
  return detached ?? session;
}

function reviewOf(run: ResearchRun | null): ResearchSnapshot['review'] {
  if (!run) return 'none';
  if (run.review === 'confirmed') return 'confirmed';
  return run.candidates.length > 0 ? 'open' : 'none';
}

/** The run-related snapshot fields, from whichever run is on screen. */
function runView(): Pick<ResearchSnapshot, 'run' | 'candidates' | 'review' | 'origin'> {
  const holder = activeHolder();
  const run = holder?.run ?? null;
  return {
    run,
    candidates: run && run.review === 'open' ? run.candidates : [],
    review: reviewOf(run),
    origin: detached ? detached.origin : 'live',
  };
}

function syncRun(extra: Partial<ResearchSnapshot> = {}): void {
  set({ ...runView(), ...extra });
}

// ─── Activity lines ─────────────────────────────────────────────────────────

function clearThinkingTimer(): void {
  if (thinkingTimer !== null) {
    clearTimeout(thinkingTimer);
    thinkingTimer = null;
  }
}

function setActivity(line: string | null): void {
  clearThinkingTimer();
  if (line === null) {
    if (snapshot.activity !== null) set({ activity: null });
    return;
  }
  const last = snapshot.activityLog[snapshot.activityLog.length - 1];
  const log = last === line ? snapshot.activityLog : [...snapshot.activityLog, line].slice(-ACTIVITY_LOG_MAX);
  if (snapshot.activity === line && log === snapshot.activityLog) return;
  set({ activity: line, activityLog: log });
}

/** After a tool ends the model is writing again, unless the next tool of
 *  the same round starts right away (then no "Thinking" line in between). */
function thinkSoon(gen: number): void {
  clearThinkingTimer();
  thinkingTimer = setTimeout(() => {
    thinkingTimer = null;
    if (gen === generation && snapshot.status === 'running') setActivity(THINKING);
  }, 0);
}

// ─── Streaming text, batched ────────────────────────────────────────────────

function flushStream(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!streamBuffer) return;
  const add = streamBuffer;
  streamBuffer = '';
  set({ streamingText: snapshot.streamingText + add });
}

function dropStream(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  streamBuffer = '';
  if (snapshot.streamingText) set({ streamingText: '' });
}

function queueDelta(delta: string): void {
  streamBuffer += delta;
  if (flushTimer === null) flushTimer = setTimeout(flushStream, STREAM_FLUSH_MS);
}

// ─── Public store API ───────────────────────────────────────────────────────

export function getSnapshot(): ResearchSnapshot {
  return snapshot;
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Starts the session if there is none yet. Safe to call on every mount. */
export function ensureSession(accessCode: string): Promise<void> {
  return startIfNeeded(accessCode).then(() => undefined);
}

function startIfNeeded(accessCode: string): Promise<ResearchSession | null> {
  if (session) return Promise.resolve(session);
  if (starting) return starting;
  const gen = generation;
  const controller = new AbortController();
  startAbort = controller;
  set({ status: 'starting', error: null });
  const p = (async (): Promise<ResearchSession | null> => {
    try {
      const s = await startSession(accessCode, controller.signal);
      if (gen !== generation) return null;
      session = s;
      syncRun({ status: 'ready', credits: s.credits ?? snapshot.credits, error: null });
      return s;
    } catch (err) {
      if (gen !== generation) return null;
      const text = `The research agent could not start. ${message(err)}`;
      set({ status: 'error', error: text, transcript: [...snapshot.transcript, { kind: 'error', text, at: Date.now() }] });
      return null;
    } finally {
      if (gen === generation) {
        starting = null;
        startAbort = null;
      }
    }
  })();
  starting = p;
  return p;
}

async function persist(s: ResearchSession, transcript: TranscriptEntry[], status: RunStatus, gen: number): Promise<void> {
  try {
    await saveRun(s, { transcript, status });
    if (gen === generation) syncRun();
  } catch (err) {
    if (gen === generation) {
      appendEntry({ kind: 'notice', text: `The conversation could not be saved in this browser: ${message(err)}`, at: Date.now() });
    }
  }
}

/**
 * Sends one message. Starts the session first if needed. Ignored while a
 * turn is running or when the text is empty. While a review is open in the
 * live conversation, the message joins the same run and review. A review
 * restored from before (or the samples) has no conversation behind it: a
 * new message is refused until that review is confirmed or discarded.
 */
export async function send(text: string, opts: { apiKey: string; accessCode: string }): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed || snapshot.status === 'running') return;

  if (detached) {
    if (detached.run.review === 'open' && detached.run.candidates.length > 0) {
      set({
        error:
          detached.origin === 'sample'
            ? 'These are sample references. Confirm or discard them first, then send your request.'
            : 'This review is from an earlier conversation, which cannot be continued. Confirm or discard it first, then send your request.',
      });
      return;
    }
    // A closed resumed or sample review: the request starts fresh research.
    detached = null;
    set({ ...runView(), transcript: [], lastConfirm: null, activityLog: [], activity: null, error: null });
  }

  const s = await startIfNeeded(opts.accessCode);
  if (!s) return;
  const gen = generation;
  // Another send may have started while this one waited for the session,
  // or samples may have been loaded.
  if (getSnapshot().status === 'running' || detached) return;

  if (s.run.review === 'confirmed') {
    // The last review was confirmed: same conversation, new run and review.
    startNextRun(s);
    set({ transcript: [], lastConfirm: null });
  }

  const controller = new AbortController();
  turnAbort = controller;
  set({
    ...runView(),
    status: 'running',
    error: null,
    streamingText: '',
    lastConfirm: null,
    activity: THINKING,
    activityLog: [THINKING],
    turnStartedAt: Date.now(),
    transcript: [...snapshot.transcript, { kind: 'user', text: trimmed, at: Date.now() }],
  });
  // The engine saves the run at the start of the turn: give it the user line.
  s.run = { ...s.run, transcript: snapshot.transcript };

  // Tools run one after another, so the running line is always the last one opened.
  let openToolIndex = -1;

  const onEvent = (event: EngineEvent): void => {
    if (gen !== generation) return;
    switch (event.type) {
      case 'text-delta':
        queueDelta(event.delta);
        break;
      case 'assistant-text':
        dropStream();
        if (event.text.trim()) appendEntry({ kind: 'assistant', text: event.text, at: Date.now() });
        break;
      case 'tool-start':
        dropStream();
        if (event.activity) setActivity(event.activity);
        openToolIndex = snapshot.transcript.length;
        appendEntry({ kind: 'tool', name: event.name, summary: event.summary, ok: true, ms: null, at: Date.now() });
        break;
      case 'tool-end': {
        const entry: TranscriptEntry = { kind: 'tool', name: event.name, summary: event.summary, ok: event.ok, ms: event.ms, at: Date.now() };
        const open = snapshot.transcript[openToolIndex];
        if (open && open.kind === 'tool' && open.name === event.name && open.ms === null) {
          const transcript = snapshot.transcript.slice();
          transcript[openToolIndex] = { ...entry, at: open.at };
          set({ transcript });
        } else {
          appendEntry(entry);
        }
        openToolIndex = -1;
        thinkSoon(gen);
        break;
      }
      case 'writing':
        // Not a step of its own: the log gets the reference's name once it is written.
        clearThinkingTimer();
        set({ activity: `Writing up reference ${snapshot.candidates.length + 1}` });
        break;
      case 'candidate': {
        // The engine has already put it in the run.
        const { brand, label } = event.candidate.breakdown;
        syncRun();
        setActivity(describeActivity(RECORD_TOOL_NAME, { brand, label }));
        break;
      }
      case 'progress':
        set({ progress: event.progress });
        break;
      case 'model':
        set({ model: event.model });
        break;
      case 'credits':
        set({
          credits: { ...(snapshot.credits ?? { used: null, limit: null, periodEnd: null }), remaining: event.remaining },
        });
        break;
      case 'notice':
        appendEntry({ kind: 'notice', text: event.text, at: Date.now() });
        break;
    }
  };

  let status: RunStatus = 'done';
  try {
    await sendMessage(s, trimmed, {
      apiKey: opts.apiKey,
      accessCode: opts.accessCode,
      signal: controller.signal,
      onEvent,
      // The failed attempt's text will stream again.
      onRetry: () => {
        if (gen !== generation) return;
        dropStream();
        setActivity(THINKING);
      },
    });
    if (gen === generation) {
      flushStream();
      // Text that never closed as a block (should not happen) still belongs in the transcript.
      if (snapshot.streamingText.trim()) {
        appendEntry({ kind: 'assistant', text: snapshot.streamingText, at: Date.now() });
      }
      set({ streamingText: '', credits: s.credits ?? snapshot.credits, model: s.model ?? snapshot.model });
    }
  } catch (err) {
    const cancelled = controller.signal.aborted || message(err) === CANCELLED;
    status = cancelled ? 'cancelled' : 'error';
    if (gen === generation) {
      // Half a reply is not part of the conversation any more: do not show it as if it were.
      dropStream();
      if (cancelled) {
        appendEntry({ kind: 'notice', text: 'Stopped. The references found so far are kept. You can send the next message.', at: Date.now() });
      } else {
        const text = message(err);
        set({ error: text });
        appendEntry({ kind: 'error', text, at: Date.now() });
      }
    }
  } finally {
    if (turnAbort === controller) turnAbort = null;
  }

  if (gen !== generation) return;
  clearThinkingTimer();
  syncRun({ status: 'ready', activity: null });
  await persist(s, snapshot.transcript, status, gen);
}

/** Stops the running turn. The session stays usable; the references found
 *  so far stay in the review. */
export function cancel(): void {
  turnAbort?.abort();
}

/** Moves a reference to a bucket (or back to unsorted). Saved in the run
 *  at once; works while a turn is still running. */
export function setBucket(key: string, bucket: ReviewBucket): void {
  // Confirm reads the buckets before it writes; a move now would be lost.
  if (confirming) return;
  const holder = activeHolder();
  if (!holder || holder.run.review !== 'open') return;
  const list = holder.run.candidates;
  const index = list.findIndex((c) => c.key === key);
  if (index < 0 || list[index].bucket === bucket) return;
  const candidates = list.slice();
  candidates[index] = { ...list[index], bucket };
  const gen = generation;
  saveRun(holder, { candidates }).catch((err: unknown) => {
    if (gen === generation) set({ error: `Your sorting could not be saved in this browser: ${message(err)}` });
  });
  syncRun();
}

/** Gives a reference in the review an ad format (null clears it). Saved
 *  in the run at once; Confirm carries it into the library entry. */
export function setCandidateFormat(key: string, adFormat: AdFormatId | null): void {
  if (confirming) return;
  const holder = activeHolder();
  if (!holder || holder.run.review !== 'open') return;
  const list = holder.run.candidates;
  const index = list.findIndex((c) => c.key === key);
  if (index < 0 || list[index].adFormat === adFormat) return;
  const candidates = list.slice();
  candidates[index] = { ...list[index], adFormat };
  const gen = generation;
  saveRun(holder, { candidates }).catch((err: unknown) => {
    if (gen === generation) set({ error: `The format could not be saved in this browser: ${message(err)}` });
  });
  syncRun();
}

/**
 * Confirms the review: the references in Keeping go to the Reference
 * Library, the rest leave no trace, and the run is closed. Refused while a
 * turn runs or while any reference is unsorted. A sample review stores
 * nothing. Calling it again on a confirmed review changes nothing.
 */
export function confirmReview(): Promise<{ kept: number; discarded: number } | { error: string }> {
  if (confirming) return confirming;
  const holder = activeHolder();
  if (snapshot.status === 'running') {
    return Promise.resolve(refuse('The research is still running. Wait for it to finish or cancel it, then confirm.'));
  }
  if (!holder || (holder.run.review === 'open' && holder.run.candidates.length === 0)) {
    return Promise.resolve(refuse('There are no references to confirm.'));
  }
  if (holder.run.review === 'confirmed') {
    return Promise.resolve({ kept: holder.run.keptCount, discarded: holder.run.discardedCount });
  }
  const left = holder.run.candidates.filter((c) => c.bucket === 'unsorted').length;
  if (left > 0) {
    return Promise.resolve(
      refuse(
        `${left} ${left === 1 ? 'reference is' : 'references are'} not sorted yet. Put each one in Keeping or Not using, then confirm.`,
      ),
    );
  }

  const gen = generation;
  const p = (async (): Promise<{ kept: number; discarded: number } | { error: string }> => {
    try {
      const result = await confirmRun(holder);
      const live = session;
      // The same conversation may go on: re-found ads must show as already in the library.
      if (live && !result.sample) live.libraryKeys = await readLibraryKeys();
      if (gen === generation) {
        syncRun({ lastConfirm: { kept: result.kept, discarded: result.discarded, sample: result.sample }, error: null });
      }
      return { kept: result.kept, discarded: result.discarded };
    } catch (err) {
      const text = message(err);
      if (gen === generation) syncRun({ error: text });
      return { error: text };
    } finally {
      confirming = null;
    }
  })();
  confirming = p;
  return p;
}

function refuse(text: string): { error: string } {
  set({ error: text });
  return { error: text };
}

/**
 * Drops the open review: the run is closed with nothing kept and nothing
 * goes to the library. A running turn is stopped. The session goes back to
 * idle, so a new research can start. The screen is cleared at once; the
 * promise resolves when the closed run has been saved (or the save failed,
 * which is only logged: the review is gone from the screen either way).
 */
export function discardReview(): Promise<void> {
  const holder = activeHolder();
  let saved: Promise<void> = Promise.resolve();
  if (holder && holder.run.review === 'open') {
    saved = discardRun(holder).then(
      () => undefined,
      (err: unknown) => {
        console.warn('[researchSession] the discarded review could not be saved', err);
      },
    );
  }
  newConversation();
  return saved;
}

/**
 * On opening the module with no review on screen: loads the newest run
 * whose review is still open, so she can finish sorting. Its conversation
 * cannot be continued. Returns true when a review was restored.
 */
export async function resumeOpenRun(): Promise<boolean> {
  const busy = (): boolean =>
    detached !== null ||
    snapshot.status === 'running' ||
    (session !== null && (session.run.candidates.length > 0 || session.run.review === 'confirmed' || snapshot.transcript.length > 0));
  if (busy()) return false;
  const gen = generation;
  let run: ResearchRun | null;
  try {
    run = await newestOpenRun();
  } catch (err) {
    set({ error: `The earlier research could not be read from this browser: ${message(err)}` });
    return false;
  }
  if (!run || gen !== generation || busy()) return false;
  const keys = await readLibraryKeys();
  if (gen !== generation || busy()) return false;
  const candidates = run.candidates.map((c) => ({ ...c, inLibrary: keys.has(c.key) }));
  detached = { run: { ...run, candidates }, origin: 'resumed' };
  syncRun({
    transcript: Array.isArray(run.transcript) ? run.transcript : [],
    model: run.model ?? snapshot.model,
    lastConfirm: null,
    activity: null,
    activityLog: [],
    error: null,
  });
  return true;
}

/**
 * Shows the three sample references as a review, through the same flow.
 * Confirm on it stores nothing. Refused while a turn runs or while another
 * review is open. Returns true when the samples were loaded.
 */
export function loadSamples(): boolean {
  if (snapshot.status === 'running') {
    refuse('The research is still running. Wait for it to finish or cancel it first.');
    return false;
  }
  if (snapshot.review === 'open' && snapshot.origin !== 'sample') {
    refuse('A review is still open. Confirm or discard it first.');
    return false;
  }
  newConversation();
  const run: ResearchRun = {
    ...newRun({ sample: true }),
    title: 'Sample references',
    candidates: buildSampleCandidates(Date.now()),
  };
  detached = { run, origin: 'sample' };
  syncRun({ error: null });
  return true;
}

/** Ends this conversation and clears the screen. The old run stays saved
 *  (an open review in it can be resumed later). The next send or
 *  ensureSession starts a fresh one. */
export function newConversation(): void {
  const old = session;
  const oldTranscript = snapshot.transcript;
  const wasRunning = snapshot.status === 'running';
  generation++;
  turnAbort?.abort();
  turnAbort = null;
  startAbort?.abort();
  startAbort = null;
  starting = null;
  session = null;
  detached = null;
  confirming = null;
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = null;
  clearThinkingTimer();
  streamBuffer = '';
  if (old && (oldTranscript.length || old.run.candidates.length)) {
    // Saved from here: the old turn's own ending is ignored after the bump,
    // and -1 keeps this save from touching the new conversation's snapshot.
    void persist(old, oldTranscript, wasRunning ? 'cancelled' : old.run.status === 'running' ? 'done' : old.run.status, -1);
  }
  snapshot = {
    ...INITIAL,
    credits: snapshot.credits,
    model: null,
  };
  notify();
}

/** For tests and the dev harness: resolves when every queued write of the
 *  run on screen has finished. */
export function whenSaved(): Promise<void> {
  const run = activeHolder()?.run;
  return run ? flushRunSaves(run.id) : Promise.resolve();
}

// DEV only. This file holds the live research in module-level state. If Vite
// hot-swaps it (or anything it imports) while the screen is open, the screen
// keeps its own "request sent" state but is handed a fresh, idle store: it
// then shows the working panel forever with nothing running behind it. A full
// page reload is the only safe answer, so force one when this module is
// about to be replaced.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    window.location.reload();
  });
}
