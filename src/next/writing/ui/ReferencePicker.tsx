/**
 * The reference picker for one task. It lists ONLY references of the task's
 * own ad format: first her saved references tagged with that format
 * (referencesWithFormat over the library), then the engine's references
 * for that format, then an upload. One reference per task; "No reference"
 * is allowed. Escape closes it; focus returns to the cell that opened it.
 * What she chooses is sent to the engine at once (setTaskReference).
 */

import { useEffect, useMemo, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import type { AdFormatId } from '../../core/adFormats';
import { referencesWithFormat } from '../../research/referenceFormats';
import type { LibraryEntry } from '../../research/researchTypes';
import { diskChoice, libraryChoice, loadDiskReferences, loadLibrary, uploadChoice, useWritingSession } from '../writingSession';
import { formatWords, plural, runtimeText, sizeWords } from '../writingFormat';
import type { ChosenReference, DraftTask } from '../writingFormat';
import { BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY, FOCUS } from '../../ui/styles';
import { SECTION_META } from './writingStyles';

interface Props {
  task: DraftTask;
  formatId: AdFormatId;
  onChoose: (ref: ChosenReference | null) => void;
  onClose: () => void;
  onOpenLibrary: () => void;
}

const ROW = `flex w-full items-start gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors ${FOCUS}`;
const ROW_IDLE = 'border-cream-border bg-white hover:border-slate-300';
const ROW_CHOSEN = 'border-navy/40 bg-navy/[0.04] ring-1 ring-navy/20';

function Chosen() {
  return <span className="shrink-0 rounded-full bg-navy px-2 py-0.5 text-[10px] font-medium text-cream">Chosen</span>;
}

function LibraryPicture({ entry }: { entry: LibraryEntry }) {
  const ad = entry.ad;
  const picture = ad ? (ad.thumbnailUrl ?? (ad.mediaType === 'image' ? ad.mediaUrl : null)) : null;
  const box = 'h-16 w-12 shrink-0 overflow-hidden rounded-md border border-cream-border bg-[#0f1b2d]/90';
  if (picture) {
    return (
      <span className={box}>
        <img src={picture} alt="" loading="lazy" className="h-full w-full object-cover" />
      </span>
    );
  }
  if (ad?.mediaUrl && ad.mediaType !== 'image') {
    return (
      <span className={box}>
        <video src={`${ad.mediaUrl}#t=0.5`} preload="metadata" muted playsInline className="h-full w-full object-cover" aria-hidden="true" />
      </span>
    );
  }
  return <span className={`${box} bg-cream`} aria-hidden="true" />;
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="mt-5 first:mt-0">
      <div className="mb-2 flex items-baseline gap-2">
        <h3 className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{title}</h3>
        {typeof count === 'number' && count > 0 && <span className={SECTION_META}>{count}</span>}
      </div>
      {children}
    </section>
  );
}

export default function ReferencePicker({ task, formatId, onChoose, onClose, onOpenLibrary }: Props) {
  const s = useWritingSession();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const uploadRef = useRef<HTMLInputElement | null>(null);
  const label = formatWords(formatId);
  const current = task.reference;

  useEffect(() => {
    void loadLibrary();
    void loadDiskReferences(formatId);
  }, [formatId]);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  const library = useMemo(() => referencesWithFormat(s.library.entries, formatId), [s.library.entries, formatId]);
  const disk = s.disk[formatId];

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    }
  };

  const choose = (ref: ChosenReference | null) => {
    onChoose(ref);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-navy/20 px-4 pt-[8vh] backdrop-blur-[1px]" onMouseDown={onClose}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Reference for ${task.name || 'this task'}`}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onMouseDown={(e) => e.stopPropagation()}
        className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-cream-border bg-cream shadow-[0_24px_60px_-20px_rgba(30,58,95,0.45)] focus:outline-none animate-fade-in motion-reduce:animate-none"
      >
        <header className="flex items-start gap-3 border-b border-cream-border bg-white px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-display text-xl text-navy">Reference for {task.name.trim() || 'this task'}</h2>
            <p className="mt-0.5 text-xs text-slate-500">Only {label} references are listed.</p>
          </div>
          <button type="button" onClick={onClose} className={BTN_QUIET} aria-label="Close">
            Close
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {/* From your library */}
          <Section title="From your library" count={library.length}>
            {s.library.state === 'loading' && s.library.entries.length === 0 ? (
              <p className="text-sm text-slate-500">Reading your library</p>
            ) : s.library.error ? (
              <div className="flex flex-wrap items-center gap-3 text-sm text-red-800">
                <p className="min-w-0 flex-1">{s.library.error}</p>
                <button type="button" onClick={() => void loadLibrary()} className={BTN_SECONDARY}>
                  Try again
                </button>
              </div>
            ) : library.length === 0 ? (
              <div className="rounded-xl border border-dashed border-cream-border bg-white/60 px-4 py-4 text-sm text-slate-600">
                <p>None of your saved references is tagged {label}.</p>
                <p className="mt-1 text-xs text-slate-500">Tag references with their format in the Reference Library, then come back.</p>
                <button type="button" onClick={onOpenLibrary} className={`${BTN_SECONDARY} mt-3`}>
                  Open the Reference Library
                </button>
              </div>
            ) : (
              <ul className="space-y-2">
                {library.map((entry) => {
                  const choice = libraryChoice(entry, formatId);
                  const chosen = current?.kind === 'library' && current.key === entry.key;
                  // The engine needs a video: a picture ad, or one with no link, cannot be used.
                  const isPicture = entry.ad?.mediaType === 'image';
                  const noVideo = !entry.ad?.mediaUrl || isPicture;
                  return (
                    <li key={entry.key}>
                      <button
                        type="button"
                        disabled={noVideo}
                        onClick={() => choose(choice)}
                        className={`${ROW} ${chosen ? ROW_CHOSEN : ROW_IDLE} disabled:cursor-not-allowed disabled:opacity-60`}
                      >
                        <LibraryPicture entry={entry} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium text-navy">{choice.kind === 'library' ? choice.brand : ''}</span>
                            {chosen && <Chosen />}
                          </span>
                          <span className="block truncate text-sm text-slate-700">{choice.kind === 'library' ? choice.label : ''}</span>
                          {entry.note.trim() && <span className="mt-0.5 line-clamp-2 block text-xs text-slate-500">{entry.note.trim()}</span>}
                          {noVideo && (
                            <span className="mt-0.5 block text-xs text-[#9a3f26]">
                              {isPicture ? 'It is a picture, and the engine needs a video.' : 'It has no video link, so the engine cannot use it.'}
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>

          {/* On this computer */}
          <Section title="On this computer" count={disk?.list.length}>
            {!disk || (disk.state === 'loading' && disk.list.length === 0) ? (
              <p className="flex items-center gap-2 text-sm text-slate-500" role="status">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-slate-300 motion-reduce:animate-none" aria-hidden="true" />
                Asking the engine
              </p>
            ) : disk.state === 'error' ? (
              <div className="flex flex-wrap items-center gap-3 text-sm text-red-800">
                <p className="min-w-0 flex-1">The engine&rsquo;s references could not be read. {disk.error}</p>
                <button type="button" onClick={() => void loadDiskReferences(formatId, true)} className={BTN_SECONDARY}>
                  Try again
                </button>
              </div>
            ) : disk.list.length === 0 ? (
              <p className="text-sm text-slate-500">The engine has no {label} references on this computer.</p>
            ) : (
              <ul className="space-y-1.5">
                {disk.list.map((r) => {
                  const chosen = current?.kind === 'disk' && current.id === r.id;
                  const facts = [runtimeText(r.seconds), r.source === 'upload' ? 'uploaded earlier' : '', r.hasTranscript ? '' : 'no transcript', r.hasVideo ? '' : 'no video']
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <li key={r.id}>
                      <button
                        type="button"
                        onClick={() => choose(diskChoice(r, formatId))}
                        className={`${ROW} items-center !py-2 ${chosen ? ROW_CHOSEN : ROW_IDLE}`}
                      >
                        <span className="min-w-0 flex-1 truncate text-sm text-slate-800" title={r.title}>
                          {r.title || r.id}
                        </span>
                        {facts && <span className="shrink-0 text-xs tabular-nums text-slate-500">{facts}</span>}
                        {chosen && <Chosen />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>

          {/* Upload */}
          <Section title="Upload a video">
            <input
              ref={uploadRef}
              type="file"
              accept="video/mp4,video/quicktime,video/*"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) choose(uploadChoice(f, formatId));
              }}
            />
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => uploadRef.current?.click()} className={BTN_SECONDARY}>
                Choose a video
              </button>
              {current?.kind === 'upload' ? (
                <span className="flex min-w-0 items-center gap-2 text-sm text-slate-700">
                  <span className="truncate">{current.file.name}</span>
                  <span className="text-xs text-slate-500">{sizeWords(current.file.size)}</span>
                  <Chosen />
                </span>
              ) : (
                <span className="text-xs text-slate-500">It is sent to the engine as soon as you choose it.</span>
              )}
            </div>
          </Section>
        </div>

        <footer className="flex items-center gap-3 border-t border-cream-border bg-white px-5 py-3">
          <button type="button" onClick={() => choose(null)} className={current === null ? BTN_PRIMARY : BTN_SECONDARY}>
            No reference
          </button>
          <span className="text-xs text-slate-500">
            {current ? 'One reference per task: choosing another replaces it.' : `${plural(library.length + (disk?.list.length ?? 0), 'reference', 'references')} to choose from.`}
          </span>
        </footer>
      </div>
    </div>
  );
}
