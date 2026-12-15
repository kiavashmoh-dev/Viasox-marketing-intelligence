/**
 * Script Writing, Tasks: what the engine read from the screenshot, as a
 * table she can correct in every cell; a reference per task (the picker
 * lists only that task's format); the week's note; "Write the briefs",
 * off with its reason until every task has a name and a format.
 */

import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { AD_FORMATS, isAdFormatId } from '../../core/adFormats';
import {
  addTask,
  clearTaskNotice,
  readTasks,
  recheckReferences,
  referenceHold,
  removeTask,
  retryReference,
  setNote,
  setTaskFormat,
  setTaskReference,
  showStart,
  updateTask,
  chooseLibraryFile,
  chooseLibraryWithoutVideo,
  useWritingSession,
  writeBriefs,
} from '../writingSession';
import {
  AWARENESS_OPTIONS,
  MAX_TASKS,
  PRODUCTS,
  columnLabel,
  nameProblem,
  plural,
  referenceSourceWords,
  referenceTitle,
  saveWords,
  writeBlocker,
} from '../writingFormat';
import type { DraftTask, ReferenceSave } from '../writingFormat';
import ReferencePicker from './ReferencePicker';
import { BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY, CARD, ERROR_BOX, FOCUS, PAGE, SUBTITLE, TITLE } from '../../ui/styles';
import { BACK, CELL, CELL_NEEDED, NOTE_BOX, STAGE_DOT, TOP_BAR } from './writingStyles';

interface Props {
  onOpenLibrary: () => void;
}

const TH = 'px-2 pb-2 pt-3 text-left align-bottom text-[11px] font-medium uppercase tracking-wide text-slate-500';

const ACTION = 'rounded text-[11px] font-medium text-navy underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-navy/30';

/** A reference whose video could not be saved: what went wrong, and what she can do, in place. */
function ReferenceProblem({ task, save, onOpen }: { task: DraftTask; save: Extract<ReferenceSave, { state: 'failed' }>; onOpen: (el: HTMLButtonElement) => void }) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const ref = task.reference;
  if (!ref) return null;
  const isLibrary = ref.kind === 'library';
  return (
    <div className="mt-1 rounded-lg border border-[#e7c9bd] bg-[#fbf1ec] px-2.5 py-2 text-[11px] text-[#7a3520]" role="alert">
      <p className="leading-snug">{save.message}</p>
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
        <button type="button" onClick={(e) => onOpen(e.currentTarget)} className={ACTION}>
          Choose another
        </button>
        {isLibrary && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept="video/mp4,video/quicktime,video/*"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) chooseLibraryFile(task.key, f);
              }}
            />
            <button type="button" onClick={() => fileRef.current?.click()} className={ACTION}>
              Upload the video file
            </button>
          </>
        )}
        {isLibrary && save.canGoWithout && (
          <button type="button" onClick={() => chooseLibraryWithoutVideo(task.key)} className={ACTION}>
            Use it without the video
          </button>
        )}
        <button type="button" onClick={() => setTaskReference(task.key, null)} className={ACTION}>
          No reference
        </button>
        <button type="button" onClick={() => retryReference(task.key)} className={ACTION}>
          Try again
        </button>
      </div>
    </div>
  );
}

function ReferenceCell({ task, save, onOpen }: { task: DraftTask; save: ReferenceSave | undefined; onOpen: (el: HTMLButtonElement) => void }) {
  const ref = task.reference;
  if (!task.formatId) {
    return (
      <button type="button" disabled className={`${CELL} cursor-not-allowed text-left text-slate-400`} title="Choose the ad format first">
        Choose the format first
      </button>
    );
  }
  const state = ref ? saveWords(ref, save) : '';
  const saving = save?.state === 'saving';
  const failed = save?.state === 'failed' ? save : null;
  return (
    <div>
      <button
        type="button"
        onClick={(e) => onOpen(e.currentTarget)}
        className={`${CELL} flex items-center gap-2 text-left ${failed ? CELL_NEEDED : ''}`}
        aria-label={ref ? `Reference: ${referenceTitle(ref)}${state ? `, ${state}` : ''}. Change it` : 'Choose a reference'}
      >
        {ref ? (
          <>
            {ref.kind === 'library' && ref.picture && (
              <img src={ref.picture} alt="" className="h-7 w-5 shrink-0 rounded-sm border border-cream-border object-cover" />
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-slate-800">{referenceTitle(ref)}</span>
              <span className="flex items-center gap-1.5 truncate text-[11px] text-slate-500" aria-live="polite">
                {saving && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${STAGE_DOT.work}`} aria-hidden="true" />}
                <span className="truncate">
                  {referenceSourceWords(ref)}
                  {state && <span className={failed ? 'text-[#9a3f26]' : saving ? 'text-navy' : ''}> · {state}</span>}
                </span>
              </span>
            </span>
          </>
        ) : (
          <span className="text-slate-400">No reference · Choose</span>
        )}
      </button>
      {failed && <ReferenceProblem task={task} save={failed} onOpen={onOpen} />}
    </div>
  );
}

function RemoveButton({ task }: { task: DraftTask }) {
  const [asking, setAsking] = useState(false);
  if (asking) {
    return (
      <span className="flex items-center gap-2 whitespace-nowrap" onKeyDown={(e) => e.key === 'Escape' && setAsking(false)}>
        <button type="button" onClick={() => removeTask(task.key)} className="rounded text-xs font-medium text-red-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400" autoFocus>
          Remove
        </button>
        <button type="button" onClick={() => setAsking(false)} className={BTN_QUIET}>
          Keep
        </button>
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={() => setAsking(true)}
      aria-label={`Remove ${task.name.trim() || 'this task'}`}
      title="Remove this task"
      className={`flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-cream hover:text-slate-700 ${FOCUS}`}
    >
      <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
        <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </button>
  );
}

function TaskRow({
  task,
  index,
  others,
  save,
  onPick,
}: {
  task: DraftTask;
  index: number;
  others: string[];
  save: ReferenceSave | undefined;
  onPick: (key: string, el: HTMLButtonElement) => void;
}) {
  const problem = task.name.trim() ? nameProblem(task.name, others) : null;
  const productIsKnown = (PRODUCTS as readonly string[]).includes(task.product);
  const extra = Object.entries(task.columns);
  const name = task.name.trim() || `Task ${index + 1}`;

  return (
    <>
      <tr className="align-top">
        <td className="px-1 py-1">
          <input
            value={task.name}
            onChange={(e) => updateTask(task.key, 'name', e.target.value)}
            placeholder="Task name"
            aria-label={`Task ${index + 1}: name`}
            aria-invalid={!task.name.trim() || Boolean(problem)}
            className={`${CELL} font-medium ${!task.name.trim() || problem ? CELL_NEEDED : ''}`}
          />
          {problem && <p className="px-2 pt-0.5 text-[11px] text-[#9a3f26]">This task {problem}.</p>}
        </td>
        <td className="px-1 py-1">
          <select
            value={task.product}
            onChange={(e) => updateTask(task.key, 'product', e.target.value)}
            aria-label={`${name}: product`}
            className={`${CELL} pr-6 ${task.product ? '' : 'text-slate-400'}`}
          >
            <option value="">Choose</option>
            {PRODUCTS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
            {task.product && !productIsKnown && <option value={task.product}>{task.product} (as read)</option>}
          </select>
        </td>
        <td className="px-1 py-1">
          <input
            value={task.angle}
            onChange={(e) => updateTask(task.key, 'angle', e.target.value)}
            placeholder="Angle"
            aria-label={`${name}: angle`}
            className={CELL}
          />
        </td>
        <td className="px-1 py-1">
          <input
            value={task.medium}
            onChange={(e) => updateTask(task.key, 'medium', e.target.value)}
            placeholder="Medium"
            aria-label={`${name}: medium`}
            className={CELL}
          />
        </td>
        <td className="px-1 py-1">
          <select
            value={task.formatId ?? ''}
            onChange={(e) => setTaskFormat(task.key, isAdFormatId(e.target.value) ? e.target.value : null)}
            aria-label={`${name}: ad format`}
            aria-invalid={!task.formatId}
            className={`${CELL} pr-6 ${task.formatId ? '' : `${CELL_NEEDED} text-slate-500`}`}
          >
            <option value="">{task.formatUnread ? 'Needed: choose' : 'Choose'}</option>
            {AD_FORMATS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </td>
        <td className="px-1 py-1">
          <select
            value={task.awareness}
            onChange={(e) => updateTask(task.key, 'awareness', e.target.value)}
            aria-label={`${name}: awareness (optional)`}
            className={`${CELL} pr-6 ${task.awareness ? '' : 'text-slate-400'}`}
          >
            <option value="">Optional</option>
            {AWARENESS_OPTIONS.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </td>
        <td className="px-1 py-1">
          <ReferenceCell task={task} save={save} onOpen={(el) => onPick(task.key, el)} />
        </td>
        <td className="px-1 py-1.5 text-right">
          <RemoveButton task={task} />
        </td>
      </tr>
      {(extra.length > 0 || task.notice) && (
        <tr>
          <td colSpan={8} className="px-3 pb-2 pt-0">
            {task.notice && (
              <p className="flex items-center gap-3 text-xs text-[#6b5410]" role="status">
                {task.notice}
                <button type="button" onClick={() => clearTaskNotice(task.key)} className={BTN_QUIET}>
                  OK
                </button>
              </p>
            )}
            {extra.length > 0 && (
              <details className="group">
                <summary className={`inline-flex cursor-pointer list-none items-center gap-1 rounded text-xs text-slate-500 hover:text-navy [&::-webkit-details-marker]:hidden ${FOCUS}`}>
                  Other columns ({extra.length})
                  <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true" className="transition-transform group-open:rotate-180">
                    <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </summary>
                <dl className="mt-1.5 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 rounded-lg bg-cream/60 px-3 py-2 text-xs">
                  {extra.map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-slate-500">{columnLabel(k)}</dt>
                      <dd className="whitespace-pre-wrap text-slate-700">{v}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

export default function TasksScreen({ onOpenLibrary }: Props) {
  const s = useWritingSession();
  const [picking, setPicking] = useState<string | null>(null);
  const [askReread, setAskReread] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);

  const blocker = writeBlocker(s.tasks);
  const hold = referenceHold(s);
  const sending = s.sending !== null;
  const waitingToWrite = s.pendingWrite && !sending;

  // Back on this screen: saves still running carry on; saved ones are checked with the engine again.
  useEffect(() => {
    void recheckReferences();
  }, []);
  const pickTask = picking ? s.tasks.find((t) => t.key === picking) : undefined;
  const unread = s.tasks.filter((t) => !t.formatId).length;

  const closePicker = () => {
    setPicking(null);
    requestAnimationFrame(() => opener.current?.focus());
  };

  const add = () => {
    addTask();
    // Put the cursor in the new task's name.
    requestAnimationFrame(() => {
      const names = tableRef.current?.querySelectorAll<HTMLInputElement>('input[aria-label$=": name"]');
      names?.[names.length - 1]?.focus();
    });
  };

  const onNoteKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (!blocker && !hold.needsYou && !sending && !s.pendingWrite) void writeBriefs();
    }
  };

  return (
    <div className={PAGE}>
      <div className={TOP_BAR}>
        <button type="button" onClick={showStart} className={BACK}>
          &larr; Back
        </button>
        <span className="font-display text-sm text-slate-500">Script Writing</span>
      </div>

      <div className="mx-auto max-w-6xl px-6 pb-16 pt-6">
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div>
            <h1 className={TITLE}>This week&rsquo;s tasks</h1>
            <p className={SUBTITLE}>Check what was read and correct any cell. Choose a format and a reference for each task.</p>
          </div>
          <p className="pb-1 text-sm tabular-nums text-slate-500">
            {plural(s.tasks.length, 'task', 'tasks')}
            {unread > 0 && <span className="ml-2 text-[#9a3f26]">· {unread} without a format</span>}
          </p>
        </header>

        {s.intakeProblem && (
          <p className={`${NOTE_BOX} mt-5`} role="status">
            The engine could not read everything: {s.intakeProblem}
          </p>
        )}

        <div className={`${CARD} mt-6 overflow-x-auto px-2 pb-2`}>
          <table ref={tableRef} className="w-full min-w-[1040px] table-fixed border-separate border-spacing-0">
            <colgroup>
              <col className="w-[15%]" />
              <col className="w-[15%]" />
              <col className="w-[14%]" />
              <col className="w-[9%]" />
              <col className="w-[13%]" />
              <col className="w-[12%]" />
              <col className="w-[18%]" />
              <col className="w-[4%]" />
            </colgroup>
            <thead>
              <tr>
                <th className={TH}>
                  Task name
                  <span className="mt-0.5 block text-[10px] font-normal normal-case tracking-normal text-slate-400">The brief is named after it</span>
                </th>
                <th className={TH}>Product</th>
                <th className={TH}>Angle</th>
                <th className={TH}>Medium</th>
                <th className={TH}>Ad format</th>
                <th className={TH}>Awareness</th>
                <th className={TH}>Reference</th>
                <th className={TH}>
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {s.tasks.map((t, i) => (
                <TaskRow
                  key={t.key}
                  task={t}
                  index={i}
                  others={s.tasks.filter((o) => o.key !== t.key).map((o) => o.name)}
                  save={t.reference ? s.saves[t.reference.saveKey] : undefined}
                  onPick={(key, el) => {
                    opener.current = el;
                    setPicking(key);
                  }}
                />
              ))}
            </tbody>
          </table>
          {s.tasks.length === 0 && <p className="px-3 py-6 text-center text-sm text-slate-500">No tasks. Add one, or read a screenshot from the start page.</p>}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-cream-border/70 px-3 pt-2">
            <button type="button" onClick={add} disabled={s.tasks.length >= MAX_TASKS} className={BTN_QUIET}>
              + Add a task
            </button>
            {s.shot &&
              (askReread ? (
                <span className="flex flex-wrap items-center gap-3 text-xs text-slate-700" onKeyDown={(e) => e.key === 'Escape' && setAskReread(false)}>
                  Read the screenshot again? The table is replaced and your changes go.
                  <button
                    type="button"
                    autoFocus
                    onClick={() => {
                      setAskReread(false);
                      void readTasks();
                    }}
                    className={BTN_SECONDARY}
                  >
                    Read it again
                  </button>
                  <button type="button" onClick={() => setAskReread(false)} className={BTN_QUIET}>
                    Keep the table
                  </button>
                </span>
              ) : s.reading ? (
                <span className="flex items-center gap-2 text-xs text-navy" role="status">
                  <span className={`h-1.5 w-1.5 rounded-full ${STAGE_DOT.work}`} aria-hidden="true" />
                  Reading the screenshot again. This can take a minute or two.
                </span>
              ) : (
                <button type="button" onClick={() => setAskReread(true)} className={BTN_QUIET}>
                  Read the screenshot again
                </button>
              ))}
          </div>
          {s.readError && (
            <p className={`${ERROR_BOX} m-3`} role="alert">
              {s.readError}
            </p>
          )}
        </div>

        <section className="mt-8 max-w-3xl">
          <label htmlFor="sw-note" className="font-display text-xl text-navy">
            Anything else for this week?
          </label>
          <p className="mt-1 text-xs text-slate-500">A sale, a rule, a change of plan: the engine reads it for every task.</p>
          <textarea
            id="sw-note"
            value={s.note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={onNoteKey}
            rows={4}
            placeholder="Optional"
            className="mt-3 w-full resize-y rounded-xl border border-cream-border bg-white px-4 py-3 text-sm leading-relaxed text-slate-800 placeholder:text-slate-400 focus:border-navy/35 focus:outline-none focus:ring-2 focus:ring-navy/15"
          />
        </section>

        <div className="mt-6 flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={() => void writeBriefs()}
            disabled={Boolean(blocker) || Boolean(hold.needsYou) || sending || waitingToWrite}
            className={BTN_PRIMARY}
            title={blocker ?? (hold.needsYou ? (hold.words ?? undefined) : 'Write the briefs (⌘Enter in the note)')}
          >
            {sending ? 'Starting…' : waitingToWrite ? hold.words ?? 'Waiting…' : 'Write the briefs'}
          </button>
          {sending ? (
            <span className="flex items-center gap-2 text-sm text-navy" role="status" aria-live="polite">
              <span className={`h-1.5 w-1.5 rounded-full ${STAGE_DOT.work}`} aria-hidden="true" />
              {s.sending}
            </span>
          ) : blocker ? (
            <span className="text-sm text-slate-500">{blocker}</span>
          ) : hold.needsYou ? (
            <span className="text-sm text-[#9a3f26]" role="status">
              {hold.words} Choose what to do in its Reference cell.
            </span>
          ) : waitingToWrite ? (
            <span className="text-sm text-slate-500" role="status" aria-live="polite">
              The briefs start by themselves once {hold.waiting === 1 ? 'it is' : 'they are'} saved.
            </span>
          ) : hold.waiting > 0 ? (
            <span className="text-sm text-slate-500" role="status" aria-live="polite">
              Saving {plural(hold.waiting, 'video', 'videos')}. You can press now: the briefs start once {hold.waiting === 1 ? 'it is' : 'they are'} saved.
            </span>
          ) : (
            <span className="text-sm text-slate-500">
              {plural(s.tasks.length, 'brief', 'briefs')}, {s.tasks.filter((t) => t.reference).length} with a reference.
            </span>
          )}
        </div>

        {s.sendError && (
          <p className={`${ERROR_BOX} mt-4 max-w-3xl`} role="alert">
            {s.sendError}
          </p>
        )}
      </div>

      {pickTask && pickTask.formatId && (
        <ReferencePicker
          task={pickTask}
          formatId={pickTask.formatId}
          onChoose={(ref) => setTaskReference(pickTask.key, ref)}
          onClose={closePicker}
          onOpenLibrary={onOpenLibrary}
        />
      )}
    </div>
  );
}
