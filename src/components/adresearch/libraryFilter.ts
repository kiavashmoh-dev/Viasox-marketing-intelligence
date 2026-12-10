/**
 * Reference Library: search, filters and the saved date. Pure helpers, kept
 * out of the .tsx files (react-refresh).
 */

import type { LibraryEntry } from '../../research/researchTypes';
import { productLabel, referenceBrand, referenceLabel } from './adResearchFormat';

export type LibraryFilterField = 'brand' | 'product' | 'framework' | 'format';

export type LibraryFilters = Record<LibraryFilterField, string>;

export const NO_FILTERS: LibraryFilters = { brand: '', product: '', framework: '', format: '' };

export const FILTER_FIELDS: { field: LibraryFilterField; label: string; all: string }[] = [
  { field: 'brand', label: 'Brand', all: 'All brands' },
  { field: 'product', label: 'Product', all: 'All products' },
  { field: 'framework', label: 'Framework', all: 'All frameworks' },
  { field: 'format', label: 'Format', all: 'All formats' },
];

/** The value an entry has for a filter field (trimmed). */
export function entryValue(entry: LibraryEntry, field: LibraryFilterField): string {
  const b = entry.breakdown;
  switch (field) {
    case 'brand':
      return referenceBrand(b, entry.ad).trim();
    case 'product':
      return (b.ourProduct ?? '').trim();
    case 'framework':
      return (b.framework ?? '').trim();
    case 'format':
      return (b.format ?? '').trim();
  }
}

/** How a filter value reads in its dropdown. */
export function optionLabel(field: LibraryFilterField, value: string): string {
  return field === 'product' ? productLabel(value) : value;
}

/** The options of one filter, built from the entries present. A selected
 *  value no entry has any more stays in the list so the dropdown still
 *  shows it. */
export function filterOptions(entries: LibraryEntry[], field: LibraryFilterField, selected: string): string[] {
  const set = new Set<string>();
  for (const e of entries) {
    const v = entryValue(e, field);
    if (v) set.add(v);
  }
  if (selected) set.add(selected);
  return [...set].sort((a, b) => optionLabel(field, a).localeCompare(optionLabel(field, b), undefined, { sensitivity: 'base' }));
}

function haystack(entry: LibraryEntry): string {
  const b = entry.breakdown;
  return [
    referenceBrand(b, entry.ad),
    referenceLabel(b),
    b.market,
    b.angle,
    b.persona,
    b.framework,
    b.format,
    b.theirHypothesis,
    b.ourHypothesis,
    b.adName,
    entry.note,
  ]
    .filter((s): s is string => typeof s === 'string')
    .join('\n')
    .toLowerCase();
}

/** Every word of the search must appear somewhere in the entry, and every
 *  set filter must match exactly. */
export function filterEntries(entries: LibraryEntry[], query: string, filters: LibraryFilters): LibraryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const set = FILTER_FIELDS.filter(({ field }) => filters[field]);
  return entries.filter((e) => {
    for (const { field } of set) if (entryValue(e, field) !== filters[field]) return false;
    if (words.length === 0) return true;
    const text = haystack(e);
    return words.every((w) => text.includes(w));
  });
}

export function hasActiveFilters(query: string, filters: LibraryFilters): boolean {
  return query.trim() !== '' || FILTER_FIELDS.some(({ field }) => filters[field] !== '');
}

/** A plain date, for example "December 10, 2026". */
export function savedDate(ms: number): string {
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}
