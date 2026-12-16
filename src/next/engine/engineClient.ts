/**
 * The browser's only door to the engine (the helper on her Mac).
 * Spec: docs/superpowers/specs/2026-12-14-writing-and-review-modules.md, section 5.
 *
 * One typed method per call. The bearer token goes on every call. Every
 * failure is an EngineError with a code and a sentence she can read; a
 * network failure is 'offline'. A call the caller aborts rethrows the
 * abort error (check with isAbortError).
 *
 * Events are read with fetch and a stream reader (EventSource cannot send
 * the token), resumed after the last event id seen, with backoff, until the
 * stream says it is done or the caller's signal aborts.
 */

import type { AdFormatId } from '../core/adFormats';
import { EngineError, engineErrorFromResponse, isAbortError, toEngineError } from './engineErrors';
import { createSseParser, toProgressEvent } from './engineEvents';
import type {
  BatchDetail,
  BatchSummary,
  BatchTaskInput,
  Brief,
  BriefOp,
  BriefSummary,
  DiskReference,
  EngineHealth,
  IntakeResult,
  ProgressEvent,
  ReferenceSaved,
  ReferenceSource,
  ReferenceState,
  RegenRequest,
  RegenResult,
  Review,
  ReviewSuggestion,
  SetAction,
  SetResult,
  SuggestionAction,
  SuggestionResult,
  UndoResult,
} from './engineTypes';

export interface EngineClientOptions {
  baseUrl: string;
  token: string;
  /** For tests: the fetch to use. */
  fetchImpl?: typeof fetch;
}

export interface EventStreamOptions {
  /** Told when the stream is open, or waiting to reconnect. */
  onState?: (state: 'open' | 'reconnecting') => void;
  /** Resume after this event id (e.g. after a reload). */
  after?: number;
}

/** Per-call ceilings, in milliseconds. */
export const ENGINE_TIMEOUTS = {
  health: 5_000,
  read: 15_000,
  write: 30_000,
  upload: 180_000,
  /** Reading the screenshot runs the engine (the helper allows it four minutes). */
  intake: 300_000,
  export: 120_000,
  /** Sending a reference: the engine downloads a library video at once (it allows itself three minutes for that). */
  reference: 300_000,
  /** An accept as written: the engine checks the brief before and after the change. */
  accept: 120_000,
  /** Regenerate and accept-with-note answer when the engine is done: a generous ceiling only. */
  long: 900_000,
} as const;

const BACKOFF_START_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

type Body =
  | { kind: 'none' }
  | { kind: 'json'; value: unknown }
  | { kind: 'bytes'; value: Blob; type: string };

interface CallOptions {
  body?: Body;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** The file name from a Content-Disposition header (UTF-8 form first). */
export function fileNameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      /* fall through to the plain form */
    }
  }
  const plain = /filename\s*=\s*"([^"]*)"|filename\s*=\s*([^;]+)/.exec(header);
  const name = plain ? (plain[1] ?? plain[2] ?? '').trim() : '';
  return name || null;
}

/** A name safe to save as, ending in .docx. */
function docxName(name: string): string {
  const printable = Array.from(name, (ch) => (ch.charCodeAt(0) < 32 ? ' ' : ch)).join('');
  const clean = printable.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'brief';
  return /\.docx$/i.test(clean) ? clean : `${clean}.docx`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** `{key: [...]}` or a bare array → the array. */
function listOf<T>(json: unknown, key: string): T[] {
  if (Array.isArray(json)) return json as T[];
  if (isRecord(json) && Array.isArray(json[key])) return json[key] as T[];
  throw new EngineError('failed', 'The engine answered in a form this page does not understand. Update the engine and the app together.');
}

/** `{key: value}` or the value itself → the value. */
function unwrap<T>(json: unknown, key: string): T {
  if (isRecord(json) && isRecord(json[key])) return json[key] as T;
  if (isRecord(json)) return json as T;
  throw new EngineError('failed', 'The engine answered in a form this page does not understand. Update the engine and the app together.');
}

function idOf(json: unknown, key: string): string {
  if (isRecord(json) && typeof json[key] === 'string' && json[key]) return json[key] as string;
  throw new EngineError('failed', 'The engine did not say what it created. Try again.');
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function abortErrorFrom(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Aborted', 'AbortError');
}

export function createEngineClient({ baseUrl, token, fetchImpl }: EngineClientOptions) {
  const base = baseUrl.replace(/\/+$/, '');
  const doFetch: typeof fetch = fetchImpl ?? ((input, init) => fetch(input, init));

  function headers(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = { Accept: 'application/json', ...extra };
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }

  /** One request. Resolves with an ok Response; throws EngineError otherwise. */
  async function request(method: string, path: string, opts: CallOptions): Promise<Response> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, opts.timeoutMs);
    const outer = opts.signal;
    const onOuterAbort = () => controller.abort();
    if (outer) {
      if (outer.aborted) {
        clearTimeout(timer);
        throw abortErrorFrom(outer);
      }
      outer.addEventListener('abort', onOuterAbort, { once: true });
    }
    const body = opts.body ?? { kind: 'none' };
    const init: RequestInit = { method, signal: controller.signal, cache: 'no-store' };
    if (body.kind === 'json') {
      init.headers = headers({ 'Content-Type': 'application/json' });
      init.body = JSON.stringify(body.value);
    } else if (body.kind === 'bytes') {
      init.headers = headers({ 'Content-Type': body.type || 'application/octet-stream' });
      init.body = body.value;
    } else {
      init.headers = headers();
    }
    try {
      const res = await doFetch(`${base}${path}`, init);
      if (!res.ok) {
        let parsed: unknown = null;
        try {
          parsed = await res.json();
        } catch {
          parsed = null;
        }
        throw engineErrorFromResponse(res.status, parsed);
      }
      return res;
    } catch (err) {
      if (outer?.aborted) throw abortErrorFrom(outer);
      if (timedOut) {
        throw new EngineError(
          'failed',
          'The engine took too long to answer. Check its window on your Mac, then try again.',
        );
      }
      if (isAbortError(err)) throw err;
      throw toEngineError(err);
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onOuterAbort);
    }
  }

  async function json(method: string, path: string, opts: CallOptions): Promise<unknown> {
    const res = await request(method, path, opts);
    const text = await res.text();
    if (!text.trim()) return {};
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new EngineError('failed', 'The engine sent an answer this page could not read. Try again.');
    }
  }

  const get = (path: string, signal?: AbortSignal, timeoutMs: number = ENGINE_TIMEOUTS.read) =>
    json('GET', path, { timeoutMs, signal });
  const post = (path: string, value: unknown, signal?: AbortSignal, timeoutMs: number = ENGINE_TIMEOUTS.write) =>
    json('POST', path, { body: { kind: 'json', value }, timeoutMs, signal });
  const upload = (path: string, file: Blob, signal?: AbortSignal, timeoutMs: number = ENGINE_TIMEOUTS.upload) =>
    json('POST', path, { body: { kind: 'bytes', value: file, type: file.type }, timeoutMs, signal });

  const seg = (id: string) => encodeURIComponent(id);

  /**
   * Reads a job's events until it says it is done or the signal aborts.
   * Reconnects with backoff after a dropped connection or a passing engine
   * failure, resuming after the last event id. Stops with an EngineError
   * when the job is gone or the code is refused.
   */
  async function readEvents(
    path: string,
    onEvent: (event: ProgressEvent) => void,
    signal: AbortSignal,
    opts: EventStreamOptions = {},
  ): Promise<void> {
    let lastId = opts.after ?? 0;
    let attempt = 0;
    let retryHint = BACKOFF_START_MS;
    for (;;) {
      if (signal.aborted) return;
      let done = false;
      try {
        const url = `${base}${path}${lastId > 0 ? `?after=${lastId}` : ''}`;
        const res = await doFetch(url, {
          method: 'GET',
          headers: headers({ Accept: 'text/event-stream' }),
          signal,
          cache: 'no-store',
        });
        if (!res.ok) {
          let parsed: unknown = null;
          try {
            parsed = await res.json();
          } catch {
            parsed = null;
          }
          // The catch below stops on a gone job or a refused code, and retries anything else.
          throw engineErrorFromResponse(res.status, parsed);
        }
        if (!res.body) throw new EngineError('failed', 'The engine did not send its progress.');
        opts.onState?.('open');
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        const parser = createSseParser((frame) => {
          if (frame.retry !== null) retryHint = Math.max(250, frame.retry);
          if (frame.id !== null && /^\d+$/.test(frame.id)) lastId = Math.max(lastId, Number(frame.id));
          const ev = toProgressEvent(frame);
          if (!ev) return;
          attempt = 0;
          if (ev.type === 'done') done = true;
          onEvent(ev);
        });
        try {
          while (!done) {
            const { value, done: ended } = await reader.read();
            if (ended) break;
            parser.push(decoder.decode(value, { stream: true }));
          }
        } finally {
          parser.end();
          if (done) {
            try {
              await reader.cancel();
            } catch {
              /* already closed */
            }
          }
        }
        if (done) return;
      } catch (err) {
        if (signal.aborted) return;
        const e = isAbortError(err) ? null : toEngineError(err);
        if (e && (e.code === 'not_found' || e.code === 'unauthorised' || e.code === 'bad_request')) throw e;
      }
      if (signal.aborted) return;
      opts.onState?.('reconnecting');
      const wait = Math.min(BACKOFF_MAX_MS, retryHint * 2 ** attempt);
      attempt = Math.min(attempt + 1, 10);
      try {
        await sleep(wait, signal);
      } catch {
        return;
      }
    }
  }

  /** POST /references, with all the engine said. */
  async function saveReference(ref: ReferenceSource, signal?: AbortSignal): Promise<ReferenceSaved> {
    let res: unknown;
    if (ref.source === 'upload') {
      const name = ref.fileName ?? (ref.file instanceof File ? ref.file.name : '');
      // The engine keeps the format (so the reference is listed under it later) and a title.
      const params = new URLSearchParams({ source: 'upload' });
      if (name) params.set('name', name);
      if (ref.format) params.set('format', ref.format);
      if (ref.title) params.set('title', ref.title);
      if (ref.into) params.set('into', ref.into);
      res = await upload(`/references?${params.toString()}`, ref.file, signal, ENGINE_TIMEOUTS.reference);
    } else {
      // A library reference's video is fetched by the engine at once: allow for it.
      res = await post('/references', ref, signal, ENGINE_TIMEOUTS.reference);
    }
    const refId = idOf(res, 'refId');
    const r = isRecord(res) ? res : {};
    return {
      refId,
      reused: r.reused === true,
      hasVideo: typeof r.hasVideo === 'boolean' ? r.hasVideo : null,
      bytes: typeof r.bytes === 'number' ? r.bytes : null,
    };
  }

  return {
    baseUrl: base,

    /** GET /health */
    async health(signal?: AbortSignal): Promise<EngineHealth> {
      return (await get('/health', signal, ENGINE_TIMEOUTS.health)) as EngineHealth;
    },

    /** POST /intake/screenshot: reads the week's Asana screenshot into tasks. */
    async intakeScreenshot(file: Blob, signal?: AbortSignal): Promise<IntakeResult> {
      const res = await upload('/intake/screenshot', file, signal, ENGINE_TIMEOUTS.intake);
      const tasks = listOf<IntakeResult['tasks'][number]>(res, 'tasks');
      const out: IntakeResult = { tasks };
      if (isRecord(res) && typeof res.intakeId === 'string') out.intakeId = res.intakeId;
      if (isRecord(res) && typeof res.problem === 'string' && res.problem) out.problem = res.problem;
      return out;
    },

    /** GET /references?format=<id>: the references on disk for one format. */
    async listReferences(formatId: AdFormatId, signal?: AbortSignal): Promise<DiskReference[]> {
      return listOf<DiskReference>(await get(`/references?format=${encodeURIComponent(formatId)}`, signal), 'references');
    },

    /** POST /references: registers a reference for a batch → its refId. */
    async addReference(ref: ReferenceSource, signal?: AbortSignal): Promise<string> {
      return (await saveReference(ref, signal)).refId;
    },

    /** POST /references, with all the engine said (reused, has a video, size). */
    saveReference,

    /** GET /references/:id: a registered reference's state. */
    async getReference(refId: string, signal?: AbortSignal): Promise<ReferenceState> {
      const r = unwrap<Record<string, unknown>>(await get(`/references/${encodeURIComponent(refId)}`, signal), 'reference');
      return {
        id: typeof r.id === 'string' ? r.id : refId,
        saving: r.saving === true,
        hasVideo: r.hasVideo === true,
        bytes: typeof r.bytes === 'number' ? r.bytes : null,
        seconds: typeof r.seconds === 'number' ? r.seconds : null,
      };
    },

    /** POST /batches: starts the week's run → its batchId. */
    async createBatch(input: { tasks: BatchTaskInput[]; note: string }, signal?: AbortSignal): Promise<string> {
      return idOf(await post('/batches', input, signal), 'batchId');
    },

    /** GET /batches */
    async listBatches(signal?: AbortSignal): Promise<BatchSummary[]> {
      return listOf<BatchSummary>(await get('/batches', signal), 'batches');
    },

    /** GET /batches/:id */
    async getBatch(id: string, signal?: AbortSignal): Promise<BatchDetail> {
      return unwrap<BatchDetail>(await get(`/batches/${seg(id)}`, signal), 'batch');
    },

    /** GET /batches/:id/events: resolves when the run is done or the signal aborts. */
    batchEvents(id: string, onEvent: (event: ProgressEvent) => void, signal: AbortSignal, opts?: EventStreamOptions): Promise<void> {
      return readEvents(`/batches/${seg(id)}/events`, onEvent, signal, opts);
    },

    /** POST /batches/:id/answer: her answer resumes the run → the batch as it is now. */
    async answerQuestion(batchId: string, questionId: string, answer: string, signal?: AbortSignal): Promise<BatchDetail> {
      return unwrap<BatchDetail>(await post(`/batches/${seg(batchId)}/answer`, { questionId, answer }, signal), 'batch');
    },

    /** POST /batches/:id/cancel: stops the run; delivered briefs stay → the batch as it is now. */
    async cancelBatch(id: string, signal?: AbortSignal): Promise<BatchDetail> {
      return unwrap<BatchDetail>(await post(`/batches/${seg(id)}/cancel`, {}, signal), 'batch');
    },

    /**
     * POST /batches/:id/retry: a failed or stopped batch goes on from where it stopped (the engine resumes
     * the run's session; delivered briefs stay) → the batch as it is now, running again.
     */
    async retryBatch(id: string, signal?: AbortSignal): Promise<BatchDetail> {
      return unwrap<BatchDetail>(await post(`/batches/${seg(id)}/retry`, {}, signal), 'batch');
    },

    /** GET /briefs */
    async listBriefs(signal?: AbortSignal): Promise<BriefSummary[]> {
      return listOf<BriefSummary>(await get('/briefs', signal), 'briefs');
    },

    /** GET /briefs/:id */
    async getBrief(id: string, signal?: AbortSignal): Promise<Brief> {
      return unwrap<Brief>(await get(`/briefs/${seg(id)}`, signal), 'brief');
    },

    /** POST /briefs/:id/ops: edit, insert, delete or undo → the new brief. */
    async applyOp(id: string, op: BriefOp, signal?: AbortSignal): Promise<Brief> {
      return unwrap<Brief>(await post(`/briefs/${seg(id)}/ops`, op, signal), 'brief');
    },

    /** POST /briefs/:id/ops {op:'undo'} with the whole answer: the brief, and the brief's latest review
     *  with the suggestions whose accepted change was undone back to open (null when it has no review). */
    async undo(id: string, signal?: AbortSignal): Promise<UndoResult> {
      const res = await post(`/briefs/${seg(id)}/ops`, { op: 'undo' }, signal);
      const brief = unwrap<Brief>(res, 'brief');
      const review = isRecord(res) && isRecord(res.review) ? (res.review as unknown as Review) : null;
      const reopened = isRecord(res) && Array.isArray(res.reopened)
        ? res.reopened.filter((x): x is { reviewId: string; suggestionId: string } => isRecord(x) && typeof x.reviewId === 'string' && typeof x.suggestionId === 'string')
        : [];
      return { brief, review, reopened };
    },

    /** POST /briefs/:id/regen: the engine rewrites a line, a visual or a row, or writes a new row. */
    async regen(id: string, req: RegenRequest, signal?: AbortSignal): Promise<RegenResult> {
      const res = await post(`/briefs/${seg(id)}/regen`, req, signal, ENGINE_TIMEOUTS.long);
      const brief = unwrap<Brief>(res, 'brief');
      const changed = isRecord(res) && Array.isArray(res.changed) ? res.changed.filter((c): c is string => typeof c === 'string') : [];
      return { brief, changed };
    },

    /** GET /briefs/:id/events: the brief's own events (a row the engine is rewriting:
     *  'working' start, done, failed). Never says done: reads until the signal aborts. */
    briefEvents(id: string, onEvent: (event: ProgressEvent) => void, signal: AbortSignal, opts?: EventStreamOptions): Promise<void> {
      return readEvents(`/briefs/${seg(id)}/events`, onEvent, signal, opts);
    },

    /** POST /briefs/import: a three-tab Word document → a brief the editor can open.
     *  The name defaults to the file's name without its ending. */
    async importDocx(file: Blob, opts: { name?: string; formatId?: AdFormatId; signal?: AbortSignal } = {}): Promise<Brief> {
      const fileName = file instanceof File ? file.name : '';
      const name = opts.name ?? fileName.replace(/\.docx$/i, '');
      const params = new URLSearchParams();
      if (name) params.set('name', name);
      if (opts.formatId) params.set('format', opts.formatId);
      const q = params.toString() ? `?${params.toString()}` : '';
      return unwrap<Brief>(await upload(`/briefs/import${q}`, file, opts.signal), 'brief');
    },

    /** GET /briefs/:id/export.docx: the full brief as a Word document, named after the task. */
    async exportDocx(id: string, opts: { fallbackName?: string; signal?: AbortSignal } = {}): Promise<{ blob: Blob; fileName: string }> {
      const res = await request('GET', `/briefs/${seg(id)}/export.docx`, { timeoutMs: ENGINE_TIMEOUTS.export, signal: opts.signal });
      const blob = await res.blob();
      const fromHeader = fileNameFromDisposition(res.headers.get('Content-Disposition'));
      return { blob, fileName: docxName(fromHeader ?? opts.fallbackName ?? 'brief') };
    },

    /** POST /reviews: starts the review of one brief → its reviewId. */
    async startReview(briefId: string, depth: 'default' | 'deep' = 'default', signal?: AbortSignal): Promise<string> {
      return idOf(await post('/reviews', { briefId, depth }, signal), 'reviewId');
    },

    /** POST /reviews/:id/cancel (the helper has it; not in the spec's table) → the review as it is now. */
    async cancelReview(id: string, signal?: AbortSignal): Promise<Review> {
      return unwrap<Review>(await post(`/reviews/${seg(id)}/cancel`, {}, signal), 'review');
    },

    /** GET /reviews/:id */
    async getReview(id: string, signal?: AbortSignal): Promise<Review> {
      return unwrap<Review>(await get(`/reviews/${seg(id)}`, signal), 'review');
    },

    /** GET /reviews/:id/events: resolves when the review is done or the signal aborts. */
    reviewEvents(id: string, onEvent: (event: ProgressEvent) => void, signal: AbortSignal, opts?: EventStreamOptions): Promise<void> {
      return readEvents(`/reviews/${seg(id)}/events`, onEvent, signal, opts);
    },

    /**
     * POST /reviews/:id/suggestions/:sid: accept (with or without her note, or with override: true for
     * "Apply anyway"), done (handled by her, nothing changed), dismiss, or reopen a dismissed or done one. A
     * change that would add a problem to the brief is refused: an EngineError with code 'would_regress' and the
     * list in `problems` (regressProblems(err)). "Apply it" on a card outside the table that finds nothing to
     * change is refused with 'nothing_to_change' and the sentence of what she has to do as its message.
     */
    async resolveSuggestion(reviewId: string, suggestionId: string, action: SuggestionAction, signal?: AbortSignal): Promise<SuggestionResult> {
      const res = await post(
        `/reviews/${seg(reviewId)}/suggestions/${seg(suggestionId)}`,
        action,
        signal,
        // An accept may run the engine too: a card outside the table is carried out by it, with a note or without.
        action.action === 'accept' ? ENGINE_TIMEOUTS.long : ENGINE_TIMEOUTS.write,
      );
      const brief = unwrap<Brief>(res, 'brief');
      if (!isRecord(res) || !isRecord(res.suggestion)) {
        throw new EngineError('failed', 'The engine did not say what happened to the suggestion. Open the review again.');
      }
      const changed = Array.isArray(res.changed) ? res.changed.filter((c): c is string => typeof c === 'string') : [];
      return { brief, suggestion: res.suggestion as unknown as ReviewSuggestion, changed };
    },

    /**
     * POST /reviews/:id/sets/:group: accepts a whole set (one finding's suggestions) in the safe order, with
     * one check and one undo step. Refused like a single accept ('would_regress' with the list); override
     * skips the check.
     */
    async acceptSuggestionSet(reviewId: string, group: string, action: SetAction = { action: 'accept' }, signal?: AbortSignal): Promise<SetResult> {
      const res = await post(`/reviews/${seg(reviewId)}/sets/${seg(group)}`, action, signal, ENGINE_TIMEOUTS.accept);
      const brief = unwrap<Brief>(res, 'brief');
      if (!isRecord(res) || !Array.isArray(res.suggestions)) {
        throw new EngineError('failed', 'The engine did not say what happened to the suggestions. Open the review again.');
      }
      const suggestions = res.suggestions.filter((x): x is ReviewSuggestion => isRecord(x) && typeof x.id === 'string');
      const changed = Array.isArray(res.changed) ? res.changed.filter((c): c is string => typeof c === 'string') : [];
      return { brief, suggestions, changed };
    },
  };
}

export type EngineClient = ReturnType<typeof createEngineClient>;
