/**
 * The editor page both modules open (spec section 6, src/next/editor/):
 * only the full written-out script and the table that holds every script
 * line, visual and on-screen text. Nothing else from the brief.
 *
 * One truth: the brief the engine last returned (briefStore). The written
 * script renders from brief.script, each line naming its row, and the table
 * from brief.rows; a change in either place is one change to that row, sent
 * to the engine, and both places show the engine's answer. Added and deleted
 * rows appear and disappear in both for the same reason.
 *
 * Layout: when the page is wide enough (1,150 px of its own width), the
 * script sits in a left column beside the table, each scrolling on its own,
 * so a 185-row drama can be read and edited side by side and a jump from one
 * to the other never moves the page. Narrower, the script stacks above the
 * table; a jump then offers "Back to where you were".
 *
 * Review mode adds the review's header above the script and each
 * suggestion on its row (reviewStore).
 *
 * A brief the supervisor checked at delivery (brief.supervisionId) shows one
 * quiet line in the top bar in edit mode; it opens that record in review
 * mode on this page, and "Back to editing" closes it again.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useEngineConnection } from '../engine/engineConnection';
import { BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY, CARD, ERROR_BOX, FOCUS, PAGE } from '../ui/styles';
import { clearNotice, exportDocx, loadBrief, undo, useBriefState } from './briefStore';
import { usingStandIn } from './editorClient';
import { formatAndProduct, labelKey } from './editorFormat';
import { loadReview, reloadReview, reviewsOfBrief, useReviewState } from './reviewStore';
import type { SuggestionFilter } from './reviewView';
import { placeSuggestions } from './reviewView';
import { setLinkedRow } from './rowLink';
import BriefTable from './ui/BriefTable';
import type { OpenBox } from './ui/BriefTable';
import FactsStrip from './ui/FactsStrip';
import ReviewHeader from './ui/ReviewHeader';
import ScriptPane from './ui/ScriptPane';
import { cardDomId, lineDomId, reveal, rowDomId, scrollerOf } from './ui/editorDom';

export interface BriefEditorProps {
  briefId: string;
  mode: 'write' | 'review';
  reviewId?: string;
  onBack: () => void;
  /** Write mode: sends this brief to the Review module. */
  onSendToReview?: () => void;
}

/** The page's own width at which the script moves beside the table. */
const WIDE_AT = 1150;
const BAR_H = 'h-[3.25rem]';

// Kept per brief or review across a hidden module (it unmounts): the open box,
// the filter, the opened cards.
const boxMemo = new Map<string, OpenBox | null>();
const filterMemo = new Map<string, SuggestionFilter>();
const expandedMemo = new Map<string, Set<string>>();

export default function BriefEditor({ briefId, mode: givenMode, reviewId: givenReviewId, onBack, onSendToReview }: BriefEditorProps) {
  const state = useBriefState(briefId);
  const { brief } = state;
  const conn = useEngineConnection();
  const standIn = usingStandIn();

  // The supervisor's record of this brief's delivery, opened from the top bar in edit mode.
  const supervisionId = brief?.supervisionId?.trim() || null;
  const [showSupervision, setShowSupervision] = useState(false);
  const supervising = givenMode === 'write' && showSupervision && supervisionId !== null;
  const mode = supervising ? 'review' : givenMode;
  const reviewId = supervising && supervisionId ? supervisionId : givenReviewId;

  // Read again on every open: the engine's copy is the truth (another page may have changed it).
  useEffect(() => {
    void loadBrief(briefId, true);
  }, [briefId]);

  // ─── Review ───────────────────────────────────────────────────────────────
  const inReview = mode === 'review' && Boolean(reviewId);
  const rstate = useReviewState(reviewId ?? '');
  useEffect(() => {
    if (inReview && reviewId) void loadReview(reviewId);
  }, [inReview, reviewId]);
  const review = inReview ? rstate.review : null;
  const reviewDone = review?.status === 'done';

  const memoKey = reviewId ?? briefId;
  const [filter, setFilterState] = useState<SuggestionFilter>(() => filterMemo.get(memoKey) ?? { rank: 'all', openOnly: false });
  const setFilter = (f: SuggestionFilter) => {
    filterMemo.set(memoKey, f);
    setFilterState(f);
  };
  const [expanded, setExpanded] = useState<Set<string>>(() => expandedMemo.get(memoKey) ?? new Set());
  const toggleCard = useCallback(
    (sid: string) => {
      setExpanded((cur) => {
        const next = new Set(cur);
        if (next.has(sid)) next.delete(sid);
        else next.add(sid);
        expandedMemo.set(memoKey, next);
        return next;
      });
    },
    [memoKey],
  );

  const suggestions = reviewDone ? review?.suggestions : undefined;
  const placement = useMemo(
    () => (brief && suggestions ? placeSuggestions(brief, suggestions, filter) : null),
    [brief, suggestions, filter],
  );
  const rowIdByKey = useMemo(() => new Map((brief?.rows ?? []).map((r) => [labelKey(r.label), r.id])), [brief]);

  // ─── Box under a row ──────────────────────────────────────────────────────
  const [box, setBoxState] = useState<OpenBox | null>(() => boxMemo.get(briefId) ?? null);
  const setBox = useCallback(
    (b: OpenBox | null) => {
      boxMemo.set(briefId, b);
      setBoxState(b);
    },
    [briefId],
  );

  // ─── Layout ───────────────────────────────────────────────────────────────
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= WIDE_AT));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ─── Jumping between the script and the table ─────────────────────────────
  const [backTo, setBackTo] = useState<{ el: HTMLElement; top: number } | null>(null);
  const backTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (backTimer.current) clearTimeout(backTimer.current);
    },
    [],
  );

  const jump = useCallback(
    (domId: string, rowId: string, block: ScrollLogicalPosition = 'center') => {
      const target = document.getElementById(domId);
      if (!target) return;
      if (!wide) {
        const scroller = scrollerOf(target);
        setBackTo({ el: scroller, top: scroller.scrollTop });
        if (backTimer.current) clearTimeout(backTimer.current);
        backTimer.current = setTimeout(() => setBackTo(null), 12_000);
      }
      reveal(domId, block);
      setLinkedRow(rowId);
    },
    [wide],
  );
  const showInTable = useCallback((rowId: string) => jump(rowDomId(rowId), rowId), [jump]);
  const showInScript = useCallback((rowId: string) => jump(lineDomId(rowId), rowId), [jump]);
  // While typing in one place on a wide page, keep the other in view (its own column scrolls; the page does not move).
  const onOpenLine = useCallback(
    (rowId: string) => {
      if (wide) reveal(rowDomId(rowId), 'nearest');
    },
    [wide],
  );
  const onOpenCell = useCallback(
    (rowId: string) => {
      if (wide) reveal(lineDomId(rowId), 'nearest');
    },
    [wide],
  );
  const showSuggestion = useCallback(
    (rowId: string) => {
      const list = placement?.under.get(rowId) ?? placement?.after.get(rowId);
      const first = list?.find((p) => p.s.state === 'open') ?? list?.[0];
      if (first) jump(cardDomId(first.s.id), rowId);
      else jump(rowDomId(rowId), rowId);
    },
    [placement, jump],
  );
  // An undo can take back an accepted suggestion: read the review again so its card shows open.
  const undoAndReread = async () => {
    await undo(briefId);
    for (const rid of new Set([...(reviewId ? [reviewId] : []), ...reviewsOfBrief(briefId)])) void reloadReview(rid);
  };
  const goBack = () => {
    if (!backTo) return;
    backTo.el.scrollTo({ top: backTo.top, behavior: 'auto' });
    setBackTo(null);
  };

  // ─── States before the brief is here ──────────────────────────────────────
  if (!brief) {
    return (
      <div ref={rootRef} className={PAGE}>
        <div className="mx-auto max-w-4xl px-6 pt-6">
          <button type="button" onClick={onBack} className={BTN_QUIET}>
            ← Back
          </button>
          {state.load === 'error' ? (
            <div className={`${ERROR_BOX} mt-6`} role="alert">
              <p>The brief did not open. {state.loadError}</p>
              <div className="mt-3 flex gap-3">
                <button type="button" onClick={() => void loadBrief(briefId, true)} className={BTN_SECONDARY}>
                  Try again
                </button>
                <button type="button" onClick={onBack} className={BTN_QUIET}>
                  Go back
                </button>
              </div>
            </div>
          ) : (
            <p className="mt-10 flex items-center gap-2 text-sm text-slate-500" role="status">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-warm-amber motion-reduce:animate-none" aria-hidden="true" />
              Opening the brief…
            </p>
          )}
        </div>
      </div>
    );
  }

  // ─── The page ─────────────────────────────────────────────────────────────
  const offline = !standIn && (conn.status === 'offline' || (conn.status === 'checking' && conn.settled === 'offline'));
  const saving = state.pending > 0;
  const saveWords = state.exporting
    ? 'Preparing the Word document…'
    : state.undoing
      ? 'Undoing…'
      : saving
        ? state.pending > 1
          ? `Saving · ${state.pending - 1} waiting`
          : 'Saving…'
        : 'All changes saved';

  const topBar = (
    <header className={`sticky top-0 z-30 border-b border-cream-border bg-cream/95 backdrop-blur-sm`}>
      <div className={`flex ${BAR_H} items-center gap-3 px-5`}>
        <button type="button" onClick={onBack} className={`${BTN_QUIET} shrink-0`}>
          ← Back
        </button>
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h1 className="truncate font-display text-[20px] leading-none text-navy">{brief.name}</h1>
          <span className="hidden truncate text-xs text-slate-500 sm:inline">{formatAndProduct(brief)}</span>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2.5">
          <span className="hidden text-xs text-slate-500 md:inline" role="status" aria-live="polite">
            {saveWords}
          </span>
          {placement && (
            <span className="hidden text-xs tabular-nums text-slate-500 lg:inline">
              · {placement.open} {placement.open === 1 ? 'suggestion' : 'suggestions'} left
            </span>
          )}
          <button
            type="button"
            onClick={() => void undoAndReread()}
            disabled={!brief.canUndo || state.undoing}
            title={brief.canUndo ? 'Undo the last change' : 'Nothing to undo'}
            className={BTN_SECONDARY}
          >
            Undo
          </button>
          {givenMode === 'write' && supervisionId && (
            <button
              type="button"
              onClick={() => setShowSupervision((v) => !v)}
              aria-pressed={supervising}
              className={`${BTN_QUIET} hidden md:inline`}
            >
              {supervising ? 'Back to editing' : 'The supervisor checked this brief'}
            </button>
          )}
          {mode === 'write' && onSendToReview && (
            <button type="button" onClick={onSendToReview} disabled={saving} className={BTN_SECONDARY}>
              Send to review
            </button>
          )}
          <button type="button" onClick={() => void exportDocx(briefId)} disabled={state.exporting} className={`${BTN_PRIMARY} !px-3 !py-1.5 !text-xs`}>
            {state.exporting ? 'Preparing…' : 'Download brief'}
          </button>
        </div>
      </div>
    </header>
  );

  const notices = (
    <>
      {offline && (
        <p className="mt-2 rounded-lg border border-[#ecd0c7] bg-[#fbf1ee] px-3 py-2 text-xs text-[#9a3f26]" role="alert">
          The engine is not answering. Anything you type stays in its box; press Enter again once the engine is back.
        </p>
      )}
      {state.notice && (
        <p
          className={`mt-2 flex items-start gap-3 rounded-lg px-3 py-2 text-xs ${
            state.notice.tone === 'error' ? 'border border-[#ecd0c7] bg-[#fbf1ee] text-[#9a3f26]' : 'border border-cream-border bg-white text-slate-600'
          }`}
          role={state.notice.tone === 'error' ? 'alert' : 'status'}
        >
          <span className="min-w-0 flex-1">{state.notice.text}</span>
          <button type="button" onClick={() => clearNotice(briefId)} className={BTN_QUIET}>
            Close
          </button>
        </p>
      )}
    </>
  );

  let reviewBlock: ReactNode = null;
  if (inReview) {
    if (rstate.load === 'error') {
      reviewBlock = (
        <div className={ERROR_BOX} role="alert">
          <p>The review did not open. {rstate.loadError}</p>
          <button type="button" onClick={() => reviewId && void loadReview(reviewId, true)} className={`${BTN_SECONDARY} mt-3`}>
            Try again
          </button>
        </div>
      );
    } else if (!review) {
      reviewBlock = (
        <p className="inline-flex items-center gap-2 text-sm text-slate-500" role="status">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-warm-amber motion-reduce:animate-none" aria-hidden="true" />
          Opening the review…
        </p>
      );
    } else if (review.status === 'running') {
      const lines = review.progress.slice(-3);
      reviewBlock = (
        <section className={`${CARD} px-5 py-4`} aria-label="The review is running">
          <p className="inline-flex items-center gap-2 text-sm text-navy" role="status">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-warm-amber motion-reduce:animate-none" aria-hidden="true" />
            The review is still running. Its suggestions appear here when it is done.
          </p>
          {lines.length > 0 && (
            <ol className="mt-2 space-y-0.5 text-xs text-slate-500">
              {lines.map((l, i) => (
                <li key={`${review.progress.length - lines.length + i}`} className="truncate">
                  {l}
                </li>
              ))}
            </ol>
          )}
        </section>
      );
    } else if (review.status !== 'done') {
      reviewBlock = (
        <div className={ERROR_BOX} role="alert">
          <p>
            {review.status === 'cancelled' ? 'The review was stopped before it finished.' : 'The review did not finish.'} {review.error ?? ''}
          </p>
          <p className="mt-1 text-xs">Start it again from the Review page. The brief below can still be edited.</p>
        </div>
      );
    } else if (placement) {
      reviewBlock = (
        <ReviewHeader
          review={review}
          brief={brief}
          placement={placement}
          filter={filter}
          onFilter={setFilter}
          work={rstate.work}
          expanded={expanded}
          onToggle={toggleCard}
          onShowRow={showInTable}
          rowIdByKey={rowIdByKey}
        />
      );
    }
  }

  const reviewProps =
    inReview && reviewId && placement
      ? { id: reviewId, placement, work: rstate.work, expanded, onToggle: toggleCard, onShowRow: showInTable }
      : undefined;

  const script = (
    <ScriptPane
      briefId={briefId}
      brief={brief}
      rows={state.rows}
      flash={state.flash}
      markers={placement?.markers}
      removing={placement?.removing}
      onShowInTable={showInTable}
      onOpenLine={onOpenLine}
      onShowSuggestion={showSuggestion}
    />
  );

  const table = (headClass: string) => (
    <BriefTable
      briefId={briefId}
      brief={brief}
      rows={state.rows}
      flash={state.flash}
      box={box}
      onBox={setBox}
      onShowInScript={showInScript}
      onOpenCell={onOpenCell}
      review={reviewProps}
      headClass={headClass}
    />
  );

  const scriptHeading = (
    <h2 className="mb-3 flex items-baseline gap-3 font-display text-[20px] text-navy">
      The script
      <span className="font-sans text-xs text-slate-400">Click a line to change it; the table changes with it.</span>
    </h2>
  );

  return (
    <div ref={rootRef} className={PAGE}>
      {topBar}
      {wide ? (
        <div className="flex h-[calc(100vh-3.25rem)]">
          <section aria-label="The written script" className="w-[40%] min-w-[24rem] max-w-[40rem] shrink-0 overflow-y-auto border-r border-cream-border px-5 pb-16 pt-3">
            <FactsStrip brief={brief} onShowRow={showInTable} />
            {notices}
            {reviewBlock && <div className="mt-3">{reviewBlock}</div>}
            <div className="mt-5">
              {scriptHeading}
              {script}
            </div>
          </section>
          <section aria-label="The table" className="min-w-0 flex-1 overflow-y-auto px-3 pb-24">
            {table('sticky top-0')}
          </section>
        </div>
      ) : (
        <div className="px-5 pb-24 pt-3">
          <FactsStrip brief={brief} onShowRow={showInTable} />
          {notices}
          {reviewBlock && <div className="mt-3">{reviewBlock}</div>}
          <section aria-label="The written script" className={`${CARD} mt-4 px-5 py-4`}>
            <div className="mx-auto max-w-3xl">
              {scriptHeading}
              {script}
            </div>
          </section>
          <section aria-label="The table" className="mt-6">
            {table('sticky top-[3.25rem]')}
          </section>
        </div>
      )}
      {backTo && (
        <div className="fixed bottom-6 left-1/2 z-40 -translate-x-1/2">
          <button
            type="button"
            onClick={goBack}
            className={`rounded-full border border-cream-border bg-white px-4 py-2 text-xs text-navy shadow-[0_8px_24px_-10px_rgba(30,58,95,0.45)] hover:border-slate-300 ${FOCUS}`}
          >
            Back to where you were
          </button>
        </div>
      )}
    </div>
  );
}
