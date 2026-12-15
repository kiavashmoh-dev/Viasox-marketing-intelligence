/**
 * Reference Library: search, filters and the saved date. Pure helpers, kept
 * out of the .tsx files (react-refresh).
 */

import type { LibraryEntry } from '../researchTypes';
import { AD_FORMATS, adFormatLabel } from '../../core/adFormats';
import type { AdFormatId } from '../../core/adFormats';
import { entryAdFormat } from '../referenceFormats';
import { productLabel, referenceBrand, referenceLabel } from './adResearchFormat';

export type LibraryFilterField = 'brand' | 'product' | 'framework' | 'format';

export type LibraryFilters = Record<LibraryFilterField, string>;

export const NO_FILTERS: LibraryFilters = { brand: '', product: '', framework: '', format: '' };

export const FILTER_FIELDS: { field: LibraryFilterField; label: string; all: string }[] = [
  { field: 'brand', label: 'Brand', all: 'All brands' },
  { field: 'product', label: 'Product', all: 'All products' },
  { field: 'framework', label: 'Framework', all: 'All frameworks' },
  // The breakdown's own words, not the ad-format tag. With nothing chosen the
  // dropdown reads its label, so the two format filters are not confused.
  { field: 'format', label: 'Format, as described', all: 'Format, as described' },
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
    adFormatLabel(entryAdFormat(entry)),
    entry.note,
  ]
    .filter((s): s is string => typeof s === 'string')
    .join('\n')
    .toLowerCase();
}

// ─── Ad format (the tag) ────────────────────────────────────────────────────

/** The Ad format filter: '' = all, UNTAGGED = no format yet, else a preset id. */
export type AdFormatFilter = '' | typeof UNTAGGED | AdFormatId;

export const UNTAGGED = 'none';

export const AD_FORMAT_FILTER_LABEL = 'Ad format';

export interface AdFormatFilterOption {
  value: AdFormatFilter;
  label: string;
  count: number;
}

/** The Ad format filter's options (after "All"): each preset with at least
 *  one tagged reference, in preset order, then "No format yet" when some
 *  have no tag. A selected option with no references left stays listed. */
export function adFormatFilterOptions(entries: LibraryEntry[], selected: AdFormatFilter): AdFormatFilterOption[] {
  const counts = new Map<AdFormatFilter, number>();
  for (const e of entries) {
    const v: AdFormatFilter = entryAdFormat(e) ?? UNTAGGED;
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const options: AdFormatFilterOption[] = [];
  for (const f of AD_FORMATS) {
    const count = counts.get(f.id) ?? 0;
    if (count > 0 || selected === f.id) options.push({ value: f.id, label: f.label, count });
  }
  const untagged = counts.get(UNTAGGED) ?? 0;
  if (untagged > 0 || selected === UNTAGGED) options.push({ value: UNTAGGED, label: 'No format yet', count: untagged });
  return options;
}

/** Whether an entry passes the Ad format filter. */
export function matchesAdFormat(entry: LibraryEntry, adFormat: AdFormatFilter): boolean {
  if (adFormat === '') return true;
  const tag = entryAdFormat(entry);
  return adFormat === UNTAGGED ? tag === null : tag === adFormat;
}

/** Every word of the search must appear somewhere in the entry, every set
 *  filter must match exactly, and the entry must pass the Ad format filter. */
export function filterEntries(
  entries: LibraryEntry[],
  query: string,
  filters: LibraryFilters,
  adFormat: AdFormatFilter = '',
): LibraryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const set = FILTER_FIELDS.filter(({ field }) => filters[field]);
  return entries.filter((e) => {
    if (!matchesAdFormat(e, adFormat)) return false;
    for (const { field } of set) if (entryValue(e, field) !== filters[field]) return false;
    if (words.length === 0) return true;
    const text = haystack(e);
    return words.every((w) => text.includes(w));
  });
}

export function hasActiveFilters(query: string, filters: LibraryFilters, adFormat: AdFormatFilter = ''): boolean {
  return query.trim() !== '' || adFormat !== '' || FILTER_FIELDS.some(({ field }) => filters[field] !== '');
}

/** A plain date, for example "December 10, 2026". */
export function savedDate(ms: number): string {
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}
