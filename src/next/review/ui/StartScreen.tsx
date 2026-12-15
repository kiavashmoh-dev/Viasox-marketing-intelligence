/**
 * Review, Start: two ways in side by side ("Choose a brief" from the
 * engine's list, "Upload a brief" as a Word document), then the depth and
 * "Review this brief". A brief handed over from Script Writing arrives
 * chosen. Cmd+Enter starts the review once a brief is chosen.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY, CARD, CARD_HEADING, ERROR_BOX, FOCUS, INPUT, PAGE, SUBTITLE, TITLE } from '../../ui/styles';
import { DEPTHS, briefKind, changedWords, depthName, matchesQuery, statusIsLive } from '../reviewFormat';
import {
  cancelUpload,
  clearUploadMessage,
  loadBriefs,
  openReview,
  refreshCurrent,
  selectBrief,
  setDepth,
  setQuery,
  startReview,
  uploadDocx,
  useReviewSession,
} from '../reviewSession';
import { HEADING_META, NOTE_BOX, STATUS_DOT, TAG } from './reviewStyles';

/** Two blocks side by side need more room than the usual column. */
const WIDE_COLUMN = 'mx-auto max-w-5xl px-6 pb-16 pt-6';

/** Search shows once the list is longer than this. */
const SEARCH_FROM = 6;

function DocumentIcon() {
  return (
    <svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true" className="text-slate-400">
      <path d="M9 4h10l6 6v18H9z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M19 4v6h6M13 16h8M13 20h8M13 24h5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function Check() {
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
      <path d="M2.5 6.2 5 8.6l4.5-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The review in hand is still running: a way back to it. */
function RunningLine() {
  const s = useReviewSession();
  const cur = s.current;
  if (!cur || !statusIsLive(s.run.status)) return null;
  const name = s.briefs.list.find((b) => b.id === cur.briefId)?.name ?? cur.briefName;
  return (
    <>
      <RunningPoll />
      <div className={`${CARD} mt-6 flex flex-wrap items-center gap-3 px-5 py-3`} role="status">
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT.work}`} aria-hidden="true" />
        <p className="min-w-0 flex-1 text-sm text-slate-700">
          The review of <span className="font-medium text-navy">{name}</span> is running.
        </p>
        <button type="button" onClick={() => void openReview(cur.reviewId, cur.briefId)} className={BTN_SECONDARY}>
          Follow it
        </button>
      </div>
    </>
  );
}

/** While the line shows, look at the review every few seconds so it goes when the review ends. */
function RunningPoll() {
  useEffect(() => {
    const t = setInterval(() => void refreshCurrent(), 5_000);
    return () => clearInterval(t);
  }, []);
  return null;
}

function BriefList() {
  const s = useReviewSession();
  const { state, list, error } = s.briefs;
  const shown = useMemo(() => list.filter((b) => matchesQuery(b, s.query)), [list, s.query]);
  const selectedRef = useRef<HTMLButtonElement | null>(null);
  const loading = (state === 'loading' || state === 'idle') && list.length === 0;
  const now = new Date();

  // A brief chosen from elsewhere (handed over, uploaded) is scrolled into view.
  const fromElsewhere = s.handedOver || (s.upload.added !== null && s.upload.added.briefId === s.selectedId);
  useEffect(() => {
    if (fromElsewhere) selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [fromElsewhere, s.selectedId, list.length]);

  const handedMissing = s.handedOver && state === 'ready' && s.selectedId && !list.some((b) => b.id === s.selectedId);

  return (
    <section className={`${CARD} flex min-w-0 flex-col px-5 py-5`} aria-labelledby="rv-choose">
      <div className="flex items-baseline gap-3">
        <h2 id="rv-choose" className={CARD_HEADING}>
          Choose a brief
        </h2>
        {list.length > 0 && <span className={HEADING_META}>{list.length}</span>}
        <button type="button" onClick={() => void loadBriefs()} className={`${BTN_QUIET} ml-auto`} disabled={state === 'loading'}>
          {state === 'loading' && list.length > 0 ? 'Reading…' : 'Read again'}
        </button>
      </div>

      {list.length > SEARCH_FROM && (
        <input
          type="search"
          value={s.query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && s.query) {
              e.preventDefault();
              setQuery('');
            }
          }}
          placeholder="Find a brief by name, format or product"
          aria-label="Find a brief"
          className={`${INPUT} mt-3`}
        />
      )}

      {error && (
        <div className={`${ERROR_BOX} mt-3`} role="alert">
          <p>The briefs could not be read. {error}</p>
          <button type="button" onClick={() => void loadBriefs()} className={`${BTN_SECONDARY} mt-2`}>
            Try again
          </button>
        </div>
      )}

      {handedMissing && (
        <p className={`${NOTE_BOX} mt-3`}>The brief sent from Script Writing is not in the engine&rsquo;s list. Read the list again, or choose another.</p>
      )}

      {loading ? (
        <p className="mt-4 text-sm text-slate-500" role="status">
          Reading the list
        </p>
      ) : list.length === 0 && !error ? (
        <p className="mt-4 text-sm text-slate-500">No briefs yet. Write one in Script Writing, or upload a Word document.</p>
      ) : shown.length === 0 && s.query ? (
        <p className="mt-4 text-sm text-slate-500">No brief matches &ldquo;{s.query}&rdquo;.</p>
      ) : (
        <ul className="-mx-2 mt-3 max-h-[26rem] space-y-0.5 overflow-y-auto px-2 py-1" aria-label="Briefs">
          {shown.map((b) => {
            const selected = b.id === s.selectedId;
            const kind = briefKind(b);
            const when = changedWords(b.updatedAt, now);
            // The review in hand, while it runs, is the one this row offers.
            const runningHere = s.current?.briefId === b.id && statusIsLive(s.run.status) ? s.current.reviewId : null;
            const reviewId = runningHere ?? b.reviewId ?? null;
            const opening = s.opening !== null && s.opening === reviewId;
            const openError = s.openError && s.openError.reviewId === reviewId ? s.openError.message : null;
            return (
              <li key={b.id}>
                <div
                  className={`flex items-center gap-2 rounded-lg border transition-colors ${
                    selected ? 'border-navy/30 bg-navy/[0.04]' : 'border-transparent hover:bg-cream/60'
                  }`}
                >
                  <button
                    ref={selected ? selectedRef : undefined}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => selectBrief(b.id)}
                    className={`flex min-w-0 flex-1 items-start gap-3 rounded-lg px-3 py-2 text-left ${FOCUS}`}
                  >
                    <span
                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                        selected ? 'border-navy bg-navy text-cream' : 'border-slate-300 bg-white text-transparent'
                      }`}
                      aria-hidden="true"
                    >
                      <Check />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-slate-800" title={b.name}>
                        {b.name}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-slate-500">
                        {[kind, when && `changed ${when}`].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    {reviewId && <span className={`${TAG} mt-0.5 shrink-0`}>{runningHere ? 'Reviewing' : 'Reviewed'}</span>}
                  </button>
                  {reviewId && (
                    <button
                      type="button"
                      onClick={() => void openReview(reviewId, b.id)}
                      disabled={s.opening !== null}
                      className={`${BTN_SECONDARY} mr-2 shrink-0`}
                    >
                      {opening ? 'Opening…' : runningHere ? 'Follow it' : 'Open its review'}
                    </button>
                  )}
                </div>
                {openError && (
                  <p className="mx-3 mb-1 mt-1 text-xs text-red-700" role="alert">
                    {openError}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function UploadBox() {
  const s = useReviewSession();
  const { upload } = s;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [over, setOver] = useState(false);

  const take = (files: FileList | null) => {
    const file = files?.[0];
    if (file) void uploadDocx(file);
  };
  const onDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setOver(false);
    if (upload.busy) return;
    take(e.dataTransfer.files);
  };
  const onDragOver = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!over) setOver(true);
  };

  return (
    <section className={`${CARD} flex min-w-0 flex-col px-5 py-5`} aria-labelledby="rv-upload">
      <h2 id="rv-upload" className={CARD_HEADING}>
        Upload a brief
      </h2>
      <input
        ref={inputRef}
        type="file"
        accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const files = e.target.files;
          take(files);
          e.target.value = '';
        }}
      />

      {upload.busy ? (
        <div className="mt-3 flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-cream-border bg-cream/50 px-6 py-10 text-center" role="status" aria-live="polite">
          <p className="flex items-center gap-2 text-sm text-navy">
            <span className={`h-1.5 w-1.5 rounded-full ${STATUS_DOT.work}`} aria-hidden="true" />
            Reading the document
          </p>
          <p className="max-w-full truncate text-xs text-slate-500" title={upload.fileName ?? ''}>
            {upload.fileName}
          </p>
          <button type="button" onClick={cancelUpload} className={`${BTN_QUIET} mt-1`}>
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          onDrop={onDrop}
          onDragOver={onDragOver}
          onDragLeave={() => setOver(false)}
          className={`mt-3 flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-6 py-10 text-center transition-colors ${
            over ? 'border-navy/50 bg-navy/[0.03]' : 'border-cream-border bg-cream/50 hover:border-slate-300'
          } ${FOCUS}`}
        >
          <DocumentIcon />
          <span className="text-sm text-slate-700">Drop a Word document here</span>
          <span className="text-xs text-slate-500">or click to choose one. The engine turns it into a brief.</span>
        </button>
      )}

      {upload.error && (
        <div className={`${ERROR_BOX} mt-3`} role="alert">
          <p>{upload.error}</p>
          <button type="button" onClick={clearUploadMessage} className={`${BTN_QUIET} mt-2`}>
            Close
          </button>
        </div>
      )}
      {upload.added && !upload.error && (
        <p className="mt-3 rounded-lg border border-[#cddcc6] bg-[#f0f5ed] px-3 py-2 text-sm text-[#3f6237]" role="status">
          Added <span className="font-medium">{upload.added.name}</span>
          {upload.added.summary && <span className="text-[#557a4b]"> · {upload.added.summary}</span>}. It is chosen.
        </p>
      )}
    </section>
  );
}

function ReviewAction() {
  const s = useReviewSession();
  const chosen = s.briefs.list.find((b) => b.id === s.selectedId) ?? null;
  const chosenName = chosen?.name ?? (s.upload.added?.briefId === s.selectedId ? s.upload.added.name : null);
  const again = Boolean(chosen?.reviewId);
  const busyHere = s.current !== null && s.current.briefId === s.selectedId && statusIsLive(s.run.status);
  const ready = Boolean(s.selectedId) && !s.starting && !s.upload.busy && !busyHere;

  return (
    <section className={`${CARD} mt-5 px-5 py-5`} aria-labelledby="rv-depth">
      <fieldset>
        <legend id="rv-depth" className={CARD_HEADING}>
          How deep
        </legend>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {DEPTHS.map((d) => {
            const on = s.depth === d.id;
            return (
              <label
                key={d.id}
                className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors focus-within:ring-2 focus-within:ring-navy/40 ${
                  on ? 'border-navy/30 bg-navy/[0.04]' : 'border-cream-border hover:border-slate-300'
                }`}
              >
                <input
                  type="radio"
                  name="rv-depth"
                  value={d.id}
                  checked={on}
                  onChange={() => setDepth(d.id)}
                  className="mt-1 accent-navy focus:outline-none"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-slate-800">{d.name}</span>
                  <span className="block text-xs text-slate-500">{d.line}</span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
        <button type="button" onClick={() => void startReview()} disabled={!ready} className={BTN_PRIMARY}>
          {s.starting ? 'Starting the review…' : again ? 'Review again' : 'Review this brief'}
        </button>
        <p className="min-w-0 flex-1 text-sm text-slate-500">
          {busyHere ? (
            'This brief is being reviewed now. Follow it from its row.'
          ) : s.selectedId ? (
            <>
              {s.handedOver && <span className={`${TAG} mr-2`}>From Script Writing</span>}
              <span className="text-slate-700">{chosenName ?? 'The chosen brief'}</span>, {depthName(s.depth).toLowerCase()} review. Nothing in the brief changes until you accept a suggestion.
            </>
          ) : (
            'Choose a brief, or upload one.'
          )}
        </p>
      </div>
      {s.startError && (
        <p className={`${ERROR_BOX} mt-4`} role="alert">
          {s.startError}
        </p>
      )}
    </section>
  );
}

export default function StartScreen({ onOpenWriting }: { onOpenWriting?: () => void }) {
  useEffect(() => {
    void loadBriefs();
  }, []);

  // Cmd+Enter (Ctrl+Enter): review the chosen brief.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      void startReview();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className={PAGE}>
      <div className={WIDE_COLUMN}>
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className={TITLE}>Review</h1>
            <p className={SUBTITLE}>The engine reads a brief and suggests what to change. Nothing changes until you accept.</p>
          </div>
          {onOpenWriting && (
            <button type="button" onClick={onOpenWriting} className={BTN_QUIET}>
              Open Script Writing
            </button>
          )}
        </header>
        <RunningLine />
        <div className="mt-6 grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <BriefList />
          <UploadBox />
        </div>
        <ReviewAction />
      </div>
    </div>
  );
}
