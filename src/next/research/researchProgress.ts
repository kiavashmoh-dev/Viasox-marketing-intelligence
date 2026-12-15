/**
 * Daily Ad Research Agent: what the running turn has done so far, for the
 * working card (brands searched, ads read, brands without a script). Pure:
 * each function returns a new object. Only facts the tool calls and their
 * answers show; whether a brand ends up skipped is the agent's decision,
 * which it explains in its notes.
 */

import type { ResearchAd, ResearchProgress } from './researchTypes';

export const NO_PROGRESS: ResearchProgress = { brandsSearched: [], adsRead: [], noScript: [], settled: [] };

/** search_ads looks inside one brand with these; otherwise it looks for words. */
const BRAND_SEARCHES = new Set<unknown>(['brand', 'domain', 'website', 'url', 'url_contains']);

/** TrendTrack's own minimum for a script: anything shorter is a caption. */
const SCRIPT_MIN_CHARS = 100;

/** The brand a search_ads call is about, as the agent typed it (a name or a
 *  website), or null for a search by words. */
export function searchedBrand(input: Record<string, unknown>): string | null {
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  return query && BRAND_SEARCHES.has(input.search_in) ? query : null;
}

const add = (list: string[], item: string): string[] => (list.includes(item) ? list : [...list, item]);

export function brandSearched(p: ResearchProgress, brand: string): ResearchProgress {
  return { ...p, brandsSearched: add(p.brandsSearched, brand) };
}

/** The brand has a script or a reference: it is not listed as without one. */
export function brandSettled(p: ResearchProgress, brand: string): ResearchProgress {
  return { ...p, settled: add(p.settled, brand), noScript: p.noScript.filter((b) => b !== brand) };
}

export function adRead(p: ResearchProgress, ad: ResearchAd, brand: string): ResearchProgress {
  const next = { ...p, adsRead: add(p.adsRead, ad.key) };
  if ((ad.transcript ?? '').length >= SCRIPT_MIN_CHARS) return brandSettled(next, brand);
  // An image has no script to miss.
  if (ad.mediaType !== 'video' || p.settled.includes(brand)) return next;
  return { ...next, noScript: add(p.noScript, brand) };
}
