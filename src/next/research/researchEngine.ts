/**
 * Daily Ad Research Agent: the engine. One session = one conversation with
 * the agent. Spec: docs/superpowers/specs/2026-12-10-daily-ad-research-agent.md
 *
 * The model's tools are TrendTrack's (run through the trendtrack-proxy
 * Worker) plus record_ad_breakdown, which is run here: it joins the
 * breakdown with an ad TrendTrack returned earlier in the conversation and
 * adds it to the run as an unsorted candidate (Version 2: decisions are
 * staged inside the run record; nothing reaches the Reference Library
 * before Confirm). Nothing here adds selection logic or rules to the skill;
 * this file only moves results between the model, the Worker, the store and
 * the screen.
 */

import { createConversation, runAgentTurn } from '../core/claudeAgent';
import type { AgentConversation, AgentTool, ToolCall, ToolOutcome } from '../core/claudeAgent';
import { callTrendTrackTool, getTrendTrackUsage, listTrendTrackTools } from '../core/trendtrackProxy';
import { extractAds, findAd } from './adExtract';
import { buildSystemBlocks, parseBreakdownInput, RECORD_TOOL_NAME, recordAdBreakdownTool } from './researchPrompt';
import { describeActivity } from './researchActivity';
import { adRead, brandSearched, brandSettled, NO_PROGRESS, searchedBrand } from './researchProgress';
import { getLibraryEntry, libraryKeys, putLibraryEntry, putRun } from './researchStore';
import type {
  Candidate,
  CreditReadout,
  EngineEvent,
  LibraryEntry,
  ResearchAd,
  ResearchProgress,
  ResearchRun,
} from './researchTypes';

const TITLE_MAX = 80;
const SUMMARY_VALUE_MAX = 40;

/** Anything that owns a run record: a live session, or a run restored from
 *  storage (or the sample run) with no conversation behind it. */
export interface RunHolder {
  /** The run record. Replaced (never edited in place) on every change. */
  run: ResearchRun;
}

export interface ResearchSession extends RunHolder {
  readonly conversation: AgentConversation;
  /** The tools as the model sees them, record_ad_breakdown last. */
  readonly tools: AgentTool[];
  /** Every ad TrendTrack returned in this conversation, indexed by adId,
   *  collationId and key. */
  readonly seenAds: Map<string, ResearchAd>;
  /** Ad key and adId → the brand whose search returned it, as the agent typed it.
   *  Brands run ads from pages with other names, which she would not know. */
  readonly adBrands: Map<string, string>;
  /** What the current turn has done so far, for the working card. */
  progress: ResearchProgress;
  model: string | null;
  credits: CreditReadout | null;
  /** The Reference Library's keys: read once at the start, refreshed after
   *  a confirm. Sets each candidate's inLibrary. */
  libraryKeys: Set<string>;
}

export interface SendOptions {
  apiKey: string;
  accessCode: string;
  signal?: AbortSignal;
  onEvent: (event: EngineEvent) => void;
  /** The API call is about to be sent again: text streamed by the failed
   *  attempt will arrive a second time. */
  onRetry?: (reason: string, delayMs: number) => void;
}

function newRunId(): string {
  try {
    return `run_${crypto.randomUUID()}`;
  } catch {
    return `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A fresh run record with an open, empty review. */
export function newRun(opts: { creditsBefore?: number | null; sample?: boolean } = {}): ResearchRun {
  const now = Date.now();
  const run: ResearchRun = {
    id: opts.sample ? `sample_${Date.now().toString(36)}` : newRunId(),
    startedAt: now,
    updatedAt: now,
    title: '',
    model: null,
    transcript: [],
    creditsBefore: opts.creditsBefore ?? null,
    creditsAfter: null,
    status: opts.sample ? 'done' : 'running',
    candidates: [],
    review: 'open',
    confirmedAt: null,
    keptCount: 0,
    discardedCount: 0,
  };
  if (opts.sample) run.sample = true;
  return run;
}

/** The library's keys, or an empty set when the browser storage cannot be
 *  read (research still works; the "already in your library" tag is lost). */
export async function readLibraryKeys(): Promise<Set<string>> {
  try {
    return await libraryKeys();
  } catch (err) {
    console.warn('[researchEngine] could not read the library keys', err);
    return new Set();
  }
}

/**
 * Reads the tool list once (the conversation keeps it fixed, so the prompt
 * prefix stays cached and preserved thinking stays valid), builds the
 * conversation and reads the credits. Throws a plain message when the
 * Worker cannot be used.
 */
export async function startSession(accessCode: string, signal?: AbortSignal): Promise<ResearchSession> {
  const trendTrackTools = await listTrendTrackTools(accessCode, signal);
  const tools: AgentTool[] = [
    ...trendTrackTools.filter((t) => t.name !== RECORD_TOOL_NAME),
    recordAdBreakdownTool,
  ];
  const conversation = createConversation({ system: buildSystemBlocks(), tools });
  const credits = await getTrendTrackUsage(accessCode, signal);
  const keys = await readLibraryKeys();
  const run = newRun({ creditsBefore: credits?.remaining ?? null });
  return {
    conversation,
    tools,
    seenAds: new Map(),
    adBrands: new Map(),
    progress: NO_PROGRESS,
    run,
    model: null,
    credits,
    libraryKeys: keys,
  };
}

/** After a confirm, the same conversation can go on: its next message
 *  starts a new run (and a new review). */
export function startNextRun(session: ResearchSession): void {
  session.run = newRun({ creditsBefore: session.credits?.remaining ?? null });
}

// ─── Saving the run (queued per run, never interleaved) ─────────────────────

const runQueues = new Map<string, Promise<unknown>>();

/**
 * Applies the patch to the holder's run now and queues a write. Writes to
 * the same run go one at a time, in order, and each writes the run as it
 * stands when its turn comes, so the newest state always lands last.
 * Sample runs are never written. Throws when the browser storage fails.
 */
export function saveRun(holder: RunHolder, patch: Partial<ResearchRun> = {}): Promise<ResearchRun> {
  holder.run = { ...holder.run, ...patch };
  const atQueue = holder.run;
  const id = atQueue.id;
  if (atQueue.sample) return Promise.resolve(atQueue);
  const prev = runQueues.get(id) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      // The holder may have moved on to another run: then write what was queued.
      const current = holder.run.id === id ? holder.run : atQueue;
      const saved = await putRun(current);
      if (holder.run.id === id) {
        // Other fields may have moved on while the write was in flight: take only the stamp.
        holder.run = { ...holder.run, updatedAt: saved.updatedAt };
        return holder.run;
      }
      return saved;
    });
  runQueues.set(id, next);
  const cleanup = (): void => {
    if (runQueues.get(id) === next) runQueues.delete(id);
  };
  next.then(cleanup, cleanup);
  return next;
}

/** Waits for every queued write of this run (failures included). */
export async function flushRunSaves(runId: string): Promise<void> {
  const pending = runQueues.get(runId);
  if (pending) await pending.catch(() => undefined);
}

// ─── Review: confirm and discard ────────────────────────────────────────────

export interface ConfirmResult {
  kept: number;
  discarded: number;
  sample: boolean;
}

/**
 * Writes every candidate in Keeping to the library (an entry already there
 * keeps its note and savedAt; its ad and breakdown are updated), then saves
 * the run as confirmed with its counts and no candidates. Sample runs store
 * nothing. Safe to repeat after a failure: nothing is lost and a second run
 * of it rewrites the same entries. Throws a plain message when a write
 * fails; the run stays open in memory and in storage.
 * The caller checks that nothing is unsorted and no turn is running.
 */
export async function confirmRun(holder: RunHolder): Promise<ConfirmResult> {
  const before = holder.run;
  const sample = before.sample === true;
  if (before.review === 'confirmed') {
    return { kept: before.keptCount, discarded: before.discardedCount, sample };
  }
  const keep = before.candidates.filter((c) => c.bucket === 'keep');
  const discarded = before.candidates.length - keep.length;

  if (!sample) {
    let written = 0;
    for (const c of keep) {
      try {
        const existing = await getLibraryEntry(c.key);
        const now = Date.now();
        const entry: LibraryEntry = {
          key: c.key,
          ad: c.ad ?? existing?.ad ?? null,
          breakdown: c.breakdown,
          note: existing?.note ?? '',
          // Her tag from the review wins (null clears it); untouched keeps the library's.
          adFormat: c.adFormat !== undefined ? c.adFormat : (existing?.adFormat ?? null),
          runId: before.id,
          savedAt: existing?.savedAt ?? now,
          updatedAt: now,
        };
        await putLibraryEntry(entry);
        written++;
      } catch (err) {
        throw new Error(
          `Saving to the Reference Library failed after ${written} of ${keep.length} references: ${message(err)}. ` +
            'Nothing was lost and the review is still open. Press Confirm again.',
        );
      }
    }
  }

  try {
    await saveRun(holder, {
      review: 'confirmed',
      confirmedAt: Date.now(),
      keptCount: keep.length,
      discardedCount: discarded,
      candidates: [],
    });
  } catch (err) {
    // Put the open review back, so nothing on screen is lost and Confirm can be pressed again.
    if (holder.run.id === before.id) {
      holder.run = { ...holder.run, review: 'open', confirmedAt: null, keptCount: 0, discardedCount: 0, candidates: before.candidates };
    }
    throw new Error(
      `The references were saved to the Reference Library, but the review could not be closed in this browser: ${message(err)}. ` +
        'Press Confirm again.',
    );
  }
  return { kept: keep.length, discarded, sample };
}

/** Closes the review with nothing kept: every candidate is discarded and
 *  nothing is written to the library. Applied at once; the write is queued. */
export function discardRun(holder: RunHolder): Promise<ResearchRun> {
  return saveRun(holder, {
    review: 'confirmed',
    confirmedAt: Date.now(),
    keptCount: 0,
    discardedCount: holder.run.candidates.length,
    candidates: [],
  });
}

// ─── Tool summaries for the transcript ──────────────────────────────────────

const TEXT_ARG_KEYS = [
  'query',
  'keywords',
  'keyword',
  'brand',
  'brand_name',
  'advertiser',
  'advertiser_name',
  'domain',
  'ad_identifier',
  'collation_id',
  'ad_id',
  'url',
  'name',
  'folder',
];

function shortValue(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim();
    if (!t) return null;
    return t.length > SUMMARY_VALUE_MAX ? `${t.slice(0, SUMMARY_VALUE_MAX - 1)}…` : t;
  }
  if (Array.isArray(v)) {
    const parts = v.filter((x) => typeof x === 'string' && x.trim()).map((x) => String(x).trim());
    return parts.length ? shortValue(parts.join(', ')) : null;
  }
  return null;
}

/** A short human line built from the tool name and its main arguments, for
 *  example: search_ads · "Everyday Dose" · 5 results asked. */
export function summarizeToolCall(name: string, input: Record<string, unknown>): string {
  const parts: string[] = [name];
  if (name === RECORD_TOOL_NAME) {
    const brand = shortValue(input.brand);
    const label = shortValue(input.label);
    if (brand) parts.push(brand);
    if (label) parts.push(label);
    return parts.join(' · ');
  }
  let texts = 0;
  for (const key of TEXT_ARG_KEYS) {
    if (texts >= 2) break;
    const v = shortValue(input[key]);
    if (v) {
      parts.push(`"${v}"`);
      texts++;
    }
  }
  const limit = input.limit ?? input.max_ads;
  if (typeof limit === 'number' && Number.isFinite(limit)) {
    parts.push(`${limit} result${limit === 1 ? '' : 's'} asked`);
  }
  if (typeof input.max_ads_per_brand === 'number') parts.push(`${input.max_ads_per_brand} per brand`);
  return parts.join(' · ');
}

// ─── Tool execution ─────────────────────────────────────────────────────────

/** A later copy of an ad may lack fields an earlier one had: keep them. */
function fillGaps(next: ResearchAd, prev: ResearchAd): ResearchAd {
  const out: ResearchAd = { ...next };
  const keys: Array<keyof ResearchAd> = [
    'collationId',
    'advertiserLogoUrl',
    'mediaUrl',
    'thumbnailUrl',
    'title',
    'body',
    'transcript',
    'cta',
    'landingPageUrl',
  ];
  for (const k of keys) {
    if (out[k] === null && prev[k] !== null) (out as unknown as Record<string, unknown>)[k] = prev[k];
  }
  if (out.mediaType === 'unknown' && prev.mediaType !== 'unknown') out.mediaType = prev.mediaType;
  // A collation id learned from an earlier copy makes it the stable key.
  out.key = out.collationId ?? out.adId;
  return out;
}

function rememberAds(session: ResearchSession, ads: ResearchAd[]): void {
  for (const ad of ads) {
    const prev = session.seenAds.get(ad.key);
    const merged = prev ? fillGaps(ad, prev) : ad;
    session.seenAds.set(merged.key, merged);
    session.seenAds.set(merged.adId, merged);
    if (merged.collationId) session.seenAds.set(merged.collationId, merged);
  }
}

/** The brand she would know the ad by. */
function brandOf(session: ResearchSession, ad: ResearchAd): string {
  return session.adBrands.get(ad.key) ?? session.adBrands.get(ad.adId) ?? ad.brand;
}

/** The ad a scan_ad call opens, when TrendTrack returned it earlier. */
function scannedAd(session: ResearchSession, call: ToolCall): ResearchAd | null {
  const id = call.input.collation_id ?? call.input.ad_identifier;
  return typeof id === 'string' ? findAd(session.seenAds, id) : null;
}

/** Counts a finished TrendTrack call for the working card. */
function noteProgress(session: ResearchSession, call: ToolCall, ads: ResearchAd[], emit: (e: EngineEvent) => void): void {
  const before = session.progress;
  if (call.name === 'search_ads') {
    const brand = searchedBrand(call.input);
    if (brand) {
      for (const ad of ads) session.adBrands.set(ad.key, brand).set(ad.adId, brand);
      session.progress = brandSearched(before, brand);
    }
  } else if (call.name === 'scan_ad') {
    const ad = scannedAd(session, call);
    if (ad) session.progress = adRead(before, ad, brandOf(session, ad));
  }
  if (session.progress !== before) emit({ type: 'progress', progress: session.progress });
}

async function runRecordTool(
  session: ResearchSession,
  call: ToolCall,
  emit: (e: EngineEvent) => void,
): Promise<ToolOutcome> {
  const parsed = parseBreakdownInput(call.input);
  if (!parsed.ok) {
    return {
      content: `The breakdown was not saved. ${parsed.error} Call record_ad_breakdown again with every required field filled in.`,
      isError: true,
    };
  }
  const breakdown = parsed.breakdown;
  if (session.run.review === 'confirmed') {
    // The strategist closed this review while the turn was still running.
    return { content: `The review was already closed, so the breakdown of the ${breakdown.brand} ad was not added.` };
  }
  const ad = findAd(session.seenAds, breakdown.adId);
  const key = ad?.key ?? breakdown.adId;
  const inLibrary = session.libraryKeys.has(key);

  let list = session.run.candidates;
  if (ad && ad.key !== breakdown.adId) {
    // An earlier breakdown of this ad was saved under the id the model gave,
    // before TrendTrack returned the ad: merge it into the ad's real key.
    const raw = breakdown.adId.trim();
    const bare = raw.startsWith('facebook_') ? raw.slice('facebook_'.length) : raw;
    const aliases = [raw, bare, `facebook_${bare}`];
    const alias = list.findIndex((c) => c.ad === null && aliases.includes(c.key));
    if (alias >= 0) {
      list = list.some((c) => c.key === key)
        ? list.filter((_, i) => i !== alias)
        : list.map((c, i) => (i === alias ? { ...c, key, ad } : c));
    }
  }
  const index = list.findIndex((c) => c.key === key);
  let candidate: Candidate;
  let candidates: Candidate[];
  if (index >= 0) {
    // The same ad again in this run: new breakdown, same bucket.
    const prev = list[index];
    candidate = { ...prev, ad: ad ?? prev.ad, breakdown, inLibrary };
    candidates = list.slice();
    candidates[index] = candidate;
  } else {
    candidate = { key, ad, breakdown, bucket: 'unsorted', foundAt: Date.now(), inLibrary };
    candidates = [...list, candidate];
  }
  session.run = { ...session.run, candidates };
  emit({ type: 'candidate', candidate });
  if (candidate.ad) {
    session.progress = brandSettled(session.progress, brandOf(session, candidate.ad));
    emit({ type: 'progress', progress: session.progress });
  }

  try {
    await saveRun(session);
  } catch (err) {
    emit({ type: 'notice', text: `The references found so far could not be saved in this browser: ${message(err)}` });
  }

  const repeat = index >= 0 ? ' It was already in this review, so its breakdown was updated.' : '';
  const library = inLibrary ? " This ad is already in the strategist's Reference Library." : '';
  if (!ad) {
    return {
      content:
        `Recorded the breakdown of the ${breakdown.brand} ad for the strategist's review, but no ad with the id ${breakdown.adId} was returned by TrendTrack in this conversation, so it has no video. ` +
        `Use the id exactly as TrendTrack returned it.${repeat}${library}`,
    };
  }
  return { content: `Recorded the breakdown of the ${breakdown.brand} ad ${key} for the strategist's review.${repeat}${library}` };
}

async function runTrendTrackTool(
  session: ResearchSession,
  call: ToolCall,
  accessCode: string,
  signal: AbortSignal,
  emit: (e: EngineEvent) => void,
): Promise<ToolOutcome> {
  let result: Awaited<ReturnType<typeof callTrendTrackTool>>;
  try {
    result = await callTrendTrackTool(accessCode, call.name, call.input, signal);
  } catch (err) {
    // A cancel must stop the loop, not become a tool answer.
    if (signal.aborted) throw err;
    const text = `TrendTrack could not run ${call.name}. ${message(err)}`;
    emit({ type: 'notice', text });
    return { content: text, isError: true };
  }

  if (result.creditsRemaining !== null) {
    session.credits = { ...(session.credits ?? { used: null, limit: null, periodEnd: null }), remaining: result.creditsRemaining };
    emit({ type: 'credits', remaining: result.creditsRemaining });
  }

  let content = result.text;
  if (!content && result.structured !== null && result.structured !== undefined) {
    content = JSON.stringify(result.structured);
  }

  if (result.isError) {
    emit({ type: 'notice', text: `TrendTrack returned an error for ${call.name}: ${content || 'no details given'}` });
    return { content: content || `TrendTrack returned an error for ${call.name} with no details.`, isError: true };
  }

  const ads = extractAds(call.name, result.structured, result.text);
  rememberAds(session, ads);
  noteProgress(session, call, ads, emit);
  return { content: content || `TrendTrack returned an empty result for ${call.name}.` };
}

// ─── One turn ───────────────────────────────────────────────────────────────

/**
 * Runs one message through the agent: streams the reply, runs the tools it
 * asks for, adds candidates to the run and saves it. Rejects with a plain message on
 * failure or cancel ("Request was cancelled."); the session can take the
 * next message either way.
 */
export async function sendMessage(
  session: ResearchSession,
  text: string,
  opts: SendOptions,
): Promise<{ stopReason: string; finalText: string }> {
  const emit = opts.onEvent;

  if (!session.run.title) {
    const oneLine = text.replace(/\s+/g, ' ').trim();
    session.run = {
      ...session.run,
      title: oneLine.length > TITLE_MAX ? `${oneLine.slice(0, TITLE_MAX - 1)}…` : oneLine,
    };
  }
  try {
    await saveRun(session, { status: 'running' });
  } catch (err) {
    emit({ type: 'notice', text: `The conversation could not be saved in this browser: ${message(err)}` });
  }

  session.progress = NO_PROGRESS;
  emit({ type: 'progress', progress: session.progress });

  const summaries = new Map<string, string>();
  // One reply often writes up every reference, which takes minutes, and its
  // calls only run when it is complete. So each breakdown goes on screen as
  // soon as it is written; its outcome waits here until the call's turn comes
  // and the agent gets the same answer as before.
  const recorded = new Map<string, Promise<ToolOutcome>>();
  const executeTool = (call: ToolCall, signal: AbortSignal): Promise<ToolOutcome> =>
    call.name === RECORD_TOOL_NAME
      ? (recorded.get(call.id) ?? runRecordTool(session, call, emit))
      : runTrendTrackTool(session, call, opts.accessCode, signal, emit);

  const result = await runAgentTurn(session.conversation, text, {
    apiKey: opts.apiKey,
    signal: opts.signal,
    executeTool,
    callbacks: {
      onTextDelta: (delta) => emit({ type: 'text-delta', delta }),
      onAssistantText: (full) => emit({ type: 'assistant-text', text: full }),
      onToolWriting: (name) => {
        if (name === RECORD_TOOL_NAME) emit({ type: 'writing' });
      },
      onToolWritten: (call) => {
        // An ad TrendTrack has not returned yet may still come from a call
        // earlier in this reply: that breakdown waits for its turn.
        if (call.name !== RECORD_TOOL_NAME || !findAd(session.seenAds, String(call.input.ad_id ?? ''))) return;
        recorded.set(call.id, runRecordTool(session, call, emit));
      },
      onToolStart: (call, { index, total }) => {
        const summary = summarizeToolCall(call.name, call.input);
        summaries.set(call.id, summary);
        let activity: string | null = null;
        if (call.name !== RECORD_TOOL_NAME) {
          const ad = call.name === 'scan_ad' ? scannedAd(session, call) : null;
          const line = describeActivity(call.name, call.input, ad ? brandOf(session, ad) : null);
          activity = total > 1 ? `${line} (${index} of ${total})` : line;
        } else if (!recorded.has(call.id)) {
          activity = describeActivity(call.name, call.input);
        }
        emit({ type: 'tool-start', name: call.name, summary, activity });
      },
      onToolEnd: (call, outcome, ms) => {
        const summary = summaries.get(call.id) ?? summarizeToolCall(call.name, call.input);
        emit({ type: 'tool-end', name: call.name, summary, ok: !outcome.isError, ms });
      },
      onModel: (model) => {
        session.model = model;
        session.run = { ...session.run, model };
        emit({ type: 'model', model });
      },
      onRetry: (reason, delayMs) => {
        opts.onRetry?.(reason, delayMs);
        emit({
          type: 'notice',
          text: `The Claude API was busy (${reason}). Trying again in ${Math.round(delayMs / 1000)} seconds.`,
        });
      },
    },
  });

  if (result.stopReason === 'max_tool_rounds') {
    emit({
      type: 'notice',
      text: 'The agent stopped because it used the most tool steps allowed for one message. Send a follow-up message to let it continue.',
    });
  } else if (result.stopReason === 'refusal') {
    emit({ type: 'notice', text: 'The model declined to answer this message. Try wording the request differently.' });
  } else if (result.stopReason === 'max_tokens') {
    emit({ type: 'notice', text: 'The reply was cut off at the output limit. Send a follow-up message to let it continue.' });
  }

  // The turn is over: no signal, a late cancel must not lose the readout.
  const credits = await getTrendTrackUsage(opts.accessCode);
  if (credits) {
    session.credits = credits;
    emit({ type: 'credits', remaining: credits.remaining });
  }
  session.run = { ...session.run, creditsAfter: session.credits?.remaining ?? session.run.creditsAfter };
  try {
    await saveRun(session, { status: 'done' });
  } catch (err) {
    emit({ type: 'notice', text: `The conversation could not be saved in this browser: ${message(err)}` });
  }
  return { stopReason: result.stopReason, finalText: result.finalText };
}
