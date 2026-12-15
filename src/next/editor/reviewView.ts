/**
 * Where each review suggestion shows on the page, for the brief as it is
 * now: under its row, between two rows (a row to add), or with the review's
 * header when it concerns a place outside the table. Plus the filter, the
 * markers beside script lines, and what is left to do.
 *
 * Pure: no React, no browser APIs.
 */

import type { Brief, BriefRow, ReviewSuggestion } from '../engine/engineTypes';
import type { SuggestionMode } from './editorFormat';
import { suggestionAnchor, suggestionMode } from './editorFormat';

export type RankFilter = 'all' | 1 | 2 | 3;

export interface SuggestionFilter {
  rank: RankFilter;
  openOnly: boolean;
}

export interface PlacedSuggestion {
  s: ReviewSuggestion;
  mode: SuggestionMode;
}

export interface ReviewPlacement {
  /** Cards under a row, keyed by row id. */
  under: Map<string, PlacedSuggestion[]>;
  /** Rows to add, keyed by the row they go after. */
  after: Map<string, PlacedSuggestion[]>;
  /** About a place outside the table, or a row that is gone. */
  outside: PlacedSuggestion[];
  /** Per row: the highest open rank and how many open suggestions touch it (for the script's markers). */
  markers: Map<string, { rank: 1 | 2 | 3; open: number }>;
  /** Rows an open suggestion would remove. */
  removing: Set<string>;
  /** Open suggestions, all ranks (what is left). */
  open: number;
  total: number;
  /** Shown after the filter. */
  shown: number;
}

export function passes(s: ReviewSuggestion, f: SuggestionFilter): boolean {
  if (f.rank !== 'all' && s.rank !== f.rank) return false;
  if (f.openOnly && s.state !== 'open') return false;
  return true;
}

export function placeSuggestions(brief: Brief, suggestions: readonly ReviewSuggestion[], filter: SuggestionFilter): ReviewPlacement {
  const rows = new Map<string, BriefRow>(brief.rows.map((r) => [r.id, r]));
  const out: ReviewPlacement = {
    under: new Map(),
    after: new Map(),
    outside: [],
    markers: new Map(),
    removing: new Set(),
    open: 0,
    total: suggestions.length,
    shown: 0,
  };
  for (const s of suggestions) {
    if (s.state === 'open') out.open += 1;
    const mode = suggestionMode(s, rows);
    const anchor = suggestionAnchor(s);
    if (s.state === 'open' && anchor && rows.has(anchor)) {
      const m = out.markers.get(anchor);
      out.markers.set(anchor, { rank: m ? (Math.min(m.rank, s.rank) as 1 | 2 | 3) : s.rank, open: (m?.open ?? 0) + 1 });
      if (s.kind === 'remove-row' && mode === 'accept') out.removing.add(anchor);
    }
    if (!passes(s, filter)) continue;
    out.shown += 1;
    const placed = { s, mode };
    if (mode === 'outside' || !anchor) out.outside.push(placed);
    else {
      const map = s.kind === 'add-row' ? out.after : out.under;
      const list = map.get(anchor);
      if (list) list.push(placed);
      else map.set(anchor, [placed]);
    }
  }
  return out;
}

/** The rank-1 findings, one per group: what the head of marketing would say first. */
export function firstThings(suggestions: readonly ReviewSuggestion[]): ReviewSuggestion[] {
  const seen = new Set<string>();
  const out: ReviewSuggestion[] = [];
  for (const s of suggestions) {
    if (s.rank !== 1) continue;
    const key = s.group || s.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}
