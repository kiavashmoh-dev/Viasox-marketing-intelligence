/**
 * Script Writing: the words and checks the screens share. Pure: no React,
 * no browser APIs, no engine calls.
 */

import { AD_FORMAT_LABELS, isAdFormatId } from '../core/adFormats';
import type { AdFormatId } from '../core/adFormats';
import type { BatchStatus, BatchSummary, BatchTaskState, IntakeTask, TaskStatus } from '../engine/engineTypes';

// ─── Products and awareness ─────────────────────────────────────────────────

/** The three socks, as the screens and the engine name them. */
export const PRODUCTS = ['Compression', 'Ankle Compression', 'EasyStretch'] as const;

/** A product as read from the screenshot → one of the three, or the text as
 *  read when it is none of them (she then picks one). */
export function normaliseProduct(raw: string | null | undefined): string {
  const text = (raw ?? '').trim();
  if (!text) return '';
  const t = text.toLowerCase();
  if (/\bankle\b|\bacs\b/.test(t)) return 'Ankle Compression';
  if (/easy\s*stretch|\bes\b/.test(t)) return 'EasyStretch';
  if (/\bcomp(ression)?\b/.test(t)) return 'Compression';
  return text;
}

/** The engine's awareness ids, with the words the screen shows. */
export const AWARENESS_OPTIONS: readonly { id: string; label: string }[] = [
  { id: 'unaware', label: 'Unaware' },
  { id: 'problem-aware', label: 'Problem aware' },
  { id: 'solution-aware', label: 'Solution aware' },
  { id: 'product-aware', label: 'Product aware' },
  { id: 'most-aware', label: 'Most aware' },
];

// ─── Tasks ──────────────────────────────────────────────────────────────────

/**
 * A reference she chose for a task. One per task. It is sent to the engine
 * the moment it is chosen; `saveKey` names that save, so a reference chosen
 * for two tasks is saved once (see ReferenceSave).
 */
export type ChosenReference =
  | {
      kind: 'library';
      /** The library entry's key. */
      key: string;
      formatId: AdFormatId;
      brand: string;
      label: string;
      /** A picture to show small, when there is one. */
      picture: string | null;
      /** Where its video comes from: its link (the engine fetches it), none, or a file she uploads. */
      video: 'link' | 'none' | 'file';
      /** With video 'file'. */
      file?: File;
      saveKey: string;
    }
  | {
      kind: 'disk';
      id: string;
      formatId: AdFormatId;
      title: string;
      seconds: number | null;
      saveKey: string;
    }
  | {
      kind: 'upload';
      file: File;
      formatId: AdFormatId;
      saveKey: string;
    };

/** Where a chosen reference stands with the engine. */
export type ReferenceSave =
  | { state: 'saving'; attempt: number; startedAt: number }
  | { state: 'saved'; attempt: number; refId: string; reused: boolean; hasVideo: boolean | null; bytes: number | null }
  | {
      state: 'failed';
      attempt: number;
      message: string;
      /** A library reference with a transcript or a breakdown can go on without its video. */
      canGoWithout: boolean;
    };

/** The words under a chosen reference for its save (failures are said in full elsewhere). */
export function saveWords(ref: ChosenReference, save: ReferenceSave | undefined): string {
  if (!save) return '';
  if (save.state === 'failed') return 'Not saved';
  const saving = save.state === 'saving';
  switch (ref.kind) {
    case 'library':
      if (ref.video === 'none') return saving ? 'Getting it ready…' : 'Without the video';
      if (ref.video === 'file') return saving ? 'Uploading…' : 'Video saved';
      return saving ? 'Saving the video…' : 'Video saved';
    case 'disk':
      return saving ? 'Getting it ready…' : 'Ready';
    case 'upload':
      return saving ? 'Uploading…' : 'Video saved';
  }
}

/** Where the tasks' references stand before a batch can start. */
export function referenceWait(
  tasks: readonly DraftTask[],
  saves: Readonly<Record<string, ReferenceSave>>,
): { waiting: number; needsYou: string | null } {
  const waiting = new Set<string>();
  let needsYou: string | null = null;
  tasks.forEach((t, i) => {
    const ref = t.reference;
    if (!ref) return;
    const save = saves[ref.saveKey];
    if (!save || save.state === 'saving') waiting.add(ref.saveKey);
    else if (save.state === 'failed' && needsYou === null) needsYou = t.name.trim() || `Task ${i + 1}`;
  });
  return { waiting: waiting.size, needsYou };
}

/** One row of the tasks table. */
export interface DraftTask {
  /** The screen's own key for the row. */
  key: string;
  name: string;
  product: string;
  angle: string;
  medium: string;
  formatId: AdFormatId | null;
  /** The engine could not tell the format (the cell is marked as needed until she picks one). */
  formatUnread: boolean;
  awareness: string;
  /** Every other column the screenshot had, read-only. */
  columns: Record<string, string>;
  reference: ChosenReference | null;
  /** One quiet sentence under the row (e.g. a reference cleared by a format change). */
  notice: string | null;
}

let keySeq = 0;
export function newTaskKey(): string {
  keySeq += 1;
  return `t${Date.now().toString(36)}${keySeq}`;
}

export function blankTask(): DraftTask {
  return {
    key: newTaskKey(),
    name: '',
    product: '',
    angle: '',
    medium: '',
    formatId: null,
    formatUnread: false,
    awareness: '',
    columns: {},
    reference: null,
    notice: null,
  };
}

/** A task the engine read → a row of the table. The ad type joins the other columns. */
export function taskFromIntake(t: IntakeTask): DraftTask {
  const columns: Record<string, string> = {};
  if (t.adType && t.adType.trim()) columns['Ad type'] = t.adType.trim();
  for (const [k, v] of Object.entries(t.columns ?? {})) {
    if (typeof v === 'string' && v.trim()) columns[k] = v.trim();
  }
  const formatId = isAdFormatId(t.formatId) ? t.formatId : null;
  const aw = (t.awareness ?? '').trim().toLowerCase();
  return {
    key: newTaskKey(),
    name: (t.name ?? '').trim(),
    product: normaliseProduct(t.product),
    angle: (t.angle ?? '').trim(),
    medium: (t.medium ?? '').trim(),
    formatId,
    formatUnread: formatId === null,
    awareness: AWARENESS_OPTIONS.some((o) => o.id === aw) ? aw : '',
    columns,
    reference: null,
    notice: null,
  };
}

/** The format a chosen reference belongs to. */
export function referenceFormat(ref: ChosenReference): AdFormatId {
  return ref.formatId;
}

/** How a chosen reference is named in the table's cell. */
export function referenceTitle(ref: ChosenReference): string {
  switch (ref.kind) {
    case 'library':
      return [ref.brand, ref.label].filter(Boolean).join(' · ') || 'Library reference';
    case 'disk':
      return ref.title || 'Reference on this computer';
    case 'upload':
      return ref.file.name || 'Uploaded video';
  }
}

export function referenceSourceWords(ref: ChosenReference): string {
  switch (ref.kind) {
    case 'library':
      return ref.video === 'file' ? 'From your library, your video file' : 'From your library';
    case 'disk':
      return 'On this computer';
    case 'upload':
      return 'Uploaded video';
  }
}

/** Why a task name cannot be used, or null. `others` are the other tasks' names. */
export function nameProblem(name: string, others: readonly string[]): string | null {
  const n = name.trim();
  if (!n) return 'needs a name';
  if (n.length > 120) return 'has a name over 120 characters';
  if (/[/\\]/.test(n) || Array.from(n).some((ch) => ch.charCodeAt(0) < 32)) return 'has a slash in its name';
  if (n.startsWith('.') || n.includes('..')) return 'has a name that starts with a dot or holds two dots in a row';
  if (others.some((o) => o.trim() === n)) return 'has the same name as another task';
  return null;
}

/** The most tasks one batch takes. */
export const MAX_TASKS = 30;

/** Why "Write the briefs" is off, or null when every task is ready. */
export function writeBlocker(tasks: readonly DraftTask[]): string | null {
  if (tasks.length === 0) return 'Add a task first.';
  if (tasks.length > MAX_TASKS) return `A batch takes ${MAX_TASKS} tasks at most.`;
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    const label = t.name.trim() || `Task ${i + 1}`;
    const others = tasks.filter((_, j) => j !== i).map((o) => o.name);
    const p = nameProblem(t.name, others);
    if (p) return `${label} ${p}.`;
    if (!t.formatId) return `${label} needs an ad format.`;
  }
  return null;
}

// ─── Batches ────────────────────────────────────────────────────────────────

/** A task's stage, in her words. */
export const STAGE_WORDS: Record<TaskStatus, string> = {
  queued: 'Waiting',
  reference: 'Reading the reference',
  planning: 'Planning',
  writing: 'Writing',
  reviewing: 'Checking',
  delivered: 'Done',
  question: 'Needs your answer',
  failed: 'Stopped',
};

export type StageTone = 'wait' | 'work' | 'ok' | 'ask' | 'bad';

export function stageTone(status: TaskStatus): StageTone {
  switch (status) {
    case 'queued':
      return 'wait';
    case 'delivered':
      return 'ok';
    case 'question':
      return 'ask';
    case 'failed':
      return 'bad';
    default:
      return 'work';
  }
}

/** The steps a task goes through, in order (for the small progress marks). */
export const STAGE_ORDER: readonly TaskStatus[] = ['queued', 'reference', 'planning', 'writing', 'reviewing', 'delivered'];

/** The batch is still running or waiting for her. */
export function batchIsLive(status: BatchStatus | null | undefined): boolean {
  return status === 'running' || status === 'waiting';
}

export function batchStatusWords(status: BatchStatus): string {
  switch (status) {
    case 'running':
      return 'Working';
    case 'waiting':
      return 'Waiting for your answer';
    case 'done':
      return 'Finished';
    case 'cancelled':
      return 'Stopped';
    case 'failed':
      return 'Did not finish';
    default:
      return String(status);
  }
}

/** "3 done · 1 needs your answer · 2 working". */
export function taskCountWords(tasks: readonly BatchTaskState[]): string {
  const done = tasks.filter((t) => t.status === 'delivered').length;
  const ask = tasks.filter((t) => t.status === 'question').length;
  const failed = tasks.filter((t) => t.status === 'failed').length;
  const waiting = tasks.filter((t) => t.status === 'queued').length;
  const working = tasks.length - done - ask - failed - waiting;
  const parts: string[] = [];
  if (done) parts.push(`${done} done`);
  if (ask) parts.push(`${ask} ${ask === 1 ? 'needs' : 'need'} your answer`);
  if (working) parts.push(`${working} working`);
  if (waiting) parts.push(`${waiting} waiting`);
  if (failed) parts.push(`${failed} stopped`);
  return parts.join(' · ');
}

/** "3 tasks · 2 done". */
export function batchLine(b: BatchSummary): string {
  const n = b.tasks.length;
  const counts = taskCountWords(b.tasks);
  return `${n} ${n === 1 ? 'task' : 'tasks'}${counts ? ` · ${counts}` : ''}`;
}

// ─── Small words ────────────────────────────────────────────────────────────

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Seconds → "1:42". */
export function runtimeText(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '';
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "Mon 14 Dec, 16:05". */
export function shortDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return `${day}, ${time}`;
}

export function formatWords(id: AdFormatId | null | undefined): string {
  return id && isAdFormatId(id) ? AD_FORMAT_LABELS[id] : '';
}

/** A column key as read ("ad_type", "adType") → words ("Ad type"). */
export function columnLabel(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

/** File size in words ("12 MB"). */
export function sizeWords(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
