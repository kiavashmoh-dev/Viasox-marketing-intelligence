/**
 * Review: pure helpers (no React, no browser APIs). The depth choice and its
 * words, dates and durations in words, the brief list's search, the .docx
 * check, and merging the review's progress lines as they are read again.
 */

import { adFormatLabel } from '../core/adFormats';
import type { BriefSummary, ReviewStatus } from '../engine/engineTypes';

// ─── Depth ──────────────────────────────────────────────────────────────────

/** The engine's names for the two depths. */
export type ReviewDepth = 'default' | 'deep';

export const DEPTHS: readonly { id: ReviewDepth; name: string; line: string }[] = [
  { id: 'default', name: 'Standard', line: 'The premise, every row, the hooks.' },
  { id: 'deep', name: 'Deep', line: 'Also every single point of past feedback, about three times as long.' },
];

export function depthName(depth: ReviewDepth | null | undefined): string {
  return depth === 'deep' ? 'Deep' : 'Standard';
}

// ─── Words ──────────────────────────────────────────────────────────────────

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "Drama · EasyStretch" (either part may be missing). */
export function briefKind(b: Pick<BriefSummary, 'formatId' | 'product'>): string {
  return [adFormatLabel(b.formatId), b.product?.trim()].filter(Boolean).join(' · ');
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** When a brief last changed: "today, 16:05", "yesterday, 09:10", "Mon 7 Dec", "7 Dec 2025". */
export function changedWords(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (sameDay(d, now)) return `today, ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return `yesterday, ${time}`;
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  }
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** How long something has run: "under a minute", "4 min", "1 h 05 min". */
export function elapsedWords(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return 'under a minute';
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
}

/** Newest change first; briefs with no date last. */
export function byNewest(a: BriefSummary, b: BriefSummary): number {
  return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
}

/** The brief list's search: every word must appear in the name, format or product. */
export function matchesQuery(b: BriefSummary, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = `${b.name} ${adFormatLabel(b.formatId)} ${b.product ?? ''}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

// ─── Upload ─────────────────────────────────────────────────────────────────

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const MAX_DOCX_BYTES = 30 * 1024 * 1024;

/** True for a Word document (.docx), by its name or its type. */
export function isDocx(file: { name: string; type: string }): boolean {
  return /\.docx$/i.test(file.name) || file.type === DOCX_TYPE;
}

/** A dropped file that will not do, in a sentence; null when it will. */
export function docxProblem(file: { name: string; type: string; size: number }): string | null {
  if (/\.doc$/i.test(file.name)) {
    return 'That is an older Word file. Open it in Word, save it again as a Word document, then drop it here.';
  }
  if (!isDocx(file)) return 'That is not a Word document. Drop the brief as a Word document.';
  if (file.size > MAX_DOCX_BYTES) return 'That document is over 30 MB. Save it again without the pictures, then try again.';
  if (file.size === 0) return 'That document is empty.';
  return null;
}

// ─── Progress ───────────────────────────────────────────────────────────────

/**
 * The engine sends the last few progress lines each time it is asked.
 * Adds the new ones to what is already shown: the longest end of `shown`
 * that `latest` starts with is the overlap; the rest of `latest` is new.
 * With no overlap, everything in `latest` is new.
 */
export function mergeLines(shown: readonly string[], latest: readonly string[]): string[] {
  if (shown.length === 0) return [...latest];
  if (latest.length === 0) return [...shown];
  const max = Math.min(shown.length, latest.length);
  for (let k = max; k > 0; k--) {
    let same = true;
    for (let i = 0; i < k; i++) {
      if (shown[shown.length - k + i] !== latest[i]) {
        same = false;
        break;
      }
    }
    if (same) return [...shown, ...latest.slice(k)];
  }
  // No overlap: more lines came since the last read than the engine sends at once.
  return [...shown, ...latest];
}

export function statusIsLive(status: ReviewStatus | null | undefined): boolean {
  return status === 'running';
}

/** What a review that has stopped means, in a sentence. */
export function stoppedWords(status: ReviewStatus | null | undefined): string {
  if (status === 'cancelled') return 'The review was stopped before it finished.';
  if (status === 'failed') return 'The review did not finish.';
  if (status === 'done') return 'The review is done.';
  return 'The review stopped.';
}
