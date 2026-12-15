/**
 * Reference Library: the references confirmed as Keeping in the Daily Ad
 * Research Agent. Spec: docs/superpowers/specs/2026-12-10-daily-ad-research-agent.md
 * ("Version 2": Reference Library module).
 *
 * Read from IndexedDB through researchStore.listLibrary() when the module
 * opens and again after every change. Newest first, a text search, an Ad
 * format filter on the format tags, filters for brand, product, framework
 * and the described format built from the entries present,
 * and one collapsed row per entry that opens to the full reference block.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { LibraryEntry } from './researchTypes';
import { deleteLibraryEntry, listLibrary } from './researchStore';
import LibraryEntryRow from './ui/LibraryEntryRow';
import { errorMessage, plural } from './ui/adResearchFormat';
import {
  AD_FORMAT_FILTER_LABEL,
  FILTER_FIELDS,
  NO_FILTERS,
  adFormatFilterOptions,
  filterEntries,
  filterOptions,
  hasActiveFilters,
  optionLabel,
} from './ui/libraryFilter';
import type { AdFormatFilter, LibraryFilterField, LibraryFilters } from './ui/libraryFilter';
import { BTN_PRIMARY, BTN_QUIET, ERROR_BOX, FOCUS } from './ui/adResearchStyles';

interface Props {
  onBack: () => void;
  /** Opens the Daily Ad Research Agent. */
  onOpenResearch?: () => void;
}

const FIELD_CLASS = `h-9 rounded-lg border border-cream-border bg-white text-sm text-slate-700 transition-colors hover:border-slate-300 focus:border-navy/40 focus:outline-none focus:ring-2 focus:ring-navy/20`;

function SearchIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">
      <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** A quiet line-art shelf of reference cards, for the empty library. */
function EmptyArt() {
  return (
    <svg viewBox="0 0 120 72" width="120" height="72" aria-hidden="true" className="mx-auto">
      <rect x="18" y="14" width="44" height="52" rx="5" transform="rotate(-8 40 40)" fill="#FAF8F4" stroke="#E8E1D3" strokeWidth="1.4" />
      <rect x="58" y="14" width="44" height="52" rx="5" transform="rotate(7 80 40)" fill="#FAF8F4" stroke="#E8E1D3" strokeWidth="1.4" />
      <rect x="38" y="8" width="44" height="56" rx="5" fill="#ffffff" stroke="#1e3a5f" strokeOpacity="0.35" strokeWidth="1.4" />
      <path d="M55 28v14l12-7z" fill="#c89b14" fillOpacity="0.75" />
      <path d="M46 52h28M46 57h18" stroke="#6b8e63" strokeOpacity="0.7" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export default function ReferenceLibrary({ onBack, onOpenResearch }: Props) {
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<LibraryFilters>(NO_FILTERS);
  const [adFormat, setAdFormat] = useState<AdFormatFilter>('');
  // Entries show open, as the reference block; she can collapse any of them.
  const [closedKeys, setClosedKeys] = useState<Set<string>>(() => new Set());

  const reload = useCallback(async () => {
    try {
      const list = await listLibrary();
      setEntries(list);
      setLoadError(null);
    } catch (err) {
      setLoadError(`The library could not be read. ${errorMessage(err)}`);
      setEntries((prev) => prev ?? []);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    listLibrary()
      .then((list) => {
        if (alive) setEntries(list);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setLoadError(`The library could not be read. ${errorMessage(err)}`);
        setEntries([]);
      });
    // Coming back to the tab: read again in case another tab confirmed a review.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reload]);

  const all = useMemo(() => entries ?? [], [entries]);
  const shown = useMemo(() => filterEntries(all, query, filters, adFormat), [all, query, filters, adFormat]);
  const filtering = hasActiveFilters(query, filters, adFormat);
  const adFormatOptions = adFormatFilterOptions(all, adFormat);

  const setFilter = (field: LibraryFilterField, value: string) => setFilters((f) => ({ ...f, [field]: value }));
  const clearFilters = () => {
    setQuery('');
    setFilters(NO_FILTERS);
    setAdFormat('');
  };
  const toggle = (key: string) =>
    setClosedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const remove = async (key: string) => {
    await deleteLibraryEntry(key);
    setClosedKeys((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    await reload();
  };

  const loading = entries === null;
  const empty = !loading && all.length === 0;

  return (
    <div className="min-h-screen bg-cream">
      <div className="flex items-center justify-between px-6 pt-5">
        <button type="button" onClick={onBack} className={`flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700 ${FOCUS} rounded`}>
          &larr; Back
        </button>
        {onOpenResearch && !empty && (
          <button type="button" onClick={onOpenResearch} className={BTN_QUIET}>
            Open the Daily Ad Research Agent
          </button>
        )}
      </div>

      <div className="mx-auto max-w-4xl px-6 pb-16 pt-6">
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div>
            <h1 className="font-display text-[34px] font-medium leading-tight text-navy">Reference Library</h1>
            <p className="mt-1 text-sm text-slate-500">The competitor ads you kept in the Daily Ad Research Agent, newest first.</p>
          </div>
          {!loading && !empty && (
            <p className="pb-1 text-sm tabular-nums text-slate-500" aria-live="polite">
              {filtering ? `${shown.length} of ${plural(all.length, 'reference', 'references')}` : plural(all.length, 'reference', 'references')}
            </p>
          )}
        </header>

        {loadError && (
          <p className={`${ERROR_BOX} mt-6`} role="alert">
            {loadError}
          </p>
        )}

        {loading && <p className="mt-10 text-sm text-slate-500">Reading the library</p>}

        {empty && !loadError && (
          <section className="mt-10 rounded-2xl border border-cream-border bg-white px-8 py-12 text-center shadow-[0_1px_2px_rgba(30,58,95,0.04),0_18px_40px_-28px_rgba(30,58,95,0.3)] animate-fade-in motion-reduce:animate-none">
            <EmptyArt />
            <p className="mx-auto mt-5 max-w-md font-display text-xl text-navy">
              Nothing is saved yet. References you keep and confirm in the Daily Ad Research Agent appear here.
            </p>
            {onOpenResearch && (
              <button type="button" onClick={onOpenResearch} className={`${BTN_PRIMARY} mt-6`}>
                Open the Daily Ad Research Agent
              </button>
            )}
          </section>
        )}

        {!loading && !empty && (
          <>
            <div className="mt-6 rounded-2xl border border-cream-border bg-white/70 p-3 shadow-[0_1px_2px_rgba(30,58,95,0.03)]">
              <div className="relative">
                <SearchIcon />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search brand, concept, angle, persona, hypothesis, ad name or note"
                  aria-label="Search the library"
                  className={`${FIELD_CLASS} w-full pl-9 pr-3`}
                />
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                <label className="block min-w-0">
                  <span className="sr-only">{AD_FORMAT_FILTER_LABEL}</span>
                  <select
                    value={adFormat}
                    onChange={(e) => setAdFormat(e.target.value as AdFormatFilter)}
                    title={AD_FORMAT_FILTER_LABEL}
                    className={`${FIELD_CLASS} w-full truncate px-2.5 ${adFormat ? 'border-navy/30 bg-navy/[0.03] text-navy' : ''}`}
                  >
                    <option value="">All ad formats</option>
                    {adFormatOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label} ({o.count})
                      </option>
                    ))}
                  </select>
                </label>
                {FILTER_FIELDS.map(({ field, label, all: allLabel }) => {
                  const options = filterOptions(all, field, filters[field]);
                  return (
                    <label key={field} className="block min-w-0">
                      <span className="sr-only">{label}</span>
                      <select
                        value={filters[field]}
                        title={label}
                        onChange={(e) => setFilter(field, e.target.value)}
                        className={`${FIELD_CLASS} w-full truncate px-2.5 ${filters[field] ? 'border-navy/30 bg-navy/[0.03] text-navy' : ''}`}
                      >
                        <option value="">{allLabel}</option>
                        {options.map((v) => (
                          <option key={v} value={v}>
                            {optionLabel(field, v)}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              </div>
              {filtering && (
                <div className="mt-2 flex justify-end">
                  <button type="button" onClick={clearFilters} className={BTN_QUIET}>
                    Clear search and filters
                  </button>
                </div>
              )}
            </div>

            {shown.length === 0 ? (
              <section className="mt-6 rounded-2xl border border-dashed border-cream-border bg-white/60 px-6 py-10 text-center">
                <p className="text-sm text-slate-600">Nothing in the library matches. Clear the search and filters to see every reference.</p>
                <button type="button" onClick={clearFilters} className={`${BTN_PRIMARY} mt-4`}>
                  Clear search and filters
                </button>
              </section>
            ) : (
              <ul className="mt-6 space-y-3" aria-label="References">
                {shown.map((e) => (
                  <LibraryEntryRow
                    key={e.key}
                    entry={e}
                    open={!closedKeys.has(e.key)}
                    onToggle={() => toggle(e.key)}
                    onRemove={() => remove(e.key)}
                    onNoteSaved={() => void reload()}
                    onFormatSaved={reload}
                  />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}
