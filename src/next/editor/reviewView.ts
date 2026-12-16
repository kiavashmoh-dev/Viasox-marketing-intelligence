/**
 * Where each review suggestion shows on the page, for the brief as it is
 * now: under its row, between two rows (a row to add), or with the review's
 * header when it concerns a place outside the table (a change-place card, or
 * a row that is gone). Plus the filter, the markers beside script lines, and
 * what is left to do.
 *
 * Pure: no React, no browser APIs.
 */

import type { Brief, BriefRow, ReviewSuggestion } from '../engine/engineTypes';
import type { SuggestionMode } from './editorFormat';
import { FIELD_WORDS, labelKey, suggestionAnchor, suggestionField, suggestionMode } from './editorFormat';

export type RankFilter = 'all' | 1 | 2 | 3;

export interface SuggestionFilter {
  rank: RankFilter;
  openOnly: boolean;
  /** Leave out the open ones the supervisor does not recommend (their cards are folded otherwise). */
  hideNotRecommended?: boolean;
}

export interface PlacedSuggestion {
  s: ReviewSuggestion;
  mode: SuggestionMode;
}

/**
 * A set: suggestions the review sent under one group (one finding whose fix
 * spans several rows, e.g. a line that moves, reworded, into another row).
 * Only groups of two or more are sets.
 */
export interface SuggestionSet {
  key: string;
  /** Every member, in the order the cards show (the table's row order; places outside the table first). */
  members: ReviewSuggestion[];
  /** Where each member is, in the same order: "S02 · 31". */
  names: string[];
  /** The card that carries "Accept the set": the first open one shown after the filter (folded cards show no buttons). */
  firstShownId: string | null;
  /** Open members that can be applied as written now. */
  acceptable: number;
  /** Open members outside the table that the engine carries out one by one ("Apply it"), after the others. */
  engine: number;
  /** Open members. */
  open: number;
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
  /** Open suggestions the supervisor does not recommend (all ranks, before the filter). */
  notRecommended: number;
  /** Sets of two or more suggestions, keyed by setKey(). */
  sets: Map<string, SuggestionSet>;
}

/** The set a suggestion belongs to (its group; a suggestion without one is alone). */
export function setKey(s: ReviewSuggestion): string {
  return s.group?.trim() ? `g:${s.group.trim()}` : `s:${s.id}`;
}

/** Where a suggestion sits on the page, for ordering: -1 outside the table, else its row's index. */
function placeIndex(s: ReviewSuggestion, index: ReadonlyMap<string, number>): number {
  const anchor = suggestionAnchor(s);
  return anchor !== null && index.has(anchor) ? index.get(anchor)! : -1;
}

function placeName(s: ReviewSuggestion, rows: ReadonlyMap<string, BriefRow>): string {
  const anchor = suggestionAnchor(s);
  const row = anchor ? rows.get(anchor) : undefined;
  if (s.kind === 'add-row') return `new after ${row ? labelKey(row.label) : (s.afterRow ?? 'a row')}`;
  if (s.kind === 'change-place') return s.row?.trim() || 'outside the table';
  return row ? labelKey(row.label) : s.row ? labelKey(s.row) : 'outside the table';
}

/**
 * The order to accept a set's members in, for the brief as it is now:
 * changes to a row's words first (they never renumber rows), then rows to add
 * and rows to remove from the bottom of the table up, so no change moves a row
 * another member still has to find (at the same row, its new row below goes in
 * before the row is removed). Members are found by row id, never by label.
 */
export function setApplyOrder(brief: Brief, members: readonly ReviewSuggestion[]): ReviewSuggestion[] {
  const index = new Map(brief.rows.map((r, i) => [r.id, i] as const));
  const edits = members.filter((s) => s.kind !== 'add-row' && s.kind !== 'remove-row');
  const structure = members.filter((s) => s.kind === 'add-row' || s.kind === 'remove-row');
  const byPlace = (a: ReviewSuggestion, b: ReviewSuggestion) => placeIndex(a, index) - placeIndex(b, index);
  structure.sort((a, b) => {
    const d = placeIndex(b, index) - placeIndex(a, index);
    if (d !== 0) return d;
    return (a.kind === 'add-row' ? 0 : 1) - (b.kind === 'add-row' ? 0 : 1);
  });
  return [...[...edits].sort(byPlace), ...structure];
}

/** A set's member the engine carries out after the set's ready ones: open, outside the table, not one the
 *  engine already found nothing to change for. */
export function setEngineMember(s: ReviewSuggestion, rows: ReadonlyMap<string, BriefRow>): boolean {
  return s.state === 'open' && !s.nothingToChange && suggestionMode(s, rows) === 'outside';
}

export function passes(s: ReviewSuggestion, f: SuggestionFilter): boolean {
  if (f.rank !== 'all' && s.rank !== f.rank) return false;
  if (f.openOnly && s.state !== 'open') return false;
  if (f.hideNotRecommended && s.state === 'open' && s.supervisor?.stamp === 'not-recommended') return false;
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
    notRecommended: 0,
    sets: new Map(),
  };
  const index = new Map(brief.rows.map((r, i) => [r.id, i] as const));
  const groups = new Map<string, ReviewSuggestion[]>();
  for (const s of suggestions) {
    const k = setKey(s);
    const g = groups.get(k);
    if (g) g.push(s);
    else groups.set(k, [s]);
  }
  for (const [k, members] of groups) {
    if (members.length < 2) continue;
    const ordered = [...members].sort((a, b) => placeIndex(a, index) - placeIndex(b, index));
    const shown = ordered.filter((s) => passes(s, filter));
    const open = ordered.filter((s) => s.state === 'open');
    const bare = ordered.map((s) => placeName(s, rows));
    // One row named twice (its line and its visual): say which cell.
    const names = bare.map((n, i) =>
      bare.indexOf(n) !== bare.lastIndexOf(n) && ordered[i].kind.startsWith('change-') ? `${n} ${FIELD_WORDS[suggestionField(ordered[i])]}` : n,
    );
    out.sets.set(k, {
      key: k,
      members: ordered,
      names,
      firstShownId: shown.find((s) => s.state === 'open')?.id ?? null,
      acceptable: open.filter((s) => suggestionMode(s, rows) === 'accept').length,
      engine: open.filter((s) => setEngineMember(s, rows)).length,
      open: open.length,
    });
  }
  for (const s of suggestions) {
    if (s.state === 'open') out.open += 1;
    if (s.state === 'open' && s.supervisor?.stamp === 'not-recommended') out.notRecommended += 1;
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
