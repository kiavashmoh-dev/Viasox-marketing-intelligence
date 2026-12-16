/**
 * The briefs open in the editor, held at module level and keyed by brief id,
 * so a brief keeps its state (and its queued changes keep going) when the
 * module showing it is hidden and unmounts. Screens read one brief with
 * useBriefState(id) (useSyncExternalStore); every snapshot is a new object.
 *
 * THE ENGINE'S ANSWER IS THE ONLY TRUTH. `brief` is exactly what the engine
 * last returned; every action sends one change and replaces the brief with
 * the engine's answer. The written script and the table both render from
 * that one brief (script lines from brief.script, each naming its row; the
 * table from brief.rows), so nothing here holds a second copy of a line.
 * The only text kept outside it is what she is typing in a box (drafts,
 * below), until the engine has it.
 *
 * Two actions on one brief never run at once: they queue, and a row whose
 * change is queued shows as waiting.
 *
 * Nothing in here throws into a screen: an action resolves to
 * {ok:true} or {ok:false, message} and the row carries the message.
 */

import { useSyncExternalStore } from 'react';
import type { Brief, BriefRow, RegenRequest, RegressProblem, RowField } from '../engine/engineTypes';
import { noteEngineError } from '../engine/engineConnection';
import { regressProblems, toEngineError } from '../engine/engineErrors';
import type { EngineErrorCode } from '../engine/engineTypes';
import { editorClient } from './editorClient';
import { changedRowIds, labelKey } from './editorFormat';

// ─── Shapes ─────────────────────────────────────────────────────────────────

/** What a row is having done to it. */
export type RowWork = 'edit' | 'line' | 'visual' | 'overlay' | 'row' | 'insert' | 'delete' | 'suggestion';

export interface RowState {
  /** waiting: queued behind another change; saving: a quick change; writing: the engine writes. */
  phase: 'waiting' | 'saving' | 'writing' | 'error';
  work: RowWork;
  /** For an error: what went wrong and what to do. */
  message: string | null;
}

export interface BriefNotice {
  tone: 'error' | 'info';
  text: string;
}

export interface BriefState {
  id: string;
  load: 'idle' | 'loading' | 'ready' | 'error';
  /** The brief exactly as the engine last returned it. */
  brief: Brief | null;
  loadError: string | null;
  loadErrorCode: EngineErrorCode | null;
  /**
   * Per-row work, keyed by row id. A new row being written below a row is
   * keyed `after:<rowId>`.
   */
  rows: Readonly<Record<string, RowState>>;
  /** Changes queued or running. */
  pending: number;
  undoing: boolean;
  exporting: boolean;
  /** A page-level message (undo, download). */
  notice: BriefNotice | null;
  /** Rows to flash once: the token changes with every flash. */
  flash: { ids: readonly string[]; token: number };
}

export type ActionResult =
  | { ok: true }
  | {
      ok: false;
      message: string;
      code: EngineErrorCode;
      /** For 'would_regress': the problems the change would have added (the brief did not move). */
      problems?: readonly RegressProblem[];
    };

/** The key a new row below `rowId` works under. */
export const afterKey = (rowId: string) => `after:${rowId}`;
const PAGE_KEY = '__page';

// ─── Store ──────────────────────────────────────────────────────────────────

const states = new Map<string, BriefState>();
const listeners = new Map<string, Set<() => void>>();
const tails = new Map<string, Promise<unknown>>();
/** Goes up each time an engine answer replaces a brief: a slower read started before it is older and is dropped. */
const epochs = new Map<string, number>();
let flashToken = 0;

function blank(id: string): BriefState {
  return {
    id,
    load: 'idle',
    brief: null,
    loadError: null,
    loadErrorCode: null,
    rows: {},
    pending: 0,
    undoing: false,
    exporting: false,
    notice: null,
    flash: { ids: [], token: 0 },
  };
}

export function getBriefState(id: string): BriefState {
  let s = states.get(id);
  if (!s) {
    s = blank(id);
    states.set(id, s);
  }
  return s;
}

function set(id: string, patch: Partial<BriefState> | ((s: BriefState) => Partial<BriefState>)): void {
  const cur = getBriefState(id);
  const p = typeof patch === 'function' ? patch(cur) : patch;
  states.set(id, { ...cur, ...p });
  for (const l of listeners.get(id) ?? []) {
    try {
      l();
    } catch (err) {
      console.error('[briefStore] listener failed', err);
    }
  }
}

function setRow(id: string, key: string, value: RowState | null): void {
  set(id, (s) => {
    const rows = { ...s.rows };
    if (value) rows[key] = value;
    else delete rows[key];
    return { rows };
  });
}

export function subscribeBrief(id: string, listener: () => void): () => void {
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

export function useBriefState(id: string): BriefState {
  return useSyncExternalStore(
    (l) => subscribeBrief(id, l),
    () => getBriefState(id),
    () => getBriefState(id),
  );
}

/** Replaces the brief with the engine's answer and flashes the rows it names. */
function takeBrief(id: string, brief: Brief, flashIds: readonly string[]): void {
  epochs.set(id, (epochs.get(id) ?? 0) + 1);
  set(id, (s) => ({
    brief,
    load: 'ready',
    loadError: null,
    loadErrorCode: null,
    flash: flashIds.length ? { ids: flashIds, token: ++flashToken } : s.flash,
  }));
}

/** Another module (Review) got a new brief from the engine: show it. */
export function acceptBriefFromEngine(id: string, brief: Brief, flashIds: readonly string[] = []): void {
  takeBrief(id, brief, flashIds);
}

// ─── Drafts: what she is typing, until the engine has it ───────────────────
// Not part of the snapshot (typing must not re-render the page); kept here so
// a box she leaves open survives the module being hidden, and an offline
// engine never loses her words.

const drafts = new Map<string, string>();

export function draftKey(briefId: string, ...parts: string[]): string {
  return [briefId, ...parts].join('\u0000');
}
export function getDraft(key: string): string | undefined {
  return drafts.get(key);
}
export function setDraft(key: string, value: string | null): void {
  if (value === null) drafts.delete(key);
  else drafts.set(key, value);
}

// ─── Loading ────────────────────────────────────────────────────────────────

/**
 * Loads the brief from the engine. Keeps the one on screen unless `force`
 * (the editor reads it again each time it opens, as the engine may have
 * changed it since). A read never overwrites a newer answer: when a change is
 * queued or running, or a change's answer arrived while the read was out,
 * the read is dropped (the change's answer is the newer truth).
 */
export async function loadBrief(id: string, force = false): Promise<void> {
  const s = getBriefState(id);
  if (s.load === 'loading') return;
  if (s.brief && !force) return;
  if (s.brief && s.pending > 0) return;
  const epoch = epochs.get(id) ?? 0;
  set(id, { load: s.brief ? 'ready' : 'loading', loadError: null, loadErrorCode: null });
  try {
    const brief = await editorClient().getBrief(id);
    const now = getBriefState(id);
    if (now.brief && ((epochs.get(id) ?? 0) !== epoch || now.pending > 0)) return;
    takeBrief(id, brief, []);
  } catch (err) {
    const e = toEngineError(err);
    noteEngineError(e);
    if (getBriefState(id).brief) set(id, { notice: { tone: 'error', text: `Could not load the latest version. ${e.message}` } });
    else set(id, { load: 'error', loadError: e.message, loadErrorCode: e.code });
  }
}

export function clearNotice(id: string): void {
  set(id, { notice: null });
}

/** Clears a row's error once she has read it (or closed its box). */
export function clearRowError(id: string, key: string): void {
  const r = getBriefState(id).rows[key];
  if (r?.phase === 'error') setRow(id, key, null);
}

// ─── The queue ──────────────────────────────────────────────────────────────

export interface QueuedChange {
  /** The row (or `after:<rowId>`) the change shows on. */
  key: string;
  work: RowWork;
  /** How it shows while it runs. */
  phase: 'saving' | 'writing';
  /** Flash the rows the engine changed when it comes back. */
  flash: boolean;
  /** Told when the change leaves the queue and starts. */
  onStart?: () => void;
  run: () => Promise<{ brief: Brief; changed?: string[] }>;
}

/**
 * Runs one change on a brief after every change queued before it. The row
 * shows waiting, then saving or writing; the brief is replaced by the
 * engine's answer; on failure the row shows the message. Exported for the
 * Review module's suggestions, which change the same brief.
 */
export function runOnBrief(id: string, change: QueuedChange): Promise<ActionResult> {
  const busy = getBriefState(id).pending > 0;
  set(id, (s) => ({ pending: s.pending + 1 }));
  setRow(id, change.key, { phase: busy ? 'waiting' : change.phase, work: change.work, message: null });
  const prev = tails.get(id) ?? Promise.resolve();
  const next = prev.then(async (): Promise<ActionResult> => {
    setRow(id, change.key, { phase: change.phase, work: change.work, message: null });
    change.onStart?.();
    const before = getBriefState(id).brief;
    try {
      const out = await change.run();
      const flashIds = change.flash ? (out.changed && out.changed.length ? out.changed : changedRowIds(before, out.brief)) : [];
      setRow(id, change.key, null);
      takeBrief(id, out.brief, flashIds);
      return { ok: true };
    } catch (err) {
      const e = toEngineError(err);
      noteEngineError(e);
      const problems = regressProblems(e);
      // A refused change is no fault of the row: its card lists what it would add.
      setRow(id, change.key, problems ? null : { phase: 'error', work: change.work, message: e.message });
      return problems ? { ok: false, message: e.message, code: e.code, problems } : { ok: false, message: e.message, code: e.code };
    } finally {
      set(id, (s) => ({ pending: Math.max(0, s.pending - 1) }));
    }
  });
  tails.set(
    id,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

// ─── Actions ────────────────────────────────────────────────────────────────

/** Types a new value into one cell. */
export function editCell(id: string, rowId: string, field: RowField, value: string): Promise<ActionResult> {
  return runOnBrief(id, {
    key: rowId,
    work: 'edit',
    phase: 'saving',
    flash: false,
    run: async () => ({ brief: await editorClient().applyOp(id, { op: 'edit', rowId, field, value }) }),
  });
}

/** Adds a row below `afterRowId` with the cells she gives (empty for a blank row). */
export function insertRow(
  id: string,
  afterRowId: string,
  row: { shot: string; line: string; overlay: string; labelHint?: string } = { shot: '', line: '', overlay: '' },
): Promise<ActionResult> {
  return runOnBrief(id, {
    key: afterKey(afterRowId),
    work: 'insert',
    phase: 'saving',
    flash: true,
    run: async () => ({ brief: await editorClient().applyOp(id, { op: 'insert', afterRowId, row }) }),
  });
}

export function deleteRow(id: string, rowId: string): Promise<ActionResult> {
  return runOnBrief(id, {
    key: rowId,
    work: 'delete',
    phase: 'saving',
    flash: false,
    run: async () => ({ brief: await editorClient().applyOp(id, { op: 'delete', rowId }) }),
  });
}

/** Undoes the last change (hers or the engine's). */
export async function undo(id: string): Promise<ActionResult> {
  set(id, { undoing: true, notice: null });
  const r = await runOnBrief(id, {
    key: PAGE_KEY,
    work: 'edit',
    phase: 'saving',
    flash: true,
    run: async () => ({ brief: await editorClient().applyOp(id, { op: 'undo' }) }),
  });
  setRow(id, PAGE_KEY, null);
  set(id, { undoing: false, notice: r.ok ? null : { tone: 'error', text: `Undo did not work. ${r.message}` } });
  return r;
}

const REGEN_WORK: Record<RegenRequest['target'], RowWork> = {
  line: 'line',
  visual: 'visual',
  overlay: 'overlay',
  row: 'row',
  insert: 'insert',
};

/** The engine rewrites a line, a visual, the on-screen text or the row, or writes a new row below. */
export function regen(id: string, req: RegenRequest): Promise<ActionResult> {
  const key = req.target === 'insert' ? afterKey(req.afterRowId) : req.rowId;
  return runOnBrief(id, {
    key,
    work: REGEN_WORK[req.target],
    phase: 'writing',
    flash: true,
    run: async () => editorClient().regen(id, req),
  });
}

/** Saves the brief as a Word document under the task's name. */
export async function exportDocx(id: string): Promise<ActionResult> {
  const brief = getBriefState(id).brief;
  set(id, { exporting: true, notice: null });
  const got: { file: { blob: Blob; fileName: string } | null } = { file: null };
  const r = await runOnBrief(id, {
    key: PAGE_KEY,
    work: 'edit',
    phase: 'saving',
    flash: false,
    run: async () => {
      got.file = await editorClient().exportDocx(id, { fallbackName: brief?.name ?? 'brief' });
      return { brief: getBriefState(id).brief ?? (await editorClient().getBrief(id)) };
    },
  });
  setRow(id, PAGE_KEY, null);
  if (r.ok && got.file) saveFile(got.file);
  set(id, {
    exporting: false,
    notice: r.ok ? null : { tone: 'error', text: `The brief did not download. ${r.message}` },
  });
  return r;
}

function saveFile({ blob, fileName }: { blob: Blob; fileName: string }): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** A row by id from the brief on screen. */
export function findRow(id: string, rowId: string): BriefRow | null {
  return getBriefState(id).brief?.rows.find((r) => r.id === rowId) ?? null;
}

/** How a row is named on screen ("S01 · 05", "BODY 4"). */
export function rowName(row: BriefRow | null): string {
  return row ? labelKey(row.label) : 'this row';
}
