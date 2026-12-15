/**
 * Script Writing, the batch: one card per task with its stage in words,
 * its last progress lines and, when the engine asks something, the
 * question answered in place. "Stop" asks once. Each finished task opens
 * its brief; "Download all" saves one Word document per brief. A batch that
 * failed or was stopped shows why, and "Try again" lets the engine go on
 * from where it stopped.
 *
 * The batch is read again from the engine whenever this screen is shown,
 * then followed while it runs; the engine keeps working when she leaves.
 */

import { useEffect, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { BatchTaskState, EngineQuestion } from '../../engine/engineTypes';
import {
  answerQuestion,
  attachBatch,
  clearDownloadMessage,
  detachBatch,
  downloadAll,
  openBrief,
  refreshBatch,
  retryBatch,
  showStart,
  stopBatch,
  useWritingSession,
} from '../writingSession';
import {
  STAGE_ORDER,
  STAGE_WORDS,
  batchIsLive,
  batchStatusWords,
  formatWords,
  plural,
  shortDate,
  stageTone,
  taskCountWords,
} from '../writingFormat';
import { BTN_DANGER, BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY, CARD, COLUMN, ERROR_BOX, FOCUS, PAGE, SUBTITLE, TITLE } from '../../ui/styles';
import { BACK, NOTE_BOX, STAGE_DOT, TOP_BAR } from './writingStyles';

const LINES_SHOWN = 3;

// ─── A question ─────────────────────────────────────────────────────────────

function QuestionBox({ q }: { q: EngineQuestion }) {
  const s = useWritingSession();
  const state = s.answers[q.id];
  const busy = Boolean(state?.busy);
  const options = q.options ?? [];
  const [choice, setChoice] = useState<string>('');
  const [text, setText] = useState('');
  const answer = text.trim() || choice;

  const send = () => {
    if (!answer || busy) return;
    void answerQuestion(q.id, answer);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  return (
    <div className="rounded-xl border border-navy/20 bg-navy/[0.03] px-4 py-3" role="group" aria-label="The engine asks">
      <p className="text-[11px] font-medium uppercase tracking-wide text-navy/70">The engine asks</p>
      <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">{q.question}</p>
      {options.length > 0 && (
        <div className="mt-2.5 space-y-1.5" role="radiogroup" aria-label="Choices">
          {options.map((o) => (
            <label key={o} className="flex cursor-pointer items-start gap-2 text-sm text-slate-700">
              <input
                type="radio"
                name={`q-${q.id}`}
                value={o}
                checked={choice === o && !text.trim()}
                onChange={() => {
                  setChoice(o);
                  setText('');
                }}
                disabled={busy}
                className="mt-1 accent-[#1e3a5f]"
              />
              <span>{o}</span>
            </label>
          ))}
        </div>
      )}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        disabled={busy}
        rows={2}
        aria-label={options.length ? 'Or write your own answer' : 'Your answer'}
        placeholder={options.length ? 'Or write your own answer' : 'Your answer'}
        className="mt-2.5 w-full resize-y rounded-lg border border-cream-border bg-white px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:border-navy/35 focus:outline-none focus:ring-2 focus:ring-navy/15 disabled:opacity-60"
      />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button type="button" onClick={send} disabled={!answer || busy} className={`${BTN_PRIMARY} !px-3 !py-1.5 !text-xs`}>
          {busy ? 'Sending…' : 'Answer'}
        </button>
        <span className="text-xs text-slate-500">{busy ? 'The engine carries on once it has your answer.' : 'Enter sends; Shift+Enter makes a new line.'}</span>
      </div>
      {state?.error && (
        <p className="mt-2 text-xs text-red-700" role="alert">
          {state.error}
        </p>
      )}
    </div>
  );
}

// ─── A task ─────────────────────────────────────────────────────────────────

function StageMarks({ status }: { status: BatchTaskState['status'] }) {
  const reached = STAGE_ORDER.indexOf(status);
  if (status === 'failed' || status === 'question' || reached < 0) return null;
  return (
    <span className="flex items-center gap-1" aria-hidden="true">
      {STAGE_ORDER.slice(1).map((st, i) => (
        <span key={st} className={`h-1 w-4 rounded-full ${i + 1 <= reached ? (status === 'delivered' ? 'bg-warm-sage' : 'bg-warm-amber/80') : 'bg-cream-border'}`} />
      ))}
    </span>
  );
}

function TaskCard({ task, lines, question }: { task: BatchTaskState; lines: string[]; question: EngineQuestion | null }) {
  const tone = stageTone(task.status);
  const shown = lines.slice(-LINES_SHOWN);
  const stoppedWhy = task.status === 'failed' && task.error && task.error.trim() !== 'Stopped.' ? task.error : null;
  const meta = [formatWords(task.formatId), task.product].filter(Boolean).join(' · ');

  return (
    <li className={`${CARD} px-5 py-4`} aria-label={task.name}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-medium text-navy" title={task.name}>
            {task.name}
          </h3>
          {meta && <p className="text-xs text-slate-500">{meta}</p>}
        </div>
        <StageMarks status={task.status} />
        <span className="flex items-center gap-2 text-sm text-slate-700" role="status">
          <span className={`h-1.5 w-1.5 rounded-full ${STAGE_DOT[tone]}`} aria-hidden="true" />
          {STAGE_WORDS[task.status]}
        </span>
        {task.status === 'delivered' && task.briefId && (
          <button type="button" onClick={() => openBrief(task.briefId as string, 'batch')} className={`${BTN_PRIMARY} !px-3 !py-1.5 !text-xs`}>
            Open the brief
          </button>
        )}
      </div>

      {shown.length > 0 && task.status !== 'delivered' && (
        <ol className="mt-2.5 space-y-0.5 border-l-2 border-cream-border pl-3 text-[13px] leading-snug text-slate-600" aria-label="Last steps">
          {shown.map((l, i) => (
            <li key={`${lines.length - shown.length + i}`} className={i < shown.length - 1 ? 'text-slate-400' : ''}>
              {l}
            </li>
          ))}
        </ol>
      )}

      {stoppedWhy && <p className="mt-2 text-sm text-[#9a3f26]">{stoppedWhy}</p>}

      {question && (
        <div className="mt-3">
          <QuestionBox q={question} />
        </div>
      )}
    </li>
  );
}

// ─── Stop ───────────────────────────────────────────────────────────────────

function StopControl() {
  const s = useWritingSession();
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" onClick={() => setAsking(true)} disabled={s.stop.busy} className={BTN_SECONDARY}>
        Stop
      </button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-3 text-sm text-slate-700" role="group" aria-label="Stop the run" onKeyDown={(e) => e.key === 'Escape' && setAsking(false)}>
      Stop the run? Briefs already written stay.
      <button
        type="button"
        autoFocus
        disabled={s.stop.busy}
        onClick={async () => {
          const ok = await stopBatch();
          if (ok) setAsking(false);
        }}
        className={BTN_DANGER}
      >
        {s.stop.busy ? 'Stopping…' : 'Stop the run'}
      </button>
      <button type="button" onClick={() => setAsking(false)} disabled={s.stop.busy} className={BTN_QUIET}>
        Keep going
      </button>
    </span>
  );
}

// ─── Try again ──────────────────────────────────────────────────────────────

function RetryPanel({ reason, canRetry }: { reason: string | null; canRetry: boolean }) {
  const s = useWritingSession();
  const busy = s.retry.busy;
  return (
    <div className="mt-5 rounded-xl border border-[#e7c4ba] bg-[#fbefeb] px-4 py-3" role="group" aria-label="The run stopped">
      <p className="text-sm font-medium text-[#9a3f26]">The run stopped before every brief was finished.</p>
      {reason && <p className="mt-1 text-sm leading-relaxed text-slate-700">{reason}</p>}
      {canRetry && (
        <div className="mt-2.5 flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => void retryBatch()} disabled={busy} className={`${BTN_PRIMARY} !px-3 !py-1.5 !text-xs`}>
            {busy ? 'Starting again…' : 'Try again'}
          </button>
          <span className="text-xs text-slate-500">The engine goes on from where it stopped. Briefs already finished stay.</span>
        </div>
      )}
      {s.retry.error && (
        <p className="mt-2 text-xs text-red-700" role="alert">
          {s.retry.error}
        </p>
      )}
    </div>
  );
}

// ─── The page ───────────────────────────────────────────────────────────────

export default function BatchScreen() {
  const s = useWritingSession();
  const b = s.batch;

  useEffect(() => {
    attachBatch();
    return () => detachBatch();
  }, [s.batchId]);

  const live = batchIsLive(b?.status);
  const delivered = b ? b.tasks.filter((t) => t.status === 'delivered' && t.briefId).length : 0;
  const open = b ? b.questions.filter((q) => !q.answered) : [];
  const taskNames = new Set(b?.tasks.map((t) => t.name) ?? []);
  const batchQuestions = open.filter((q) => !q.task || !taskNames.has(q.task));
  const questionFor = (name: string) => open.find((q) => q.task === name) ?? null;
  const dl = s.download;

  return (
    <div className={PAGE}>
      <div className={TOP_BAR}>
        <button type="button" onClick={showStart} className={BACK}>
          &larr; Back
        </button>
        <span className="font-display text-sm text-slate-500">Script Writing</span>
      </div>

      <div className={COLUMN}>
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h1 className={TITLE}>This week&rsquo;s briefs</h1>
            <p className={SUBTITLE}>
              {b ? (
                <>
                  {shortDate(b.createdAt)}
                  {' · '}
                  <span className={live ? 'text-navy' : ''}>{batchStatusWords(b.status)}</span>
                  {b.tasks.length > 0 && ` · ${taskCountWords(b.tasks)}`}
                </>
              ) : (
                'Reading the batch'
              )}
            </p>
          </div>
          {b && (
            <div className="flex flex-wrap items-center gap-3">
              {live && <StopControl />}
              {delivered > 0 && (
                <button type="button" onClick={() => void downloadAll()} disabled={dl.busy} className={BTN_SECONDARY} title="One Word document per finished brief">
                  {dl.busy ? `Saving ${dl.done + 1} of ${dl.total}…` : `Download all (${delivered})`}
                </button>
              )}
            </div>
          )}
        </header>

        {live && (
          <p className={`${NOTE_BOX} mt-5`}>
            This takes a while. You can leave this page: the engine keeps working on your Mac, and this page shows where things stand when you come back.
          </p>
        )}

        {s.following === 'reconnecting' && (
          <p className="mt-3 flex items-center gap-2 text-xs text-slate-500" role="status">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-slate-300 motion-reduce:animate-none" aria-hidden="true" />
            Lost touch with the engine for a moment. Reconnecting.
          </p>
        )}

        {s.batchError && (
          <div className={`${ERROR_BOX} mt-5 flex flex-wrap items-center gap-3`} role="alert">
            <p className="min-w-0 flex-1">{s.batchError}</p>
            <button type="button" onClick={refreshBatch} className={BTN_SECONDARY}>
              Try again
            </button>
          </div>
        )}

        {b && !live && b.tasks.some((t) => t.status === 'failed') && (b.canRetry || ((b.status === 'failed' || b.status === 'cancelled') && b.error)) && (
          <RetryPanel reason={b.error ?? null} canRetry={Boolean(b.canRetry)} />
        )}

        {s.stop.error && (
          <p className={`${ERROR_BOX} mt-5`} role="alert">
            {s.stop.error}
          </p>
        )}

        {dl.message && (
          <p
            className={`mt-5 flex flex-wrap items-center gap-3 rounded-lg px-3 py-2 text-sm ${dl.tone === 'error' ? 'border border-red-200 bg-red-50 text-red-800' : 'border border-[#cddcc6] bg-[#f0f5ed] text-[#3f6237]'}`}
            role={dl.tone === 'error' ? 'alert' : 'status'}
          >
            <span className="min-w-0 flex-1">{dl.message}</span>
            <button type="button" onClick={clearDownloadMessage} className={BTN_QUIET}>
              OK
            </button>
          </p>
        )}

        {!b && s.batchState !== 'error' && (
          <p className="mt-10 flex items-center gap-2 text-sm text-slate-500" role="status">
            <span className={`h-1.5 w-1.5 rounded-full ${STAGE_DOT.work}`} aria-hidden="true" />
            Reading the batch from the engine
          </p>
        )}

        {batchQuestions.length > 0 && (
          <div className="mt-6 space-y-3">
            {batchQuestions.map((q) => (
              <QuestionBox key={q.id} q={q} />
            ))}
          </div>
        )}

        {b && (
          <ul className="mt-6 space-y-3" aria-label="Tasks">
            {b.tasks.map((t) => (
              <TaskCard key={t.name} task={t} lines={s.taskLines[t.name] ?? t.lines ?? []} question={questionFor(t.name)} />
            ))}
          </ul>
        )}

        {b && s.generalLines.length > 0 && live && (
          <details className="mt-6 rounded-xl border border-cream-border bg-white/60">
            <summary className={`cursor-pointer list-none rounded-xl px-4 py-2.5 text-xs text-slate-500 hover:text-navy [&::-webkit-details-marker]:hidden ${FOCUS}`}>
              What the engine is doing ({plural(s.generalLines.length, 'line', 'lines')})
            </summary>
            <ol className="space-y-0.5 border-t border-cream-border/70 px-4 py-2.5 text-[13px] text-slate-600">
              {s.generalLines.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ol>
          </details>
        )}

        {b && !live && delivered === 0 && !b.canRetry && (
          <p className="mt-6 text-sm text-slate-500">No brief was finished in this batch. Start a new one from the start page.</p>
        )}
      </div>
    </div>
  );
}
