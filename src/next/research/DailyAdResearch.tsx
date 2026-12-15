/**
 * Daily Ad Research Agent: the screen.
 * Spec: docs/superpowers/specs/2026-12-10-daily-ad-research-agent.md
 * ("Version 2": Her flow, in her order; Screen).
 *
 * Start page with one request box → the request flies to the top → gears
 * and status lines while the agent works → one block per reference → sort
 * each into Not using or Keeping (drag, buttons or keys) in the bar pinned
 * to the bottom → one Confirm.
 *
 * The conversation and the review live in the module-level session store
 * (src/next/research/researchSession.ts), so a run keeps going when she opens
 * another module; this screen only attaches to it.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CreditReadout, ProxyStatus, ResearchRun, ReviewBucket } from './researchTypes';
import {
  cancel,
  confirmReview,
  discardReview,
  ensureSession,
  getSnapshot,
  loadSamples,
  newConversation,
  resumeOpenRun,
  send,
  setBucket,
  setCandidateFormat,
  subscribe,
} from './researchSession';
import { getLibraryEntry, newestOpenRun } from './researchStore';
import type { AdFormatId } from '../core/adFormats';
import { entryAdFormat, suggestReferenceFormat } from './referenceFormats';
import FormatTag from './ui/FormatTag';
import { getTrendTrackUsage, proxyStatus } from '../core/trendtrackProxy';
import StartHero from './ui/StartHero';
import StatusLine from './ui/StatusLine';
import RequestPill from './ui/RequestPill';
import type { FlipOrigin } from './ui/RequestPill';
import RequestBox from './ui/RequestBox';
import WorkingPanel from './ui/WorkingPanel';
import { ActivityLog, AgentNotes } from './ui/ActivityLog';
import ReferenceBlock from './ui/ReferenceBlock';
import BucketBar from './ui/BucketBar';
import ConfirmSummary from './ui/ConfirmSummary';
import {
  CONFIRM_SUMMARY_ID,
  canResearch,
  connectionState,
  isCreditFloor,
  prefersReducedMotion,
  referenceBrand,
  referenceDomId,
  referenceLabel,
  scrollToReference,
} from './ui/adResearchFormat';
import { BTN_QUIET, BTN_SECONDARY, ERROR_BOX, FOCUS } from './ui/adResearchStyles';

interface Props {
  apiKey: string;
  /** The team password typed at the gate; the TrendTrack proxy checks it. */
  accessCode: string;
  /** Shows a Back button when given (the shell gives none: this is the landing module). */
  onBack?: () => void;
  /** Opens the Reference Library module. */
  onOpenLibrary?: () => void;
}

/** Length of the send transition (the FLIP is 450 ms). */
const SEND_TRANSITION_MS = 480;

/** Unsent text survives leaving the module, like the session does. */
let draftMemo = '';
let refineMemo = '';

export default function DailyAdResearch({ apiKey, accessCode, onBack, onOpenLibrary }: Props) {
  const snap = useSyncExternalStore(subscribe, getSnapshot);

  // ─── Connection ───────────────────────────────────────────────────────────
  const [proxy, setProxy] = useState<ProxyStatus | null>(null);
  const [usage, setUsage] = useState<CreditReadout | null>(null);
  const [checkTick, setCheckTick] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    void (async () => {
      const status = await proxyStatus(accessCode, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setProxy(status);
      const state = connectionState(status);
      if (state === 'connected' || state === 'test') {
        // Start the agent only once TrendTrack can answer.
        void ensureSession(accessCode);
        const credits = await getTrendTrackUsage(accessCode, ctrl.signal);
        if (!ctrl.signal.aborted && credits) setUsage(credits);
      }
    })();
    return () => ctrl.abort();
  }, [accessCode, checkTick]);

  const retryConnection = () => {
    setProxy(null);
    setCheckTick((n) => n + 1);
  };

  const state = connectionState(proxy, snap.error);

  // ─── An open review from before ───────────────────────────────────────────
  const [openRun, setOpenRun] = useState<ResearchRun | null>(null);
  const [openTick, setOpenTick] = useState(0);
  /** Runs discarded on this screen: their closing save may still be on its way. */
  const [discardedIds, setDiscardedIds] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    newestOpenRun().then(
      (run) => {
        if (live) setOpenRun(run && run.candidates.length > 0 ? run : null);
      },
      () => {
        if (live) setOpenRun(null);
      },
    );
    return () => {
      live = false;
    };
  }, [openTick]);

  // ─── Local screen state ───────────────────────────────────────────────────
  const [draft, setDraftState] = useState(() => draftMemo);
  const [refine, setRefineState] = useState(() => refineMemo);
  const setDraft = (text: string) => {
    draftMemo = text;
    setDraftState(text);
  };
  const setRefine = (text: string) => {
    refineMemo = text;
    setRefineState(text);
  };
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [flip, setFlip] = useState<FlipOrigin | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmMsg, setConfirmMsg] = useState<string | null>(null);
  /** The last confirm refusal: shown in the bar, never again above the references. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const [askNew, setAskNew] = useState(false);
  const heroInputRef = useRef<HTMLTextAreaElement | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(
    () => () => {
      for (const t of timers.current) clearTimeout(t);
    },
    [],
  );

  // ─── Derived ──────────────────────────────────────────────────────────────
  const userLines = snap.transcript.filter((e) => e.kind === 'user').map((e) => e.text);
  const assistantTexts = snap.transcript.filter((e) => e.kind === 'assistant').map((e) => e.text);
  const notices = snap.transcript.filter((e) => e.kind === 'notice').map((e) => e.text);
  const running = snap.status === 'running';
  const isSample = snap.origin === 'sample' && snap.run !== null;
  const reviewOpen = snap.review === 'open';
  const confirmed = snap.review === 'confirmed';
  const hasRequest = userLines.length > 0;
  const awaiting = submitted !== null && !hasRequest && snap.status !== 'error';
  const showHero = !hasRequest && !awaiting && !reviewOpen && !confirmed && !isSample;
  const candidates = snap.candidates;
  const credits = snap.credits ?? usage;

  // The tags of references already in the library, so a kept one shows the
  // tag it has (Confirm keeps it unless she picks another).
  const [libraryFormats, setLibraryFormats] = useState<Record<string, AdFormatId | null>>({});
  const inLibraryKeys = candidates
    .filter((c) => c.inLibrary)
    .map((c) => c.key)
    .join('\n');
  useEffect(() => {
    if (!inLibraryKeys) return;
    let alive = true;
    Promise.all(inLibraryKeys.split('\n').map((k) => getLibraryEntry(k).then((e) => [k, e ? entryAdFormat(e) : null] as const)))
      .then((pairs) => {
        if (alive) setLibraryFormats(Object.fromEntries(pairs));
      })
      .catch(() => undefined); // Only a display aid: without it the tag reads "Tag format".
    return () => {
      alive = false;
    };
  }, [inLibraryKeys]);

  const disabledReason = !apiKey
    ? 'No Claude API key is set for this session.'
    : !canResearch(state)
      ? 'TrendTrack is not connected.'
      : running
        ? 'The agent is still working.'
        : null;

  const heroOpenReview =
    openRun && openRun.id !== snap.run?.id && !discardedIds.includes(openRun.id) ? { title: openRun.title || 'Earlier research', count: openRun.candidates.length } : null;

  // The confirm refusal shows in the bar; every other problem above the references.
  const pageError = snap.error && snap.error !== refusal && !(showHero && isCreditFloor(snap.error)) ? snap.error : null;

  // ─── Actions ──────────────────────────────────────────────────────────────
  const later = (fn: () => void, ms: number) => {
    timers.current.push(setTimeout(fn, ms));
  };

  const sendFromHero = () => {
    const text = draft.trim();
    if (!text || disabledReason) return;
    const ta = heroInputRef.current;
    if (ta && !prefersReducedMotion()) {
      const r = ta.getBoundingClientRect();
      const cs = getComputedStyle(ta);
      setFlip({
        left: r.left + parseFloat(cs.paddingLeft || '0'),
        top: r.top + parseFloat(cs.paddingTop || '0') - ta.scrollTop,
        fontSize: parseFloat(cs.fontSize || '17'),
      });
      setLeaving(true);
      later(() => {
        setLeaving(false);
        setFlip(null);
      }, SEND_TRANSITION_MS);
    }
    setSubmitted(text);
    draftMemo = '';
    setConfirmMsg(null);
    void send(text, { apiKey, accessCode });
  };

  const sendRefine = () => {
    const text = refine.trim();
    if (!text || disabledReason) return;
    setRefine('');
    setConfirmMsg(null);
    void send(text, { apiKey, accessCode });
  };

  const resetLocal = () => {
    setSubmitted(null);
    setDraft('');
    setRefine('');
    setConfirmMsg(null);
    setAskNew(false);
    setDragging(false);
    setOpenTick((n) => n + 1);
    window.scrollTo({ top: 0 });
  };

  const startNewResearch = () => {
    if (reviewOpen && !isSample && !askNew) {
      setAskNew(true);
      return;
    }
    if (reviewOpen) {
      const id = snap.run?.id;
      if (id) setDiscardedIds((ids) => [...ids, id]);
      // Read the open reviews again once the closed run is saved.
      void discardReview().then(() => setOpenTick((n) => n + 1));
    } else {
      newConversation();
    }
    resetLocal();
    if (proxy && canResearch(connectionState(proxy))) void ensureSession(accessCode);
  };

  const showSamples = () => {
    if (loadSamples()) {
      setSubmitted(null);
      setConfirmMsg(null);
      window.scrollTo({ top: 0 });
    }
  };

  const continueSorting = async () => {
    const ok = await resumeOpenRun();
    if (ok) window.scrollTo({ top: 0 });
    else setOpenTick((n) => n + 1);
  };

  const onBucket = (key: string, bucket: ReviewBucket, viaKey = false) => {
    setConfirmMsg(null);
    setBucket(key, bucket);
    if (viaKey && bucket !== 'unsorted') {
      // Keyboard sorting moves on to the next unsorted reference.
      const list = getSnapshot().candidates;
      const i = list.findIndex((c) => c.key === key);
      const next = [...list.slice(i + 1), ...list.slice(0, Math.max(0, i))].find((c) => c.bucket === 'unsorted');
      if (next) requestAnimationFrame(() => scrollToReference(next.key));
    } else {
      // A button that sorted (or a chip's x) may have left the page: keep the keys working.
      requestAnimationFrame(() => document.getElementById(referenceDomId(key))?.focus({ preventScroll: bucket !== 'unsorted' }));
    }
  };

  const onConfirm = async () => {
    setConfirming(true);
    const result = await confirmReview();
    setConfirming(false);
    if ('error' in result) {
      setConfirmMsg(result.error);
      setRefusal(result.error);
      return;
    }
    setConfirmMsg(null);
    setOpenTick((n) => n + 1);
    requestAnimationFrame(() => document.getElementById(CONFIRM_SUMMARY_ID)?.focus({ preventScroll: true }));
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };

  // ─── Render ───────────────────────────────────────────────────────────────
  const statusLine = (
    <StatusLine
      state={state}
      status={proxy}
      credits={credits}
      model={snap.model}
      lastError={snap.error}
      noApiKey={!apiKey}
      onRetry={retryConnection}
      onSamples={showSamples}
    />
  );

  const pillText = isSample ? 'A sample review with made-up brands' : (userLines[0] ?? submitted ?? snap.run?.title ?? '');
  const lastConfirm = snap.lastConfirm ?? (confirmed && snap.run ? { kept: snap.run.keptCount, discarded: snap.run.discardedCount, sample: Boolean(snap.run.sample) } : null);
  const canRefine = hasRequest && snap.origin === 'live' && !confirmed;

  return (
    <div className="relative flex min-h-screen flex-col bg-cream">
      <div className="flex items-center justify-between px-6 pt-5">
        {onBack ? (
          <button type="button" onClick={onBack} className={`flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700 ${FOCUS} rounded`}>
            &larr; Back
          </button>
        ) : (
          <span />
        )}
        {!showHero && (
          <span className="font-display text-sm text-slate-500">Daily Ad Research Agent</span>
        )}
      </div>

      {(showHero || leaving) && (
        <div className={leaving ? 'absolute inset-x-0 top-0 z-10' : 'flex-1'}>
          <StartHero
            draft={draft}
            onDraft={setDraft}
            onSend={sendFromHero}
            disabledReason={disabledReason}
            textareaRef={heroInputRef}
            leaving={leaving}
            statusLine={statusLine}
            openReview={heroOpenReview}
            onContinue={() => void continueSorting()}
            error={snap.status === 'error' ? snap.error : null}
          />
        </div>
      )}

      {!showHero && (
        <div className={`mx-auto w-full max-w-4xl flex-1 px-6 pb-12 pt-6 ${leaving ? 'animate-fade-in motion-reduce:animate-none' : ''}`}>
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <RequestPill
                text={pillText}
                tag={isSample ? 'Sample' : null}
                followUps={userLines.slice(1)}
                flipFrom={flip}
              />
            </div>
            <div className="shrink-0 pt-2.5">
              <button type="button" onClick={startNewResearch} className={BTN_SECONDARY}>
                New research
              </button>
            </div>
          </div>

          {askNew && (
            <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-[#ecd0c7] bg-[#fbf1ee] px-4 py-3 text-sm text-slate-700 animate-fade-in motion-reduce:animate-none" role="alert">
              <p className="min-w-0 flex-1">
                Starting new research discards this review. Nothing in it goes to the Reference Library.
              </p>
              <button type="button" onClick={startNewResearch} className={BTN_SECONDARY}>
                Discard and start new research
              </button>
              <button type="button" onClick={() => setAskNew(false)} className={BTN_QUIET}>
                Keep sorting
              </button>
            </div>
          )}

          {snap.origin === 'resumed' && reviewOpen && (
            <p className="mt-3 text-sm text-slate-500">
              This review is from an earlier conversation. Sort what is left and confirm. New research discards it.
            </p>
          )}
          {isSample && reviewOpen && (
            <p className="mt-3 text-sm text-slate-500">
              These are sample references with made-up brands. Sort them to try the review. Confirm saves nothing.
            </p>
          )}

          {canRefine && !running && (
            <div className="mt-3">
              <RequestBox
                size="slim"
                value={refine}
                onChange={setRefine}
                onSend={sendRefine}
                disabledReason={disabledReason}
                label="Ask for more or refine"
                placeholder="Ask for more or refine"
              />
            </div>
          )}

          <div className="mt-6 space-y-5">
            {(running || awaiting) && (
              <WorkingPanel
                activity={snap.activity}
                log={snap.activityLog}
                found={candidates.length}
                startedAt={running ? snap.turnStartedAt : null}
                progress={snap.progress}
                onCancel={cancel}
              />
            )}

            {!running && !awaiting && hasRequest && <ActivityLog log={snap.activityLog} />}

            {!running && <AgentNotes texts={assistantTexts} />}

            {notices.length > 0 && !running && (
              <ul className="space-y-1 text-xs text-slate-500">
                {notices.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            )}

            {pageError && (
              <p className={ERROR_BOX} role="alert">
                {pageError}
              </p>
            )}

            {confirmed && lastConfirm ? (
              <ConfirmSummary
                kept={lastConfirm.kept}
                discarded={lastConfirm.discarded}
                sample={lastConfirm.sample}
                onOpenLibrary={onOpenLibrary}
                onNewResearch={startNewResearch}
              />
            ) : (
              candidates.length > 0 && (
                <section aria-label="References" className="space-y-5 pt-2">
                  <div className="flex items-baseline justify-between gap-4">
                    <h2 className="font-display text-xl font-medium text-navy">
                      {candidates.length} {candidates.length === 1 ? 'reference' : 'references'}
                    </h2>
                    <p className="text-xs text-slate-500">Drag each one into a bucket below, or use its buttons.</p>
                  </div>
                  {candidates.map((c) => (
                    <ReferenceBlock
                      key={c.key}
                      refKey={c.key}
                      ad={c.ad}
                      breakdown={c.breakdown}
                      inLibrary={c.inLibrary}
                      sample={c.sample}
                      animateIn
                      review={{
                        bucket: c.bucket,
                        onBucket: (bucket, viaKey) => onBucket(c.key, bucket, viaKey),
                        onDragStart: () => setDragging(true),
                        onDragEnd: () => setDragging(false),
                        formatTag: (
                          <FormatTag
                            value={c.adFormat !== undefined ? c.adFormat : (libraryFormats[c.key] ?? null)}
                            suggestion={suggestReferenceFormat(c.breakdown)}
                            onChange={(next) => setCandidateFormat(c.key, next)}
                            context={`${referenceBrand(c.breakdown, c.ad)}: ${referenceLabel(c.breakdown)}`}
                          />
                        ),
                      }}
                    />
                  ))}
                </section>
              )
            )}

            {!running && !awaiting && hasRequest && candidates.length === 0 && !confirmed && !pageError && (
              <p className="text-sm text-slate-500">No references came back from this request. Ask for more or refine it above.</p>
            )}
          </div>
        </div>
      )}

      {reviewOpen && candidates.length > 0 && (
        <BucketBar
          candidates={candidates}
          dragging={dragging}
          onDragStart={() => setDragging(true)}
          onDragEnd={() => setDragging(false)}
          onBucket={(key, bucket) => onBucket(key, bucket)}
          onConfirm={() => void onConfirm()}
          confirming={confirming}
          message={confirmMsg}
          confirmBlocked={running ? 'The agent is still working. Wait for it to finish or cancel it, then confirm.' : null}
        />
      )}
    </div>
  );
}
