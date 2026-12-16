/**
 * The engine's errors and the connection status, as pure functions: one
 * error class with a code and a sentence she can read, the mapping from an
 * HTTP answer to that error, and the status a health answer means.
 *
 * Pure: no browser APIs (checked by scripts/dev/check-engine-client.mjs).
 */

import type { EngineErrorCode, EngineHealth, RegressProblem } from './engineTypes';

export class EngineError extends Error {
  readonly code: EngineErrorCode;
  /** The HTTP status, when the engine answered. */
  readonly status: number | null;
  /** For 'would_regress': the problems the change would add (empty otherwise). */
  readonly problems: readonly RegressProblem[];

  constructor(code: EngineErrorCode, message?: string, status: number | null = null, problems: readonly RegressProblem[] = []) {
    super(message && message.trim() ? message.trim() : DEFAULT_MESSAGES[code]);
    this.name = 'EngineError';
    this.code = code;
    this.status = status;
    this.problems = problems;
  }
}

/** The problems a refused change would add, when the error is the engine's 409 would_regress; else null. */
export function regressProblems(err: unknown): readonly RegressProblem[] | null {
  return err instanceof EngineError && err.code === 'would_regress' ? err.problems : null;
}

/** What each kind of failure means and what to do, when the engine gave no sentence. */
export const DEFAULT_MESSAGES: Record<EngineErrorCode, string> = {
  offline: 'The engine is not answering. Check that its window is open on your Mac, then try again.',
  unauthorised: 'The engine did not accept the code. Paste the code the engine showed when it first started.',
  not_found: 'The engine does not have this any more. Go back and open it again from the list.',
  engine_missing: 'The engine\'s writing program is not installed on this Mac. Open "Engine setup" to install it.',
  signed_out: 'The engine\'s writing program is not signed in on this Mac. Open "Engine setup" to sign in.',
  busy: 'The engine is still working on something else. Wait for it to finish, then try again.',
  bad_request: 'The engine could not use that. Check what you sent and try again.',
  failed: 'The engine ran into a problem. Try again; if it happens again, look at the engine window for details.',
  would_regress: 'This would add a problem to the brief, so nothing was changed.',
  nothing_to_change: 'There is nothing in the brief to change for this one.',
};

const CODES = new Set<string>(Object.keys(DEFAULT_MESSAGES));

/** The helper's own codes that mean one of ours. */
const ALIASES: Record<string, EngineErrorCode> = {
  unauthorized: 'unauthorised',
  forbidden: 'unauthorised',
  bad_token: 'unauthorised',
  no_token: 'unauthorised',
  notfound: 'not_found',
  missing: 'not_found',
  not_installed: 'engine_missing',
  claude_missing: 'engine_missing',
  not_signed_in: 'signed_out',
  signedout: 'signed_out',
  conflict: 'busy',
  locked: 'busy',
  running: 'busy',
  rate_limited: 'busy',
  bad_json: 'bad_request',
  invalid: 'bad_request',
  too_large: 'bad_request',
  unsupported: 'bad_request',
  internal: 'failed',
  timeout: 'failed',
};

function codeFromStatus(status: number): EngineErrorCode {
  if (status === 401 || status === 403) return 'unauthorised';
  if (status === 404 || status === 410) return 'not_found';
  if (status === 409 || status === 423 || status === 429) return 'busy';
  if (status === 400 || status === 413 || status === 415 || status === 422) return 'bad_request';
  return 'failed';
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * The error for an answer that was not ok. `body` is the parsed JSON body
 * (or null). The helper answers `{error:{code, message}}`; its code wins
 * when it is one of ours or a known alias, else the HTTP status decides.
 */
export function engineErrorFromResponse(status: number, body: unknown): EngineError {
  let serverCode = '';
  let message = '';
  let problems: RegressProblem[] = [];
  if (isRecord(body)) {
    const e = body.error;
    if (isRecord(e)) {
      if (typeof e.code === 'string') serverCode = e.code.trim().toLowerCase();
      if (typeof e.message === 'string') message = e.message;
      // The list may sit in the error or beside it.
      problems = problemList(e.new ?? body.new);
    } else if (typeof e === 'string') {
      message = e;
    }
    if (!message && typeof body.message === 'string') message = body.message;
  }
  let code: EngineErrorCode;
  if (CODES.has(serverCode)) code = serverCode as EngineErrorCode;
  else if (serverCode in ALIASES) code = ALIASES[serverCode];
  else code = codeFromStatus(status);
  // A 401 is always about the code, whatever the body says, and is told in this page's words.
  if (status === 401) {
    code = 'unauthorised';
    message = '';
  }
  // A refused change is told in this page's words (the list carries the detail).
  if (code === 'would_regress') message = '';
  return new EngineError(code, plainWords(message), status, code === 'would_regress' ? problems : []);
}

/** `[{text, level?, rowId?}]` (or bare strings) → the problems; anything else is dropped. */
function problemList(v: unknown): RegressProblem[] {
  if (!Array.isArray(v)) return [];
  const out: RegressProblem[] = [];
  for (const x of v) {
    if (typeof x === 'string' && x.trim()) out.push({ text: x.trim() });
    else if (isRecord(x) && typeof x.text === 'string' && x.text.trim()) {
      const p: RegressProblem = { text: x.text.trim() };
      if (typeof x.level === 'string') p.level = x.level;
      if (typeof x.rowId === 'string' || x.rowId === null) p.rowId = x.rowId as string | null;
      out.push(p);
    }
  }
  return out;
}

/** The engine's own sentences call it "the helper": this page calls it "the engine". */
function plainWords(message: string): string {
  return message.replace(/\b([Tt])he engine helper\b/g, '$1he engine').replace(/\b([Tt])he helper\b/g, '$1he engine').replace(/\bhelper\b/g, 'engine');
}

/** Anything thrown → an EngineError (abort errors are left to the caller). */
export function toEngineError(err: unknown): EngineError {
  if (err instanceof EngineError) return err;
  if (err instanceof TypeError) return new EngineError('offline');
  return new EngineError('failed', err instanceof Error ? err.message : undefined);
}

/** True for the error a fetch throws when its signal aborts. */
export function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

// ─── Connection status ──────────────────────────────────────────────────────

export type EngineStatus = 'checking' | 'offline' | 'unauthorised' | 'engine_missing' | 'signed_out' | 'ready';

/** What a health answer means for the screens. */
export function statusFromHealth(health: EngineHealth): EngineStatus {
  if (!health.engine || !health.engine.installed) return 'engine_missing';
  // null = not known until the first run: only a known "no" stops her.
  if (health.engine.signedIn === false) return 'signed_out';
  return 'ready';
}

/** What a failed health check means for the screens. */
export function statusFromError(err: EngineError): EngineStatus {
  switch (err.code) {
    case 'unauthorised':
      return 'unauthorised';
    case 'engine_missing':
      return 'engine_missing';
    case 'signed_out':
      return 'signed_out';
    default:
      return 'offline';
  }
}

/** Only these addresses may receive the code: the engine runs on her Mac. */
export function normaliseEngineAddress(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  const loopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  if (!loopback) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;
  return `${url.protocol}//${url.host}`;
}
