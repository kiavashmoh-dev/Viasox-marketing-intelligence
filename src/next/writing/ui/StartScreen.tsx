/**
 * Script Writing, Start: the screenshot of the week's tasks (drop, paste or
 * choose; shown small once chosen) and "Read the tasks", a quiet way to add
 * tasks by hand, then the earlier batches and every brief the editor can open.
 */

import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import {
  addTasksByHand,
  cancelRead,
  chooseShot,
  clearShot,
  loadLists,
  openBatch,
  openBrief,
  readTasks,
  showTasks,
  useWritingSession,
} from '../writingSession';
import { batchIsLive, batchLine, batchStatusWords, formatWords, plural, runtimeText, shortDate } from '../writingFormat';
import { BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY, CARD, COLUMN, ERROR_BOX, FOCUS, PAGE, SUBTITLE, TITLE } from '../../ui/styles';
import { SECTION_HEADING, SECTION_META, STAGE_DOT } from './writingStyles';

function firstImage(items: DataTransferItemList | null | undefined, files: FileList | null | undefined): File | null {
  if (files) {
    for (const f of Array.from(files)) if (f.type.startsWith('image/')) return f;
  }
  if (items) {
    for (const it of Array.from(items)) {
      if (it.kind === 'file' && it.type.startsWith('image/')) {
        const f = it.getAsFile();
        if (f) return f;
      }
    }
  }
  return null;
}

function PictureIcon() {
  return (
    <svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true" className="text-slate-400">
      <rect x="4" y="6" width="24" height="20" rx="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="11.5" cy="12.5" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M6 23l7-7 5 5 3-3 5 5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

function ShotBox() {
  const s = useWritingSession();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [over, setOver] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);

  const take = (file: File | null) => {
    if (!file) {
      setPickError('That is not a picture. Use a screenshot of the task list.');
      return;
    }
    setPickError(chooseShot(file));
  };

  // Paste anywhere on the page (Cmd+V) while Start is open.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const file = firstImage(e.clipboardData?.items, e.clipboardData?.files);
      if (file) {
        e.preventDefault();
        setPickError(chooseShot(file));
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  const onDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setOver(false);
    if (s.reading) return;
    take(firstImage(e.dataTransfer.items, e.dataTransfer.files));
  };
  const onDragOver = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!over) setOver(true);
  };

  const fileInput = (
    <input
      ref={inputRef}
      type="file"
      accept="image/png,image/jpeg,image/webp,image/gif"
      className="sr-only"
      tabIndex={-1}
      aria-hidden="true"
      onChange={(e) => {
        const f = e.target.files?.[0] ?? null;
        e.target.value = '';
        if (f) take(f);
      }}
    />
  );

  return (
    <section className={`${CARD} px-6 py-6`} aria-labelledby="sw-week">
      <h2 id="sw-week" className={SECTION_HEADING}>
        This week&rsquo;s tasks
      </h2>
      {fileInput}

      {!s.shot ? (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          onDrop={onDrop}
          onDragOver={onDragOver}
          onDragLeave={() => setOver(false)}
          className={`mt-4 flex w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-6 py-10 text-center transition-colors ${
            over ? 'border-navy/50 bg-navy/[0.03]' : 'border-cream-border bg-cream/50 hover:border-slate-300'
          } ${FOCUS}`}
        >
          <PictureIcon />
          <span className="text-sm text-slate-700">Drop the screenshot of this week&rsquo;s tasks here</span>
          <span className="text-xs text-slate-500">or paste it (&#8984;V), or click to choose a file</span>
        </button>
      ) : (
        <div className="mt-4 flex flex-wrap items-start gap-5" onDrop={onDrop} onDragOver={onDragOver} onDragLeave={() => setOver(false)}>
          <img
            src={s.shot.url}
            alt="The screenshot of this week's tasks"
            className={`max-h-40 max-w-[18rem] rounded-lg border object-contain ${over ? 'border-navy/50' : 'border-cream-border'} bg-white`}
          />
          <div className="min-w-0 flex-1 space-y-3">
            <p className="truncate text-sm text-slate-600" title={s.shot.file.name}>
              {s.shot.file.name || 'Pasted screenshot'}
            </p>
            {s.reading ? (
              <div className="space-y-2" role="status" aria-live="polite">
                <p className="flex items-center gap-2 text-sm text-navy">
                  <span className={`h-1.5 w-1.5 rounded-full ${STAGE_DOT.work}`} aria-hidden="true" />
                  Reading the tasks
                </p>
                <p className="text-xs text-slate-500">This can take a minute or two.</p>
                <button type="button" onClick={cancelRead} className={BTN_QUIET}>
                  Cancel
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" onClick={() => void readTasks()} className={BTN_PRIMARY}>
                  Read the tasks
                </button>
                <button type="button" onClick={() => inputRef.current?.click()} className={BTN_SECONDARY}>
                  Choose another
                </button>
                <button type="button" onClick={clearShot} className={BTN_QUIET}>
                  Remove
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {(pickError || s.readError) && (
        <p className={`${ERROR_BOX} mt-4`} role="alert">
          {pickError ?? s.readError}
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
        {s.tasks.length > 0 ? (
          <button type="button" onClick={showTasks} className={BTN_QUIET}>
            Back to the {plural(s.tasks.length, 'task', 'tasks')} you were checking
          </button>
        ) : (
          <button type="button" onClick={addTasksByHand} className={BTN_QUIET}>
            Add tasks by hand
          </button>
        )}
      </div>
    </section>
  );
}

function Lists() {
  const s = useWritingSession();
  const { state, batches, briefs, error } = s.lists;
  const loading = state === 'loading' && batches.length === 0 && briefs.length === 0;

  return (
    <>
      {error && (
        <div className={`${ERROR_BOX} mt-8 flex flex-wrap items-center gap-3`} role="alert">
          <p className="min-w-0 flex-1">The lists could not be read. {error}</p>
          <button type="button" onClick={() => void loadLists()} className={BTN_SECONDARY}>
            Try again
          </button>
        </div>
      )}

      <section className="mt-10" aria-labelledby="sw-batches">
        <div className="flex items-baseline gap-3">
          <h2 id="sw-batches" className={SECTION_HEADING}>
            Earlier batches
          </h2>
          {batches.length > 0 && <span className={SECTION_META}>{batches.length}</span>}
        </div>
        {loading ? (
          <p className="mt-3 text-sm text-slate-500">Reading the list</p>
        ) : batches.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">No batches yet. Your first one appears here once it starts.</p>
        ) : (
          <ul className={`${CARD} mt-3 divide-y divide-cream-border/80 overflow-hidden`}>
            {batches.map((b) => {
              const live = batchIsLive(b.status);
              return (
                <li key={b.id} className="flex items-center gap-4 px-5 py-3">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      b.status === 'waiting' ? STAGE_DOT.ask : live ? STAGE_DOT.work : b.status === 'done' ? STAGE_DOT.ok : STAGE_DOT.bad
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-slate-800">
                      {shortDate(b.createdAt) || 'Batch'}
                      <span className="ml-2 text-xs text-slate-500">{batchStatusWords(b.status)}</span>
                    </p>
                    <p className="truncate text-xs text-slate-500">{batchLine(b)}</p>
                    {!live && b.canRetry && b.error && <p className="truncate text-xs text-[#9a3f26]" title={b.error}>{b.error}</p>}
                  </div>
                  <button type="button" onClick={() => openBatch(b.id)} className={BTN_SECONDARY} title={b.canRetry ? 'Open it to see why it stopped and try again' : undefined}>
                    {b.canRetry ? 'Open to try again' : 'Open'}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="mt-10" aria-labelledby="sw-briefs">
        <div className="flex items-baseline gap-3">
          <h2 id="sw-briefs" className={SECTION_HEADING}>
            Briefs
          </h2>
          {briefs.length > 0 && <span className={SECTION_META}>{briefs.length}</span>}
        </div>
        {loading ? (
          <p className="mt-3 text-sm text-slate-500">Reading the list</p>
        ) : briefs.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">No briefs yet. Each finished task&rsquo;s brief appears here.</p>
        ) : (
          <div className={`${CARD} mt-3 overflow-x-auto`}>
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-cream-border text-[11px] font-medium uppercase tracking-wide text-slate-500">
                  <th className="px-5 py-2.5 font-medium">Name</th>
                  <th className="px-3 py-2.5 font-medium">Format</th>
                  <th className="px-3 py-2.5 text-right font-medium">Words</th>
                  <th className="px-3 py-2.5 text-right font-medium">Runtime</th>
                  <th className="px-5 py-2.5">
                    <span className="sr-only">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cream-border/70">
                {briefs.map((b) => (
                  <tr key={b.id} className="hover:bg-cream/40">
                    <td className="max-w-[22rem] truncate px-5 py-2.5 text-slate-800" title={b.name}>
                      {b.name}
                      {b.product && <span className="ml-2 text-xs text-slate-500">{b.product}</span>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-slate-600">{formatWords(b.formatId) || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-slate-600">{b.words ?? '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-slate-600">{runtimeText(b.runtime) || '—'}</td>
                    <td className="px-5 py-2 text-right">
                      <button type="button" onClick={() => openBrief(b.id, 'start')} className={BTN_SECONDARY}>
                        Open
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

export default function StartScreen() {
  useEffect(() => {
    void loadLists();
  }, []);

  return (
    <div className={PAGE}>
      <div className={COLUMN}>
        <header>
          <h1 className={TITLE}>Script Writing</h1>
          <p className={SUBTITLE}>Read this week&rsquo;s tasks, choose a reference for each, and the engine writes the briefs.</p>
        </header>
        <div className="mt-8">
          <ShotBox />
        </div>
        <Lists />
      </div>
    </div>
  );
}
