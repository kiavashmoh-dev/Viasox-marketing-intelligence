/**
 * Typed client for the Viasox TrendTrack Proxy Worker (trendtrack-proxy/).
 *
 * The Worker holds the TrendTrack API key and runs TrendTrack's MCP tools
 * from a read-only allowlist. The browser never sees the key: it sends the
 * team access code (the password typed at the gate) in X-Access-Code, and
 * the Worker checks it against its stored hash.
 *
 * Spec: docs/superpowers/specs/2026-12-10-daily-ad-research-agent.md
 */

import type { AgentTool } from './claudeAgent';
import type { CreditReadout, ProxyStatus } from '../research/researchTypes';

const PROXY_URL = 'https://viasox-trendtrack-proxy.kiavashmoh.workers.dev';
/** DEV only: points the client at `wrangler dev` or a local fake. */
const PROXY_URL_OVERRIDE_KEY = 'viasox_trendtrack_proxy_url';

/** Health and status probes must fail fast. */
const PROBE_TIMEOUT_MS = 10_000;
/** Reading the tool list goes through TrendTrack's MCP server. */
const TOOLS_TIMEOUT_MS = 30_000;
/** A tool call can be a large search; nothing here may hang forever. */
const CALL_TIMEOUT_MS = 120_000;

const CANCELLED = 'Request was cancelled.';

const NOT_DEPLOYED_HINT =
  'The TrendTrack proxy is a separate Cloudflare Worker (trendtrack-proxy). Check your internet connection. ' +
  'If it has never been deployed, it must be deployed once before the research agent can reach TrendTrack.';

const NO_KEY_MESSAGE =
  'The TrendTrack proxy has no TrendTrack API key yet. Add the key to the trendtrack-proxy Worker as the secret TRENDTRACK_API_KEY, then try again.';

export function getProxyUrl(): string {
  if (import.meta.env.DEV) {
    try {
      const override = localStorage.getItem(PROXY_URL_OVERRIDE_KEY);
      if (override) return override.replace(/\/+$/, '');
    } catch {
      // localStorage blocked: use the deployed Worker.
    }
  }
  return PROXY_URL;
}

// ─── Request plumbing ───────────────────────────────────────────────────────

interface ErrorBody {
  error?: unknown;
  code?: unknown;
}

/** Caller cancellation and our own timeout, as one signal. */
function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function errorText(body: ErrorBody): string {
  const e = body.error;
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string') {
    return (e as { message: string }).message;
  }
  return '';
}

/** Turns a Worker error reply into one plain sentence the strategist can act on. */
function describeError(status: number, body: ErrorBody, toolName: string | null, retryAfter: string | null): string {
  const code = typeof body.code === 'string' ? body.code : '';
  const detail = errorText(body);

  if (code === 'tool_not_allowed') {
    const tool = toolName ? ` ${toolName}` : '';
    return `The TrendTrack proxy refused the tool${tool} because it is not on the proxy's read-only list.`;
  }
  if (code === 'workspace_public_api_disabled' || code === 'trendtrack_api_disabled') {
    return 'TrendTrack refused the request because Public API access is switched off for the workspace. A TrendTrack workspace admin must switch it on.';
  }
  if (status === 503 || /no[_-]?key|missing[_-]?key/i.test(code)) return NO_KEY_MESSAGE;

  // The proxy's own limits carry their own plain message.
  if ((code === 'credit_floor' || code === 'proxy_rate_limited') && detail) return detail;

  if (status === 402) {
    return 'TrendTrack is out of credits for this period. Wait for the credits to renew or add more in TrendTrack.';
  }
  if (status === 429) {
    // Retry-After is exposed by the Worker's CORS headers; the body carries it too.
    const bodyWait = typeof (body as { retryAfter?: unknown }).retryAfter === 'number' ? String((body as { retryAfter: number }).retryAfter) : null;
    const after = retryAfter ?? bodyWait;
    const wait = after && Number(after) > 0 ? ` Try again in ${after} seconds.` : ' Wait a minute and try again.';
    return `TrendTrack is rate limiting requests.${wait}`;
  }

  // TrendTrack's own key errors, passed through by the Worker.
  if (/trendtrack|upstream|key_invalid|invalid_key/i.test(code)) {
    if (status === 401 || /key/i.test(code)) {
      return `TrendTrack rejected the proxy's API key: it is invalid, expired or revoked. Replace the TRENDTRACK_API_KEY secret on the Worker.${detail ? ` (${detail})` : ''}`;
    }
    return `TrendTrack error: ${detail || `HTTP ${status}`}`;
  }

  if (status === 401) {
    return 'The TrendTrack proxy refused the access code. Sign out of the app and enter the team password again.';
  }
  if (status === 403) {
    return 'The TrendTrack proxy does not allow requests from this site. Add this site to ALLOWED_ORIGINS on the trendtrack-proxy Worker.';
  }
  return `TrendTrack proxy error (HTTP ${status})${detail ? `: ${detail}` : ''}`;
}

async function proxyFetch<T>(
  path: string,
  accessCode: string,
  opts: { method?: 'GET' | 'POST'; body?: unknown; timeoutMs: number; signal?: AbortSignal; toolName?: string },
): Promise<T> {
  const headers: Record<string, string> = { 'X-Access-Code': accessCode };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`${getProxyUrl()}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: withTimeout(opts.signal, opts.timeoutMs),
    });
  } catch (err) {
    if (opts.signal?.aborted) throw new Error(CANCELLED);
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw new Error(`The TrendTrack proxy timed out after ${Math.round(opts.timeoutMs / 1000)} seconds. Please try again.`);
    }
    throw new Error(
      `Cannot reach the TrendTrack proxy (${err instanceof Error ? err.message : String(err)}). ${NOT_DEPLOYED_HINT}`,
    );
  }

  const data = (await res.json().catch(() => ({}))) as T & ErrorBody;
  if (!res.ok) {
    throw new Error(describeError(res.status, data, opts.toolName ?? null, res.headers.get('Retry-After')));
  }
  return data;
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function toCreditReadout(raw: unknown): CreditReadout {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    remaining: numOrNull(r.remaining),
    used: numOrNull(r.used),
    limit: numOrNull(r.limit),
    periodEnd: typeof r.periodEnd === 'string' ? r.periodEnd : null,
  };
}

// ─── Public API ─────────────────────────────────────────────────────────────

/**
 * What the Worker says about itself, the key and the access code. Never
 * throws: every failure comes back as a status with a plain error.
 */
export async function proxyStatus(accessCode: string, signal?: AbortSignal): Promise<ProxyStatus> {
  const status: ProxyStatus = {
    reachable: false,
    hasKey: false,
    mock: false,
    keyValid: null,
    accessOk: null,
    workspace: null,
    error: null,
  };

  // 1. The open health probe: is the Worker there, does it hold a key.
  try {
    const res = await fetch(`${getProxyUrl()}/`, { method: 'GET', signal: withTimeout(signal, PROBE_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json().catch(() => ({}))) as { hasKey?: unknown; mock?: unknown };
    status.reachable = true;
    status.hasKey = body.hasKey === true;
    status.mock = body.mock === true;
  } catch (err) {
    status.error = signal?.aborted
      ? CANCELLED
      : `Cannot reach the TrendTrack proxy (${err instanceof Error ? err.message : String(err)}). ${NOT_DEPLOYED_HINT}`;
    return status;
  }

  if (!status.hasKey && !status.mock) {
    status.error = NO_KEY_MESSAGE;
    return status;
  }

  // 2. The checked status: is the access code accepted, is the key valid.
  try {
    const body = await proxyFetch<{ ok?: unknown; keyValid?: unknown; workspace?: unknown; error?: unknown }>(
      '/status',
      accessCode,
      { timeoutMs: PROBE_TIMEOUT_MS, signal },
    );
    status.accessOk = true;
    status.keyValid = typeof body.keyValid === 'boolean' ? body.keyValid : null;
    if (typeof body.workspace === 'string') {
      status.workspace = body.workspace;
    } else if (body.workspace && typeof body.workspace === 'object') {
      const name = (body.workspace as { name?: unknown }).name;
      status.workspace = typeof name === 'string' ? name : null;
    }
    if (status.keyValid === false) {
      const detail = errorText(body);
      status.error = `TrendTrack rejected the proxy's API key: it is invalid, expired or revoked. Replace the TRENDTRACK_API_KEY secret on the Worker.${detail ? ` (${detail})` : ''}`;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/refused the access code/.test(message)) status.accessOk = false;
    if (/rejected the proxy's API key/.test(message)) status.keyValid = false;
    status.error = message;
  }
  return status;
}

/** TrendTrack's tools as the Worker lists them (already filtered and sorted;
 *  the order is kept so the prompt prefix stays the same between sessions). */
export async function listTrendTrackTools(accessCode: string, signal?: AbortSignal): Promise<AgentTool[]> {
  const body = await proxyFetch<{ tools?: unknown }>('/tools', accessCode, { timeoutMs: TOOLS_TIMEOUT_MS, signal });
  if (!Array.isArray(body.tools)) throw new Error('The TrendTrack proxy returned no tool list.');
  return body.tools
    .filter((t): t is Record<string, unknown> => Boolean(t) && typeof t === 'object' && typeof (t as { name?: unknown }).name === 'string')
    .map((t) => ({
      name: t.name as string,
      description: typeof t.description === 'string' ? t.description : '',
      input_schema:
        t.input_schema && typeof t.input_schema === 'object'
          ? (t.input_schema as Record<string, unknown>)
          : { type: 'object', properties: {} },
    }));
}

export async function callTrendTrackTool(
  accessCode: string,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ text: string; structured: unknown; isError: boolean; creditsRemaining: number | null }> {
  const body = await proxyFetch<{ ok?: unknown; isError?: unknown; text?: unknown; structured?: unknown; credits?: unknown }>(
    '/call',
    accessCode,
    { method: 'POST', body: { name, arguments: args }, timeoutMs: CALL_TIMEOUT_MS, signal, toolName: name },
  );
  const credits = body.credits && typeof body.credits === 'object' ? (body.credits as { remaining?: unknown }) : {};
  return {
    text: typeof body.text === 'string' ? body.text : '',
    structured: body.structured ?? null,
    isError: body.isError === true || body.ok === false,
    creditsRemaining: numOrNull(credits.remaining),
  };
}

/** Credits readout, or null when it cannot be read right now (the screen
 *  shows the connection problem from proxyStatus instead). */
export async function getTrendTrackUsage(accessCode: string, signal?: AbortSignal): Promise<CreditReadout | null> {
  try {
    const body = await proxyFetch<unknown>('/usage', accessCode, { timeoutMs: PROBE_TIMEOUT_MS, signal });
    return toCreditReadout(body);
  } catch {
    return null;
  }
}
