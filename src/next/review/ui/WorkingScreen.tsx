/**
 * Review, Working: the review's progress lines as they come. She can leave;
 * the engine keeps working and Start offers a way back. When the review is
 * done the editor opens by itself. A review that stopped says why, with
 * "Review again".
 */

import { useEffect, useRef, useState } from 'react';
import { BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY, CARD, ERROR_BOX, PAGE, SUBTITLE, TITLE } from '../../ui/styles';
import { depthName, elapsedWords, statusIsLive, stoppedWords } from '../reviewFormat';
import { attachWorking, detachWorking, reviewAgain, showReview, showStart, stopReview, useReviewSession } from '../reviewSession';
import { NOTE_BOX, STATUS_DOT } from './reviewStyles';

const COLUMN = 'mx-auto max-w-3xl px-6 pb-16 pt-6';

export default function WorkingScreen() {
  const s = useReviewSession();
  const cur = s.current;
  const run = s.run;
  const live = statusIsLive(run.status) && !run.gone;
  const [confirmStop, setConfirmStop] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const listRef = useRef<HTMLOListElement | null>(null);

  useEffect(() => {
    attachWorking();
    return () => detachWorking();
  }, [cur?.reviewId]);

  // The elapsed time: a look every 15 seconds is enough for minutes.
  useEffect(() => {
    if (!live || !cur?.startedAt) return;
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [live, cur?.startedAt]);

  // Keep the newest line in view.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [run.lines.length]);

  // Escape closes the stop question.
  useEffect(() => {
    if (!confirmStop) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConfirmStop(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmStop]);

  if (!cur) {
    return (
      <div className={PAGE}>
        <div className={COLUMN}>
          <button type="button" onClick={showStart} className={BTN_SECONDARY}>
            Back to the briefs
          </button>
        </div>
      </div>
    );
  }

  const name = s.briefs.list.find((b) => b.id === cur.briefId)?.name ?? cur.briefName;
  const elapsed = cur.startedAt ? elapsedWords(now - cur.startedAt) : null;
  const latest = run.lines.length - 1;

  return (
    <div className={PAGE}>
      <div className={COLUMN}>
        <button type="button" onClick={showStart} className={BTN_QUIET}>
          ← All briefs
        </button>
        <header className="mt-3">
          <h1 className={TITLE}>{live ? 'Reviewing' : run.status === 'done' ? 'Reviewed' : 'Review stopped'}</h1>
          <p className={SUBTITLE}>
            <span className="text-slate-700">{name}</span> · {depthName(cur.depth)} review
          </p>
        </header>

        <section className={`${CARD} mt-6 px-5 py-4`} aria-label="Progress">
          <div className="flex flex-wrap items-center gap-3">
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${live ? STATUS_DOT.work : run.status === 'done' ? STATUS_DOT.ok : STATUS_DOT.bad}`}
              aria-hidden="true"
            />
            <p className="min-w-0 flex-1 text-sm text-navy" role="status" aria-live="polite">
              {live ? 'The engine is reading the brief.' : stoppedWords(run.status)}
              {live && elapsed && <span className="ml-2 text-xs text-slate-500">Running for {elapsed}</span>}
            </p>
          </div>

          {run.lines.length > 0 ? (
            <ol ref={listRef} className="mt-3 max-h-[24rem] space-y-1 overflow-y-auto border-t border-cream-border/70 pt-3 text-[13px] text-slate-600">
              {run.lines.map((line, i) => (
                <li key={i} className={`flex gap-3 ${i === latest && live ? 'text-navy' : ''}`}>
                  <span className="w-5 shrink-0 text-right text-xs tabular-nums text-slate-300">{i + 1}</span>
                  <span className="min-w-0">{line}</span>
                </li>
              ))}
            </ol>
          ) : (
            live && <p className="mt-3 border-t border-cream-border/70 pt-3 text-[13px] text-slate-500">The first lines appear here within a minute or two.</p>
          )}

          {run.lost && live && <p className={`${NOTE_BOX} mt-3`}>{run.lost}</p>}
        </section>

        {live && (
          <>
            <p className="mt-4 text-sm text-slate-500">
              You can leave this page. The review keeps running on your Mac, and its suggestions open here when it is done.
              {cur.depth === 'deep' ? ' A deep review takes about three times as long as a standard one.' : ''}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              {!confirmStop ? (
                <button type="button" onClick={() => setConfirmStop(true)} disabled={run.stop.busy} className={BTN_SECONDARY}>
                  Stop the review
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-3" role="group" aria-label="Stop the review?">
                  <span className="text-sm text-slate-700">Stop it? What it has found so far is lost.</span>
                  <button
                    type="button"
                    autoFocus
                    disabled={run.stop.busy}
                    onClick={() => void stopReview().then((ok) => ok && setConfirmStop(false))}
                    className="rounded-lg border border-[#e7c4ba] bg-[#fbefeb] px-3 py-1.5 text-xs font-medium text-[#9a3f26] transition-colors hover:bg-[#f7e3dd] focus:outline-none focus-visible:ring-2 focus-visible:ring-navy/60 focus-visible:ring-offset-2 focus-visible:ring-offset-cream disabled:opacity-50"
                  >
                    {run.stop.busy ? 'Stopping…' : 'Stop the review'}
                  </button>
                  <button type="button" onClick={() => setConfirmStop(false)} className={BTN_QUIET}>
                    Keep going
                  </button>
                </div>
              )}
            </div>
            {run.stop.error && (
              <p className={`${ERROR_BOX} mt-3`} role="alert">
                {run.stop.error}
              </p>
            )}
          </>
        )}

        {!live && run.status === 'done' && (
          <div className="mt-5">
            <button type="button" onClick={showReview} className={BTN_PRIMARY}>
              Open the suggestions
            </button>
          </div>
        )}

        {!live && run.status !== 'done' && (
          <div className={`${run.status === 'cancelled' && !run.gone ? NOTE_BOX : ERROR_BOX} mt-5`} role={run.status === 'cancelled' ? 'status' : 'alert'}>
            <p>
              {run.gone
                ? 'This review is no longer on your Mac. '
                : run.status !== 'cancelled' && run.error
                  ? `${run.error.replace(/\.?$/, '.')} `
                  : ''}
              Nothing in the brief has changed.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button type="button" onClick={reviewAgain} disabled={s.starting} className={BTN_SECONDARY}>
                {s.starting ? 'Starting…' : 'Review again'}
              </button>
              <button type="button" onClick={showStart} className={BTN_QUIET}>
                Back to the briefs
              </button>
            </div>
            {s.startError && <p className="mt-2">{s.startError}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
