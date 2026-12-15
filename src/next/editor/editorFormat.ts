/**
 * The editor page's pure helpers: how the written script is laid out from
 * the engine's script lines, what a row and a suggestion are called on
 * screen, whether a suggestion can still be applied as written, and a word
 * diff for showing a change.
 *
 * Pure: no React, no browser APIs. Nothing here keeps a copy of a line: every
 * function reads the brief the engine last returned.
 */

import { adFormatLabel } from '../core/adFormats';
import type { Brief, BriefRow, ReviewSuggestion, RowField, SuggestionKind } from '../engine/engineTypes';

// ─── Rows ───────────────────────────────────────────────────────────────────

/** The label's key: "BODY 4 — the arch band" → "BODY 4"; "S01 · 03" stays. */
export function labelKey(label: string): string {
  const key = label.split(/\s+[—–-]\s+/)[0] ?? label;
  return key.trim() || label.trim();
}

/** The words after the key: "BODY 4 — the arch band" → "the arch band". */
export function labelNote(label: string): string {
  const m = /\s+[—–-]\s+(.*)$/.exec(label);
  return m ? m[1].trim() : '';
}

/** A row shown as a full-width band: a scene heading, or a section heading row
 *  (kind 'other' with no cells). An empty beat or body row stays a normal row,
 *  so she can type into it. */
export function isBandRow(row: BriefRow): boolean {
  if (row.kind === 'scene') return true;
  return row.kind === 'other' && !row.shot.trim() && !row.line.trim() && !row.overlay.trim();
}

export function isDrama(brief: Brief): boolean {
  return brief.formatId === 'ai-drama' || brief.rows.some((r) => r.kind === 'beat');
}

/** "Editing · Ankle Compression Socks" */
export function formatAndProduct(brief: Brief): string {
  const parts = [adFormatLabel(brief.formatId), brief.product.replace(/^Viasox\s+/i, '')].filter(Boolean);
  return parts.join(' · ');
}

export const FIELD_WORDS: Record<RowField, string> = {
  label: 'label',
  shot: 'visual',
  line: 'script line',
  overlay: 'on-screen text',
};

/** Seconds → "6:58". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

/** Row id → index, for the brief on screen. */
export function rowIndex(brief: Brief): Map<string, number> {
  const m = new Map<string, number>();
  brief.rows.forEach((r, i) => m.set(r.id, i));
  return m;
}

/** The rows whose cells differ between two versions of a brief, plus new rows. */
export function changedRowIds(before: Brief | null, after: Brief): string[] {
  if (!before) return [];
  const old = new Map(before.rows.map((r) => [r.id, r]));
  const out: string[] = [];
  for (const r of after.rows) {
    const o = old.get(r.id);
    if (!o || o.shot !== r.shot || o.line !== r.line || o.overlay !== r.overlay || o.label !== r.label) out.push(r.id);
  }
  return out;
}

// ─── The written script ─────────────────────────────────────────────────────

/** A speaker's line: "DIANE: What?" → {speaker:'DIANE', text:'What?'}. */
export function splitSpeaker(text: string): { speaker: string | null; text: string } {
  const m = /^([A-Z][A-Z0-9 .'’()-]{0,40}?)\s*(\([^)]*\))?\s*:\s+([\s\S]*)$/.exec(text.trim());
  if (!m || m[1].length < 2) return { speaker: null, text };
  const speaker = m[2] ? `${m[1].trim()} ${m[2]}` : m[1].trim();
  return { speaker, text: m[3] };
}

const KIND_HEADING: Partial<Record<BriefRow['kind'], string>> = {
  body: 'Body',
  offer: 'Offer',
  cta: 'Call to action',
};

/** One line of the written script, with what to show before it. */
export interface ScriptItem {
  rowId: string;
  /** The text as the engine gives it. */
  text: string;
  row: BriefRow;
  /** A heading that starts here: a scene (drama) or a section (other formats). */
  heading: string | null;
  /** A speaker's name, for a drama line. */
  speaker: string | null;
  /** The line without the speaker's name. */
  spoken: string;
}

/**
 * The written script, in the engine's order. Each item names its row; the
 * text is the engine's. A drama gets the scene heading where a scene begins;
 * other formats get "Hook 1", "Body", "Offer", "Call to action" where the
 * kind changes.
 */
export function scriptLayout(brief: Brief): ScriptItem[] {
  const index = rowIndex(brief);
  const drama = isDrama(brief);
  const items: ScriptItem[] = [];
  let lastHeading: string | null = null;
  let lastScene = -1;
  for (const line of brief.script) {
    const at = index.get(line.rowId);
    if (at === undefined) continue;
    const row = brief.rows[at];
    let heading: string | null = null;
    if (drama) {
      let scene = -1;
      for (let i = at; i >= 0; i--) {
        if (brief.rows[i].kind === 'scene') {
          scene = i;
          break;
        }
      }
      if (scene !== -1 && scene !== lastScene) heading = brief.rows[scene].label;
      lastScene = scene;
    } else {
      const h = row.kind === 'hook' ? titleCase(labelKey(row.label)) : (KIND_HEADING[row.kind] ?? null);
      // A heading that only repeats the line's own row name ("HOOK 1", "OFFER") is left out.
      if (h && h !== lastHeading && h.toLowerCase() !== labelKey(row.label).toLowerCase()) heading = h;
      if (h) lastHeading = h;
    }
    const { speaker, text } = drama ? splitSpeaker(line.text) : { speaker: null, text: line.text };
    items.push({ rowId: line.rowId, text: line.text, row, heading, speaker, spoken: text });
  }
  return items;
}

function titleCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

// ─── Suggestions ────────────────────────────────────────────────────────────

export const RANK_WORDS: Record<1 | 2 | 3, string> = {
  1: 'Would send it back',
  2: 'Fix',
  3: 'Polish',
};

/** Who said it before, in plain words (roles, never names). */
export function sourceWords(source: string): string {
  const s = source.trim().toLowerCase();
  if (s === 'cmo' || s === 'head of marketing') return 'Said before by the head of marketing';
  if (s === 'strategist') return 'Said before by the strategist';
  if (s === 'reviewer') return 'Said before by the reviewer';
  if (s === 'review agent') return 'Said before in an earlier review';
  if (s === 'first questions') return 'From the first questions';
  if (s === 'new') return 'New: not said before';
  return source ? `From ${source}` : '';
}

const KIND_FIELD: Partial<Record<SuggestionKind, RowField>> = {
  'change-line': 'line',
  'change-visual': 'shot',
  'change-overlay': 'overlay',
};

export function suggestionField(s: ReviewSuggestion): RowField {
  return s.field ?? KIND_FIELD[s.kind] ?? 'line';
}

export const KIND_WORDS: Record<SuggestionKind, string> = {
  'change-line': 'Change the line',
  'change-visual': 'Change the visual',
  'change-overlay': 'Change the on-screen text',
  'add-row': 'Add a row',
  'remove-row': 'Remove the row',
  instruction: 'Rewrite',
};

/** Quotes, dashes and spaces made the same, for "are these words still in the row". */
export function normaliseWords(s: string): string {
  return s
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * What she can do with a suggestion on the brief as it is now:
 * - 'accept': the proposed words can be applied as they are;
 * - 'write': it has no exact words; the engine writes it;
 * - 'advice': its words are no longer in the row (already edited): no Accept;
 * - 'outside': it concerns a place outside the table (or a row that is gone).
 */
export type SuggestionMode = 'accept' | 'write' | 'advice' | 'outside';

export function suggestionAnchor(s: ReviewSuggestion): string | null {
  return s.kind === 'add-row' ? (s.afterRowId ?? s.rowId ?? null) : (s.rowId ?? null);
}

export function suggestionMode(s: ReviewSuggestion, rows: ReadonlyMap<string, BriefRow>): SuggestionMode {
  const anchor = suggestionAnchor(s);
  if (!anchor || !rows.has(anchor)) return 'outside';
  if (s.kind === 'add-row') return s.proposed != null && s.applicable !== false ? 'accept' : 'write';
  if (s.kind === 'instruction') return 'write';
  const row = rows.get(anchor)!;
  if (s.kind === 'remove-row') {
    if (s.current.trim() && !normaliseWords(row[suggestionField(s)]).includes(normaliseWords(s.current))) return 'advice';
    return s.applicable === false ? 'advice' : 'accept';
  }
  if (s.proposed == null) return 'write';
  if (s.applicable === false) return 'advice';
  if (s.current.trim() && !normaliseWords(row[suggestionField(s)]).includes(normaliseWords(s.current))) return 'advice';
  return 'accept';
}

// ─── Word diff ──────────────────────────────────────────────────────────────

export interface DiffPart {
  type: 'same' | 'del' | 'add';
  text: string;
}

/** A word-level diff of two texts (longest common subsequence on words and spaces). */
export function wordDiff(before: string, after: string): DiffPart[] {
  const a = before.split(/(\s+)/).filter((t) => t !== '');
  const b = after.split(/(\s+)/).filter((t) => t !== '');
  // Very long cells: show the whole cells as removed and added.
  if (a.length * b.length > 250_000) {
    return [
      ...(before ? [{ type: 'del' as const, text: before }] : []),
      ...(after ? [{ type: 'add' as const, text: after }] : []),
    ];
  }
  const n = a.length;
  const m = b.length;
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffPart[] = [];
  const push = (type: DiffPart['type'], text: string) => {
    const last = out[out.length - 1];
    if (last && last.type === type) last.text += text;
    else out.push({ type, text });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push('same', a[i]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) push('del', a[i++]);
    else push('add', b[j++]);
  }
  while (i < n) push('del', a[i++]);
  while (j < m) push('add', b[j++]);
  return out;
}
