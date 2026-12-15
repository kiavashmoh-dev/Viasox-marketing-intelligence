/**
 * Script Writing: everything the module shows, held at module level so that
 * leaving the module (which unmounts it) and coming back loses nothing.
 * Spec: docs/superpowers/specs/2026-12-14-writing-and-review-modules.md,
 * section 6. Screens read it with useWritingSession()
 * (useSyncExternalStore); every snapshot is a new object.
 *
 * The engine's state is the truth: a batch is read again from the engine
 * whenever its screen is shown, then followed through its events while the
 * screen is on. The draft (screenshot, tasks, note) lives only here, in
 * memory, until "Write the briefs" hands it to the engine.
 *
 * No action throws into a screen: every failure lands in the snapshot as a
 * sentence she can read.
 */

import { useSyncExternalStore } from 'react';
import type { AdFormatId } from '../core/adFormats';
import { ENGINE_TIMEOUTS } from '../engine/engineClient';
import { getClient, noteEngineError } from '../engine/engineConnection';
import { EngineError, isAbortError } from '../engine/engineErrors';
import type {
  BatchDetail,
  BatchSummary,
  BatchTaskInput,
  BriefSummary,
  DiskReference,
  EngineQuestion,
  ReferenceSaved,
  ProgressEvent,
  TaskStatus,
} from '../engine/engineTypes';
import { getLibraryEntry, listLibrary } from '../research/researchStore';
import type { LibraryEntry } from '../research/researchTypes';
import { referenceBrand, referenceLabel } from '../research/ui/adResearchFormat';
import { batchIsLive, blankTask, plural, referenceFormat, referenceWait, taskFromIntake, writeBlocker } from './writingFormat';
import type { ChosenReference, DraftTask, ReferenceSave } from './writingFormat';

// ─── Shape ──────────────────────────────────────────────────────────────────

export type WritingScreen = 'start' | 'tasks' | 'batch' | 'brief';

export type LoadState = 'idle' | 'loading' | 'ready' | 'error';

export interface Shot {
  file: File;
  /** An object address for the small picture. */
  url: string;
}

export interface DiskList {
  state: LoadState;
  list: DiskReference[];
  error: string | null;
}

export interface WritingSnapshot {
  screen: WritingScreen;

  // Start
  shot: Shot | null;
  /** The engine is reading the screenshot. */
  reading: boolean;
  readError: string | null;
  /** The engine's id for the reading (sent with the batch so it keeps the screenshot). */
  intakeId: string | null;
  /** What the engine could not read, in its words. */
  intakeProblem: string | null;
  /** "Earlier batches" and "Briefs". */
  lists: { state: LoadState; batches: BatchSummary[]; briefs: BriefSummary[]; error: string | null };

  // Tasks
  tasks: DraftTask[];
  note: string;
  /** "Write the briefs" is running: what it is doing now. */
  sending: string | null;
  /** She pressed "Write the briefs" while a video was still being saved: it goes on by itself. */
  pendingWrite: boolean;
  /** Each chosen reference's save with the engine, by its saveKey (started when it is chosen). */
  saves: Record<string, ReferenceSave>;
  sendError: string | null;
  /** Her saved references, read when the tasks screen opens. */
  library: { state: LoadState; entries: LibraryEntry[]; error: string | null };
  /** The engine's references, per format, read when a picker opens. */
  disk: Partial<Record<AdFormatId, DiskList>>;

  // Batch
  batchId: string | null;
  batch: BatchDetail | null;
  batchState: LoadState;
  batchError: string | null;
  following: 'off' | 'open' | 'reconnecting';
  /** Progress lines per task name, from the events (newest last). */
  taskLines: Record<string, string[]>;
  /** Lines that concern no task. */
  generalLines: string[];
  answers: Record<string, { busy: boolean; error: string | null }>;
  stop: { busy: boolean; error: string | null };
  /** "Try again" on a failed or stopped batch. */
  retry: { busy: boolean; error: string | null };
  download: { busy: boolean; done: number; total: number; message: string | null; tone: 'ok' | 'error' | null };

  // Brief
  briefId: string | null;
  /** Where Back goes from the editor. */
  briefBack: 'start' | 'batch';
}

const TASK_LINES_KEPT = 40;
const GENERAL_LINES_KEPT = 6;

const INITIAL: WritingSnapshot = {
  screen: 'start',
  shot: null,
  reading: false,
  readError: null,
  intakeId: null,
  intakeProblem: null,
  lists: { state: 'idle', batches: [], briefs: [], error: null },
  tasks: [],
  note: '',
  sending: null,
  pendingWrite: false,
  saves: {},
  sendError: null,
  library: { state: 'idle', entries: [], error: null },
  disk: {},
  batchId: null,
  batch: null,
  batchState: 'idle',
  batchError: null,
  following: 'off',
  taskLines: {},
  generalLines: [],
  answers: {},
  stop: { busy: false, error: null },
  retry: { busy: false, error: null },
  download: { busy: false, done: 0, total: 0, message: null, tone: null },
  briefId: null,
  briefBack: 'start',
};

let snapshot: WritingSnapshot = INITIAL;
const listeners = new Set<() => void>();
let notifyQueued = false;

function notify(): void {
  // Many events can arrive in one chunk: tell the screens once.
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(() => {
    notifyQueued = false;
    for (const l of listeners) {
      try {
        l();
      } catch (err) {
        console.error('[writingSession] listener failed', err);
      }
    }
  });
}

function set(patch: Partial<WritingSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  notify();
}

export function getWritingSnapshot(): WritingSnapshot {
  return snapshot;
}

export function subscribeWriting(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWritingSession(): WritingSnapshot {
  return useSyncExternalStore(subscribeWriting, getWritingSnapshot, getWritingSnapshot);
}

/** A sentence she can read, from anything thrown. */
export function errorText(err: unknown): string {
  if (err instanceof EngineError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong. Try again.';
}

// ─── Screens ────────────────────────────────────────────────────────────────

export function showStart(): void {
  set({ screen: 'start' });
}

export function showTasks(): void {
  set({ screen: 'tasks' });
}

// ─── Start: the screenshot and the lists ────────────────────────────────────

let listsController: AbortController | null = null;

/** Reads "Earlier batches" and "Briefs" from the engine. */
export async function loadLists(): Promise<void> {
  listsController?.abort();
  const controller = new AbortController();
  listsController = controller;
  set({ lists: { ...snapshot.lists, state: 'loading', error: null } });
  try {
    const c = getClient();
    const [batches, briefs] = await Promise.all([c.listBatches(controller.signal), c.listBriefs(controller.signal)]);
    if (controller.signal.aborted) return;
    const byNewest = (a: string | undefined, b: string | undefined) => (b ?? '').localeCompare(a ?? '');
    set({
      lists: {
        state: 'ready',
        batches: [...batches].sort((a, b) => byNewest(a.createdAt, b.createdAt)),
        briefs: [...briefs].sort((a, b) => byNewest(a.updatedAt, b.updatedAt)),
        error: null,
      },
    });
  } catch (err) {
    if (controller.signal.aborted || isAbortError(err)) return;
    noteEngineError(err);
    set({ lists: { ...snapshot.lists, state: 'error', error: errorText(err) } });
  } finally {
    if (listsController === controller) listsController = null;
  }
}

const IMAGE_TYPES = /^image\/(png|jpe?g|webp|gif)$/i;

/** The screenshot she dropped, pasted or chose. Returns an error sentence, or null. */
export function chooseShot(file: File): string | null {
  if (!IMAGE_TYPES.test(file.type)) {
    return 'That is not a picture. Use a screenshot of the task list.';
  }
  if (file.size > 30 * 1024 * 1024) return 'That picture is over 30 MB. Take a smaller screenshot.';
  if (snapshot.shot) URL.revokeObjectURL(snapshot.shot.url);
  set({ shot: { file, url: URL.createObjectURL(file) }, readError: null });
  return null;
}

export function clearShot(): void {
  readController?.abort();
  if (snapshot.shot) URL.revokeObjectURL(snapshot.shot.url);
  set({ shot: null, readError: null, reading: false });
}

let readController: AbortController | null = null;

/** The engine reads the screenshot into the tasks table (replacing it). */
export async function readTasks(): Promise<void> {
  const shot = snapshot.shot;
  if (!shot || snapshot.reading) return;
  readController?.abort();
  const controller = new AbortController();
  readController = controller;
  set({ reading: true, readError: null });
  try {
    const result = await getClient().intakeScreenshot(shot.file, controller.signal);
    if (controller.signal.aborted) return;
    if (result.tasks.length === 0) {
      set({
        reading: false,
        readError: result.problem
          ? `The engine found no tasks. ${result.problem}`
          : 'The engine found no tasks in that picture. Try a sharper screenshot of the task list, or add the tasks by hand.',
      });
      return;
    }
    set({
      reading: false,
      tasks: result.tasks.map(taskFromIntake),
      intakeId: result.intakeId ?? null,
      intakeProblem: result.problem ?? null,
      sendError: null,
      screen: 'tasks',
    });
    void loadLibrary();
  } catch (err) {
    if (controller.signal.aborted || isAbortError(err)) return;
    noteEngineError(err);
    set({ reading: false, readError: `The tasks were not read. ${errorText(err)}` });
  } finally {
    if (readController === controller) readController = null;
  }
}

export function cancelRead(): void {
  readController?.abort();
  readController = null;
  set({ reading: false });
}

/** "Add tasks by hand": the table with one empty task (or the draft as it is). */
export function addTasksByHand(): void {
  set({ tasks: snapshot.tasks.length ? snapshot.tasks : [blankTask()], screen: 'tasks', sendError: null });
  void loadLibrary();
}

// ─── Tasks ──────────────────────────────────────────────────────────────────

function patchTask(key: string, patch: (t: DraftTask) => DraftTask): void {
  set({ tasks: snapshot.tasks.map((t) => (t.key === key ? patch(t) : t)), sendError: null });
  continuePendingWrite();
}

type EditableField = 'name' | 'product' | 'angle' | 'medium' | 'awareness';

export function updateTask(key: string, field: EditableField, value: string): void {
  patchTask(key, (t) => ({ ...t, [field]: value }));
}

/** A new format clears a reference of another format, and says so under the row. */
export function setTaskFormat(key: string, formatId: AdFormatId | null): void {
  patchTask(key, (t) => {
    const ref = t.reference;
    const clears = ref !== null && referenceFormat(ref) !== formatId;
    return {
      ...t,
      formatId,
      reference: clears ? null : ref,
      notice: clears ? 'The reference was cleared: it belongs to another ad format.' : null,
    };
  });
}

/** Her choice for a task: it is sent to the engine at once, in the background. */
export function setTaskReference(key: string, reference: ChosenReference | null): void {
  patchTask(key, (t) => ({ ...t, reference, notice: null }));
  if (reference) startSave(reference);
}

export function clearTaskNotice(key: string): void {
  patchTask(key, (t) => ({ ...t, notice: null }));
}

export function removeTask(key: string): void {
  set({ tasks: snapshot.tasks.filter((t) => t.key !== key), sendError: null });
  continuePendingWrite();
}

/** Adds an empty task at the end; returns its key. */
export function addTask(): string {
  const t = blankTask();
  set({ tasks: [...snapshot.tasks, t], sendError: null });
  return t.key;
}

export function setNote(note: string): void {
  set({ note });
}

/** Reads her saved references (for the pickers). */
export async function loadLibrary(): Promise<void> {
  if (snapshot.library.state === 'loading') return;
  set({ library: { ...snapshot.library, state: 'loading', error: null } });
  try {
    const entries = await listLibrary();
    set({ library: { state: 'ready', entries, error: null } });
  } catch (err) {
    set({ library: { ...snapshot.library, state: 'error', error: `Your library could not be read. ${errorText(err)}` } });
  }
}

/** Reads the engine's references for one format (once; force to read again). */
export async function loadDiskReferences(formatId: AdFormatId, force = false): Promise<void> {
  const cur = snapshot.disk[formatId];
  if (cur && (cur.state === 'loading' || (cur.state === 'ready' && !force))) return;
  const put = (v: DiskList) => set({ disk: { ...snapshot.disk, [formatId]: v } });
  put({ state: 'loading', list: cur?.list ?? [], error: null });
  try {
    const list = await getClient().listReferences(formatId);
    put({ state: 'ready', list: diskChoices(list, formatId), error: null });
  } catch (err) {
    noteEngineError(err);
    put({ state: 'error', list: cur?.list ?? [], error: errorText(err) });
  }
}

/**
 * The engine's list → what "On this computer" shows. The engine lists the
 * references already sent for a batch first, then the ones on disk. Left
 * out: references sent from her library (listed under "From your library"),
 * and a copy of a disk reference sent before (the disk one is listed, and
 * the engine reuses its copy when it is chosen again).
 */
function diskChoices(list: readonly DiskReference[], formatId: AdFormatId): DiskReference[] {
  const onDisk = list.filter((r) => !r.id.startsWith('rf_'));
  const diskKey = (r: DiskReference) => `${r.source ?? ''}\u0000${r.title}`;
  const diskKeys = new Set(onDisk.map(diskKey));
  return list.filter((r) => {
    if (r.format && r.format !== formatId) return false;
    if (r.source === 'library') return false;
    if (r.id.startsWith('rf_') && diskKeys.has(diskKey(r))) return false;
    return true;
  });
}

/** A library entry as a chosen reference. */
export function libraryChoice(entry: LibraryEntry, formatId: AdFormatId): ChosenReference {
  const ad = entry.ad;
  const picture = ad ? (ad.thumbnailUrl ?? (ad.mediaType === 'image' ? ad.mediaUrl : null)) : null;
  return {
    kind: 'library',
    key: entry.key,
    formatId,
    brand: referenceBrand(entry.breakdown, ad),
    label: referenceLabel(entry.breakdown),
    picture,
    video: 'link',
    saveKey: `lib:${entry.key}`,
  };
}

let choiceSeq = 0;

/** A video file she uploads as a task's reference. */
export function uploadChoice(file: File, formatId: AdFormatId): ChosenReference {
  choiceSeq += 1;
  return { kind: 'upload', file, formatId, saveKey: `up:${choiceSeq}:${file.name}` };
}

/** A reference on her Mac (the engine's list). */
export function diskChoice(r: DiskReference, formatId: AdFormatId): ChosenReference {
  return { kind: 'disk', id: r.id, formatId, title: r.title, seconds: r.seconds, saveKey: `disk:${r.id}` };
}

// ─── Saving the chosen references ───────────────────────────────────────────
//
// A reference is sent to the engine the moment it is chosen (a library
// reference's video is fetched by the engine then), not when she presses
// "Write the briefs". The saves live here, at module level, so leaving the
// module does not stop or lose them. Each save has an attempt number: an
// answer for an older attempt is ignored, and a task shows only the save of
// the reference it holds now, so an answer for a reference she has changed
// or removed changes nothing on screen.

/** After the client's own time limit (which the engine's fetch limit sits under), a save still running is shown as failed. */
const SAVE_WATCHDOG_MS = ENGINE_TIMEOUTS.reference + 15_000;

function putSave(saveKey: string, save: ReferenceSave): void {
  set({ saves: { ...snapshot.saves, [saveKey]: save } });
}

function referenceTitleText(ref: Extract<ChosenReference, { kind: 'library' }>): string {
  return [ref.brand, ref.label].filter(Boolean).join(' · ');
}

/** Sends one chosen reference to the engine. */
async function sendReference(ref: ChosenReference): Promise<ReferenceSaved> {
  const c = getClient();
  if (ref.kind === 'disk') return c.saveReference({ source: 'disk', id: ref.id });
  if (ref.kind === 'upload') return c.saveReference({ source: 'upload', file: ref.file, fileName: ref.file.name, format: ref.formatId });
  const entry = await getLibraryEntry(ref.key);
  if (!entry) throw new Error('It is no longer in your library.');
  const base = {
    source: 'library' as const,
    key: entry.key,
    transcript: entry.ad?.transcript ?? undefined,
    breakdown: entry.breakdown,
    format: ref.formatId,
    title: referenceTitleText(ref),
  };
  if (ref.video === 'none') return c.saveReference({ ...base, noVideo: true });
  if (ref.video === 'file') {
    if (!ref.file) throw new Error('The video file is missing. Upload it again.');
    // The library's transcript and breakdown first, then her file joins them.
    const held = await c.saveReference({ ...base, noVideo: true });
    return c.saveReference({ source: 'upload', file: ref.file, fileName: ref.file.name, format: ref.formatId, into: held.refId });
  }
  const mediaUrl = entry.ad?.mediaUrl;
  if (!mediaUrl) throw new Error('It has no video link.');
  return c.saveReference({ ...base, mediaUrl });
}

/** Whether a library reference has a transcript or a breakdown to go on without its video. */
async function canGoWithout(ref: ChosenReference): Promise<boolean> {
  if (ref.kind !== 'library' || ref.video === 'none') return false;
  try {
    const entry = await getLibraryEntry(ref.key);
    return Boolean(entry && (entry.ad?.transcript || entry.breakdown));
  } catch {
    return false;
  }
}

/** Starts a reference's save, unless it is saving or saved already (force: try again). */
function startSave(ref: ChosenReference, force = false): void {
  const cur = snapshot.saves[ref.saveKey];
  if (cur && !force && cur.state !== 'failed') return;
  if (cur && cur.state === 'saving') return;
  const attempt = (cur?.attempt ?? 0) + 1;
  putSave(ref.saveKey, { state: 'saving', attempt, startedAt: Date.now() });
  const current = () => snapshot.saves[ref.saveKey]?.attempt === attempt && snapshot.saves[ref.saveKey]?.state === 'saving';

  const watchdog = setTimeout(() => {
    if (!current()) return;
    void canGoWithout(ref).then((without) => {
      if (!current()) return;
      putSave(ref.saveKey, { state: 'failed', attempt, message: 'The engine took too long to save the video.', canGoWithout: without });
      continuePendingWrite();
    });
  }, SAVE_WATCHDOG_MS);

  void (async () => {
    try {
      const saved = await sendReference(ref);
      if (!current()) return;
      putSave(ref.saveKey, { state: 'saved', attempt, refId: saved.refId, reused: saved.reused, hasVideo: saved.hasVideo, bytes: saved.bytes });
    } catch (err) {
      if (!current()) return;
      noteEngineError(err);
      const without = await canGoWithout(ref);
      if (!current()) return;
      putSave(ref.saveKey, { state: 'failed', attempt, message: errorText(err), canGoWithout: without });
    } finally {
      clearTimeout(watchdog);
    }
    continuePendingWrite();
  })();
}

function taskReference(taskKey: string): ChosenReference | null {
  return snapshot.tasks.find((t) => t.key === taskKey)?.reference ?? null;
}

/** "Try again" on a reference that was not saved. */
export function retryReference(taskKey: string): void {
  const ref = taskReference(taskKey);
  if (ref) startSave(ref, true);
}

/** "Upload the video file": the same library reference, with her file as its video. */
export function chooseLibraryFile(taskKey: string, file: File): void {
  const ref = taskReference(taskKey);
  if (!ref || ref.kind !== 'library') return;
  choiceSeq += 1;
  setTaskReference(taskKey, { ...ref, video: 'file', file, saveKey: `libfile:${ref.key}:${choiceSeq}` });
}

/** "Use it without the video": the engine gets its transcript and breakdown only. */
export function chooseLibraryWithoutVideo(taskKey: string): void {
  const ref = taskReference(taskKey);
  if (!ref || ref.kind !== 'library') return;
  setTaskReference(taskKey, { ...ref, video: 'none', file: undefined, saveKey: `libnone:${ref.key}` });
}

let rechecking = false;

/**
 * The tasks screen is shown again: every save still running carries on by
 * itself (its watchdog ends it honestly); every saved reference is asked of
 * the engine again, in case the engine lost it (a new workspace, a cleanup).
 */
export async function recheckReferences(): Promise<void> {
  if (rechecking) return;
  rechecking = true;
  try {
    const seen = new Set<string>();
    for (const t of snapshot.tasks) {
      const ref = t.reference;
      if (!ref || seen.has(ref.saveKey)) continue;
      seen.add(ref.saveKey);
      const save = snapshot.saves[ref.saveKey];
      if (!save) {
        startSave(ref);
        continue;
      }
      if (save.state !== 'saved') continue;
      const needsVideo = ref.kind === 'upload' || (ref.kind === 'library' && ref.video !== 'none');
      let gone: string | null = null;
      try {
        const state = await getClient().getReference(save.refId);
        if (needsVideo && !state.saving && !state.hasVideo) gone = 'The engine no longer has this video.';
      } catch (err) {
        if (err instanceof EngineError && err.code === 'not_found') gone = 'The engine no longer has this reference.';
        // Anything else (the engine is off, an older engine): leave it as it was.
      }
      const now = snapshot.saves[ref.saveKey];
      if (gone && now && now.state === 'saved' && now.attempt === save.attempt) {
        putSave(ref.saveKey, { state: 'failed', attempt: save.attempt, message: gone, canGoWithout: await canGoWithout(ref) });
      }
    }
  } finally {
    rechecking = false;
  }
}

// ─── Write the briefs ───────────────────────────────────────────────────────

/** She pressed "Write the briefs" while a video was being saved: go on once every save is done; stop waiting when one needs her. */
function continuePendingWrite(): void {
  if (!snapshot.pendingWrite || snapshot.sending) return;
  if (writeBlocker(snapshot.tasks)) {
    set({ pendingWrite: false });
    return;
  }
  const wait = referenceWait(snapshot.tasks, snapshot.saves);
  if (wait.needsYou) {
    set({ pendingWrite: false });
    return;
  }
  if (wait.waiting === 0) void writeBriefs();
}

/** Why "Write the briefs" waits or is off because of a reference, in her words, or null. */
export function referenceHold(s: WritingSnapshot): { waiting: number; needsYou: string | null; words: string | null } {
  const wait = referenceWait(s.tasks, s.saves);
  if (wait.needsYou) return { ...wait, words: `The reference for ${wait.needsYou} needs you: its video could not be saved.` };
  if (wait.waiting > 0) return { ...wait, words: `Waiting for ${plural(wait.waiting, 'video', 'videos')}…` };
  return { ...wait, words: null };
}

/**
 * Starts the batch with the references the engine already holds (each was
 * sent when it was chosen). While a video is still being saved it waits and
 * goes on by itself; a reference that failed stops it until she chooses
 * what to do.
 */
export async function writeBriefs(): Promise<void> {
  if (snapshot.sending) return;
  const blocker = writeBlocker(snapshot.tasks);
  if (blocker) {
    set({ sendError: blocker, pendingWrite: false });
    return;
  }
  // A reference with no save yet (it should not happen): send it now.
  for (const t of snapshot.tasks) if (t.reference && !snapshot.saves[t.reference.saveKey]) startSave(t.reference);
  const hold = referenceHold(snapshot);
  if (hold.needsYou) {
    set({ sendError: hold.words, pendingWrite: false });
    return;
  }
  if (hold.waiting > 0) {
    set({ pendingWrite: true, sendError: null });
    return;
  }

  set({ sending: 'Starting the batch', sendError: null, pendingWrite: false });
  const tasks: BatchTaskInput[] = snapshot.tasks.map((t) => {
    const input: BatchTaskInput = {
      name: t.name.trim(),
      product: t.product.trim(),
      angle: t.angle.trim(),
      medium: t.medium.trim(),
      formatId: t.formatId as AdFormatId,
    };
    if (t.awareness) input.awareness = t.awareness;
    const save = t.reference ? snapshot.saves[t.reference.saveKey] : undefined;
    if (save?.state === 'saved') input.refId = save.refId;
    return input;
  });
  // The engine keeps the screenshot with the batch when it is given the reading's id.
  const body = { tasks, note: snapshot.note.trim(), ...(snapshot.intakeId ? { intakeId: snapshot.intakeId } : {}) };
  try {
    const batchId = await getClient().createBatch(body);
    if (snapshot.shot) URL.revokeObjectURL(snapshot.shot.url);
    set({
      sending: null,
      sendError: null,
      shot: null,
      intakeId: null,
      intakeProblem: null,
      readError: null,
      tasks: [],
      note: '',
    });
    openBatch(batchId);
  } catch (err) {
    noteEngineError(err);
    set({ sending: null, sendError: `The batch did not start. ${errorText(err)}` });
  }
}

// ─── A batch ────────────────────────────────────────────────────────────────

let follow: { batchId: string; controller: AbortController } | null = null;
/** The batch screen is on (the run is followed only while it is). */
let attached = false;
/** The last event id seen for snapshot.batchId (events after it are new). */
let lastEventId = 0;

/** Opens a batch's screen (it is read and followed once the screen is on). */
export function openBatch(batchId: string): void {
  if (snapshot.batchId !== batchId) {
    stopFollowing();
    lastEventId = 0;
    set({
      batchId,
      batch: null,
      batchState: 'idle',
      batchError: null,
      taskLines: {},
      generalLines: [],
      answers: {},
      stop: { busy: false, error: null },
      retry: { busy: false, error: null },
      download: { busy: false, done: 0, total: 0, message: null, tone: null },
    });
  }
  set({ screen: 'batch' });
  if (attached) void followBatch(batchId);
}

/** The batch screen is on: read the batch again and follow it while it runs. */
export function attachBatch(): void {
  attached = true;
  if (snapshot.batchId) void followBatch(snapshot.batchId);
}

/** The batch screen is off: stop following (the engine keeps working). */
export function detachBatch(): void {
  attached = false;
  stopFollowing();
}

function stopFollowing(): void {
  follow?.controller.abort();
  follow = null;
  if (snapshot.following !== 'off') set({ following: 'off' });
}

/** Reads the batch again now (and follows it again when it is running). */
export function refreshBatch(): void {
  const id = snapshot.batchId;
  if (!id) return;
  stopFollowing();
  if (attached) void followBatch(id);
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

async function followBatch(id: string): Promise<void> {
  if (follow && follow.batchId === id) return;
  follow?.controller.abort();
  const controller = new AbortController();
  follow = { batchId: id, controller };
  const { signal } = controller;
  const c = getClient();
  if (!snapshot.batch) set({ batchState: 'loading', batchError: null });
  // A stopped batch whose run is still shutting down cannot be tried again yet; read it again a few
  // times so "Try again" appears once the engine has let go of it.
  let stoppingReads = 0;
  try {
    for (;;) {
      const detail = await c.getBatch(id, signal);
      if (signal.aborted || snapshot.batchId !== id) return;
      setBatchDetail(detail);
      if (!batchIsLive(detail.status)) {
        const stopping = detail.status === 'cancelled' && !detail.canRetry && detail.tasks.some((t) => t.status === 'failed');
        if (stopping && stoppingReads++ < 15) {
          await sleep(2_000, signal);
          if (signal.aborted) return;
          continue;
        }
        break;
      }
      const before = lastEventId;
      await c.batchEvents(id, (ev) => onBatchEvent(id, ev), signal, {
        after: lastEventId,
        onState: (s) => set({ following: s }),
      });
      if (signal.aborted) return;
      // The stream said the run is done: read the batch again; go on if it runs again.
      if (lastEventId === before) await sleep(2_000, signal);
      if (signal.aborted) return;
    }
  } catch (err) {
    if (signal.aborted || isAbortError(err)) return;
    noteEngineError(err);
    set({
      batchState: snapshot.batch ? 'ready' : 'error',
      batchError: `${snapshot.batch ? 'This page stopped following the run.' : 'The batch could not be read.'} ${errorText(err)}`,
    });
  } finally {
    if (follow?.controller === controller) {
      follow = null;
      set({ following: 'off' });
    }
  }
}

function setBatchDetail(detail: BatchDetail): void {
  set({ batch: detail, batchState: 'ready', batchError: null });
}

function isTaskStatus(s: string | null): s is TaskStatus {
  return s === 'queued' || s === 'reference' || s === 'planning' || s === 'writing' || s === 'reviewing' || s === 'delivered' || s === 'question' || s === 'failed';
}

function addLine(task: string | null, line: string): void {
  const text = line.trim();
  if (!text) return;
  if (task) {
    const cur = snapshot.taskLines[task] ?? [];
    if (cur[cur.length - 1] === text) return;
    set({ taskLines: { ...snapshot.taskLines, [task]: [...cur, text].slice(-TASK_LINES_KEPT) } });
  } else {
    const cur = snapshot.generalLines;
    if (cur[cur.length - 1] === text) return;
    set({ generalLines: [...cur, text].slice(-GENERAL_LINES_KEPT) });
  }
}

function patchBatchTask(name: string, patch: (t: BatchDetail['tasks'][number]) => BatchDetail['tasks'][number]): void {
  const b = snapshot.batch;
  if (!b) return;
  if (!b.tasks.some((t) => t.name === name)) return;
  set({ batch: { ...b, tasks: b.tasks.map((t) => (t.name === name ? patch(t) : t)) } });
}

function upsertQuestion(q: EngineQuestion): void {
  const b = snapshot.batch;
  if (!b) return;
  const has = b.questions.some((x) => x.id === q.id);
  set({
    batch: {
      ...b,
      questions: has ? b.questions.map((x) => (x.id === q.id ? { ...x, ...q } : x)) : [...b.questions, q],
    },
  });
}

function onBatchEvent(id: string, ev: ProgressEvent): void {
  if (snapshot.batchId !== id) return;
  if (ev.id !== null) lastEventId = Math.max(lastEventId, ev.id);
  switch (ev.type) {
    case 'progress': {
      addLine(ev.task, ev.line);
      const stage = ev.stage;
      // A stage moves the task on; only a status says it is done or stopped.
      if (ev.task && isTaskStatus(stage) && stage !== 'delivered' && stage !== 'failed') {
        patchBatchTask(ev.task, (t) => (t.status === 'delivered' || t.status === 'failed' ? t : { ...t, status: stage }));
      }
      break;
    }
    case 'status': {
      if (!ev.task) break;
      const status = ev.status;
      const briefId = ev.briefId;
      // The engine's line with a status is what it adds to the task: a failure's reason, or "Delivered…".
      if (ev.line) addLine(ev.task, ev.line);
      patchBatchTask(ev.task, (t) => ({
        ...t,
        status,
        briefId: briefId ?? t.briefId ?? null,
        error: status === 'failed' ? (ev.line ?? t.error ?? null) : t.error,
      }));
      break;
    }
    case 'question':
      upsertQuestion(ev.question);
      if (ev.question.task) patchBatchTask(ev.question.task, (t) => (t.status === 'delivered' ? t : { ...t, status: 'question' }));
      break;
    case 'other': {
      const b = snapshot.batch;
      if (!b) break;
      if (ev.event === 'waiting') set({ batch: { ...b, status: 'waiting' } });
      if (ev.event === 'answered' && typeof ev.data.id === 'string') {
        const qid = ev.data.id;
        set({ batch: { ...b, questions: b.questions.map((q) => (q.id === qid ? { ...q, answered: true } : q)) } });
      }
      break;
    }
    case 'done': {
      const b = snapshot.batch;
      if (b && ev.status) set({ batch: { ...b, status: ev.status } });
      break;
    }
    default:
      break;
  }
}

/** Her answer to the engine's question; the run carries on. */
export async function answerQuestion(questionId: string, answer: string): Promise<boolean> {
  const id = snapshot.batchId;
  const text = answer.trim();
  if (!id || !text) return false;
  if (snapshot.answers[questionId]?.busy) return false;
  set({ answers: { ...snapshot.answers, [questionId]: { busy: true, error: null } } });
  try {
    const detail = await getClient().answerQuestion(id, questionId, text);
    if (snapshot.batchId !== id) return true;
    setBatchDetail(detail);
    const rest = { ...snapshot.answers };
    delete rest[questionId];
    set({ answers: rest });
    if (attached && !follow && batchIsLive(detail.status)) void followBatch(id);
    return true;
  } catch (err) {
    noteEngineError(err);
    set({ answers: { ...snapshot.answers, [questionId]: { busy: false, error: `The answer was not sent. ${errorText(err)}` } } });
    return false;
  }
}

/** Stops the run. Briefs already written stay. */
export async function stopBatch(): Promise<boolean> {
  const id = snapshot.batchId;
  if (!id || snapshot.stop.busy) return false;
  set({ stop: { busy: true, error: null } });
  try {
    const detail = await getClient().cancelBatch(id);
    if (snapshot.batchId === id) setBatchDetail(detail);
    set({ stop: { busy: false, error: null } });
    return true;
  } catch (err) {
    noteEngineError(err);
    set({ stop: { busy: false, error: `The run was not stopped. ${errorText(err)}` } });
    return false;
  }
}

/**
 * "Try again": the engine goes on from where the failed or stopped run
 * ended (briefs already written stay), and this page follows it again.
 */
export async function retryBatch(): Promise<boolean> {
  const id = snapshot.batchId;
  if (!id || snapshot.retry.busy) return false;
  set({ retry: { busy: true, error: null } });
  try {
    const detail = await getClient().retryBatch(id);
    if (snapshot.batchId !== id) return true;
    // The run's lines start afresh on screen; the events bring the new ones.
    set({ retry: { busy: false, error: null }, generalLines: [] });
    setBatchDetail(detail);
    if (attached) {
      stopFollowing();
      void followBatch(id);
    }
    return true;
  } catch (err) {
    noteEngineError(err);
    set({ retry: { busy: false, error: `The batch did not start again. ${errorText(err)}` } });
    return false;
  }
}

function saveFile(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** One Word document per finished brief of the batch, saved one after another. */
export async function downloadAll(): Promise<void> {
  const b = snapshot.batch;
  if (!b || snapshot.download.busy) return;
  const done = b.tasks.filter((t) => t.status === 'delivered' && t.briefId);
  if (done.length === 0) return;
  set({ download: { busy: true, done: 0, total: done.length, message: null, tone: null } });
  const failed: string[] = [];
  let lastError = '';
  for (let i = 0; i < done.length; i++) {
    const t = done[i];
    try {
      const file = await getClient().exportDocx(t.briefId as string, { fallbackName: t.name });
      saveFile(file.blob, file.fileName);
    } catch (err) {
      noteEngineError(err);
      failed.push(t.name);
      lastError = errorText(err);
    }
    set({ download: { ...snapshot.download, done: i + 1 } });
    // The browser allows several downloads only when they come apart.
    if (i < done.length - 1) await new Promise((r) => setTimeout(r, 600));
  }
  const saved = done.length - failed.length;
  set({
    download: {
      busy: false,
      done: done.length,
      total: done.length,
      tone: failed.length ? 'error' : 'ok',
      message: failed.length
        ? `${saved} saved. Not saved: ${failed.join(', ')}. ${lastError}`
        : `${saved} Word ${saved === 1 ? 'document' : 'documents'} saved to your downloads.`,
    },
  });
}

export function clearDownloadMessage(): void {
  set({ download: { ...snapshot.download, message: null, tone: null } });
}

// ─── The editor ─────────────────────────────────────────────────────────────

export function openBrief(briefId: string, back: 'start' | 'batch'): void {
  set({ screen: 'brief', briefId, briefBack: back });
}

export function closeBrief(): void {
  set({ screen: snapshot.briefBack === 'batch' && snapshot.batchId ? 'batch' : 'start' });
}

// DEV only: a hot swap of this file would hand the screens a fresh, empty
// store while the old one still follows a run. Reload instead.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    window.location.reload();
  });
}
