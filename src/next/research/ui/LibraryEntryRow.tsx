/**
 * One Reference Library entry: a header row (brand, concept, product,
 * framework, format, saved date) that opens to the full reference block,
 * with the note editor and Remove behind an inline confirmation.
 */

import { useState } from 'react';
import type { LibraryEntry } from '../researchTypes';
import type { AdFormatId } from '../../core/adFormats';
import { setLibraryAdFormat } from '../researchStore';
import { entryAdFormat, suggestReferenceFormat } from '../referenceFormats';
import FormatTag from './FormatTag';
import ReferenceBlock from './ReferenceBlock';
import LibraryNote from './LibraryNote';
import { errorMessage, productLabel, referenceBrand, referenceLabel } from './adResearchFormat';
import { savedDate } from './libraryFilter';
import { BTN_DANGER, BTN_QUIET, BTN_SECONDARY, FOCUS } from './adResearchStyles';

interface Props {
  entry: LibraryEntry;
  open: boolean;
  onToggle: () => void;
  onRemove: () => Promise<void>;
  onNoteSaved: () => void;
  /** Called after the format tag is saved; resolves when the list is read again. */
  onFormatSaved: () => Promise<void>;
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 12 12"
      width="12"
      height="12"
      aria-hidden="true"
      className={`shrink-0 text-slate-400 transition-transform duration-200 motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
    >
      <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Tag({ children }: { children: string }) {
  return (
    <span title={children} className="max-w-[20rem] truncate rounded-full border border-cream-border bg-cream/70 px-2 py-0.5 text-[11px] font-medium text-slate-600">
      {children}
    </span>
  );
}

function RemoveControl({ onRemove }: { onRemove: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!asking) {
    return (
      <button type="button" onClick={() => setAsking(true)} className={BTN_SECONDARY}>
        Remove
      </button>
    );
  }
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRemove();
    } catch (err) {
      setBusy(false);
      setError(`It was not removed. ${errorMessage(err)}`);
    }
  };
  return (
    <div className="flex flex-wrap items-center justify-end gap-3" role="group" aria-label="Confirm removal">
      <p className="text-xs text-slate-700">Remove this reference from the library?</p>
      <button type="button" onClick={() => void remove()} disabled={busy} className={`${BTN_DANGER} disabled:opacity-50`}>
        Remove
      </button>
      <button type="button" onClick={() => setAsking(false)} disabled={busy} className={BTN_QUIET}>
        Cancel
      </button>
      {error && (
        <p role="alert" className="w-full text-right text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

/** The row's format tag: saved at once, shown at once, an error under it. */
function RowFormatTag({ entry, context, onSaved }: { entry: LibraryEntry; context: string; onSaved: () => Promise<void> }) {
  /** The value just chosen, shown until the list is read again. */
  const [pending, setPending] = useState<AdFormatId | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  const change = async (next: AdFormatId | null) => {
    setPending(next);
    setError(null);
    try {
      const saved = await setLibraryAdFormat(entry.key, next);
      if (!saved) throw new Error('This reference is no longer in the library.');
      await onSaved();
    } catch (err) {
      setError(`The format was not saved. ${errorMessage(err)}`);
    } finally {
      setPending(undefined);
    }
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <FormatTag
        value={pending !== undefined ? pending : entryAdFormat(entry)}
        suggestion={suggestReferenceFormat(entry.breakdown)}
        onChange={change}
        context={context}
      />
      {error && (
        <p role="alert" className="max-w-[16rem] text-right text-[11px] text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

export default function LibraryEntryRow({ entry, open, onToggle, onRemove, onNoteSaved, onFormatSaved }: Props) {
  const b = entry.breakdown;
  const brand = referenceBrand(b, entry.ad);
  const label = referenceLabel(b);
  const tags = [b.ourProduct ? productLabel(b.ourProduct) : '', b.framework, b.format].map((s) => (s ?? '').trim()).filter(Boolean);
  const date = savedDate(entry.savedAt);
  const panelId = `library-entry-${entry.key.replace(/[^A-Za-z0-9_-]/g, '_')}`;

  return (
    <li
      className={`rounded-2xl border bg-white transition-shadow duration-200 ${
        open
          ? 'border-cream-border shadow-[0_1px_2px_rgba(30,58,95,0.04),0_14px_32px_-22px_rgba(30,58,95,0.28)]'
          : 'border-cream-border/90 shadow-[0_1px_2px_rgba(30,58,95,0.03)] hover:border-slate-300'
      }`}
    >
      <div className="flex items-center gap-2 pr-4">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={open ? `Collapse ${brand}: ${label}` : undefined}
          className={`flex min-w-0 flex-1 items-center gap-4 rounded-2xl text-left ${open ? 'py-2.5 pl-5 pr-1' : 'py-3.5 pl-5 pr-1'} ${FOCUS}`}
        >
          {open ? (
            <>
              <span className="min-w-0 flex-1 truncate text-xs text-slate-500">
                {date ? `Saved ${date}` : 'Saved'}
              </span>
              <span className="shrink-0 text-xs font-medium text-slate-500">Collapse</span>
            </>
          ) : (
            <>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="shrink-0 text-[13px] font-semibold text-navy">{brand}</span>
                  <span className="truncate font-display text-[17px] leading-snug text-slate-900">{label}</span>
                </div>
                {tags.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {tags.map((t, i) => (
                      <Tag key={`${i}-${t}`}>{t}</Tag>
                    ))}
                  </div>
                )}
              </div>
              {date && <span className="hidden shrink-0 text-xs tabular-nums text-slate-500 sm:block">Saved {date}</span>}
            </>
          )}
          <Chevron open={open} />
        </button>
        <RowFormatTag entry={entry} context={`${brand}: ${label}`} onSaved={onFormatSaved} />
      </div>

      {open && (
        <div id={panelId} className="rounded-b-2xl border-t border-cream-border/70 bg-cream/40 p-2 sm:p-3 animate-fade-in motion-reduce:animate-none">
          <ReferenceBlock
            refKey={entry.key}
            ad={entry.ad}
            breakdown={b}
            extra={<LibraryNote refKey={entry.key} initial={entry.note ?? ''} onSaved={onNoteSaved} />}
            actions={<RemoveControl onRemove={onRemove} />}
          />
        </div>
      )}
    </li>
  );
}
