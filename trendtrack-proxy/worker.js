/**
 * Viasox TrendTrack Proxy — read-only TrendTrack tools for the Daily Ad
 * Research Agent module.
 *
 * Deploy: cd trendtrack-proxy && npx wrangler deploy
 * Local:  cd trendtrack-proxy && npx wrangler dev --port 8787 --local
 *         (with scripts/dev/fake-trendtrack-mcp.mjs on port 8788 and the
 *         fake values in .dev.vars)
 *
 * CONTRACT (all JSON; errors are { error, code })
 *   GET  /        { ok, service, hasKey, mock }            no origin or access check
 *   GET  /status  { ok, keyValid, workspace, credits: { remaining, used, limit, periodEnd }, hasKey, mock }
 *   GET  /usage   { remaining, used, limit, periodEnd }
 *   GET  /tools   { tools: [{ name, description, input_schema }] }   allowlisted, sorted by name
 *   POST /call    body { name, arguments }
 *                 -> { ok, isError, text, structured, credits: { remaining } }
 *
 * Every route except GET / needs an allowed Origin (403) and the header
 * X-Access-Code whose SHA-256 hex equals ACCESS_HASH (401). The access code
 * is the team password the app already asks for.
 *
 * Upstream failures come back with their own codes so the browser can tell
 * a TrendTrack problem apart from a refused access code:
 *   no_key                  503  TRENDTRACK_API_KEY secret is not set
 *   trendtrack_key_invalid  502  TrendTrack answered 401
 *   trendtrack_no_credits   402  TrendTrack answered 402
 *   trendtrack_api_disabled 502  TrendTrack answered 403 workspace_public_api_disabled
 *   trendtrack_forbidden    502  any other TrendTrack 403
 *   trendtrack_rate_limited 429  TrendTrack answered 429 (Retry-After passed on, retryAfter in body)
 *   trendtrack_error        502  any other TrendTrack failure or protocol error
 *   trendtrack_unreachable  502  the request to TrendTrack did not complete
 *
 * The proxy's own limits:
 *   credit_floor            402  fewer than MIN_CREDITS_FLOOR credits are left, so
 *                                paid calls stop (the free tools still work)
 *   proxy_rate_limited      429  more than 60 calls a minute from one address
 *                                (CALL_LIMITER binding; Retry-After: 60)
 * POST /call also cuts numeric limit (20, or 50 for transcript and TikTok
 * tools) and max_ads (20) before the call goes upstream.
 *
 * SECURITY: the TrendTrack key lives only in the Worker secret. It is never
 * logged and never put in a response. The tool list is an explicit
 * allowlist of read tools, so a write tool TrendTrack adds later stays
 * blocked without a change here.
 */

// Read-only tools the model may use. Explicit allowlist, never a denylist:
// every write (boards, share links, Brandtracker changes) and the 4-credit
// shop, product and email tools stay out. The three board tools below only
// read, so a request can name one of the user's saved TrendTrack boards.
const ALLOWED_TOOLS = new Set([
  'list_boards',
  'get_board',
  'list_board_items',
  'search_ads',
  'scan_ad',
  'lookup',
  'lookup_filter_ids',
  'usage_get',
  'get_brandtracker_scaling_ads',
  'get_brandtracker_transcripts',
  'list_tracked_brands',
  'list_brandtracker_folders',
  'daily_radar',
  'analyze_brand_changes',
  'analyze_tracked_brand',
  'creative_inspiration_pack',
  'search_advertisers',
  'get_product_ads',
  'search_tiktok_library',
]);

const SERVICE = 'viasox-trendtrack-proxy';
const DEFAULT_MCP_URL = 'https://api.trendtrack.io/v1/mcp';
const DEFAULT_API_URL = 'https://api.trendtrack.io';
const CLIENT_PROTOCOL_VERSION = '2025-06-18';
const TOOLS_CACHE_MS = 10 * 60 * 1000;
const MAX_TEXT_CHARS = 150000;
const CUT_MARKER =
  '\n\n[The proxy cut this result here because it was longer than 150,000 characters.]';
const REST_TIMEOUT_MS = 15000;
const MCP_TIMEOUT_MS = 90000; // tools/call only
const MCP_SETUP_TIMEOUT_MS = 20000; // initialize, the initialized notification, tools/list
const MAX_STRUCTURED_CHARS = 2000000;
const CREDITS_CACHE_MS = 60 * 1000;
// Tools that cost no credits, so the credit floor never blocks them.
const FREE_TOOLS = new Set(['usage_get', 'lookup', 'list_brandtracker_folders']);
const MAX_TOOL_PAGES = 10;

// Isolate memory. A session id from TrendTrack is reused across requests;
// on a session error it is dropped and the client re-initializes once.
let mcpSession = null; // { id: string | null, protocolVersion: string }
let toolsCache = null; // { body: string, at: number }
let rpcCounter = 0;
let creditsSeen = null; // { remaining: number, at: number }, for the credit floor

/* ------------------------------------------------------------------ */
/* CORS and responses (same helpers as transcribe-proxy)               */
/* ------------------------------------------------------------------ */

function getAllowlist(env) {
  return (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function isOriginAllowed(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return false;
  return getAllowlist(env).includes(origin);
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = getAllowlist(env).includes(origin);
  return {
    'Access-Control-Allow-Origin': allowed ? origin : 'null',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Access-Code',
    'Access-Control-Max-Age': '86400',
    'Access-Control-Expose-Headers': 'Retry-After',
    Vary: 'Origin',
  };
}

function json(body, status, request, env, extraHeaders) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(request, env),
      ...(extraHeaders || {}),
    },
  });
}

function errorResponse(err, request, env) {
  if (err instanceof ProxyError) {
    const extra = err.retryAfter ? { 'Retry-After': String(err.retryAfter) } : undefined;
    const body = { error: err.message, code: err.code };
    if (err.retryAfter) body.retryAfter = err.retryAfter;
    return json(body, err.status, request, env, extra);
  }
  // Never echo raw upstream detail here; it could in theory carry request data.
  return json(
    { error: 'The proxy hit an unexpected error. Try again.', code: 'proxy_error' },
    500,
    request,
    env,
  );
}

class ProxyError extends Error {
  constructor(status, code, message, retryAfter) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter || null;
  }
}

/* ------------------------------------------------------------------ */
/* Access code                                                          */
/* ------------------------------------------------------------------ */

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// Compares every character regardless of where the first mismatch is.
function constantTimeEqual(a, b) {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

async function isAccessOk(request, env) {
  const expected = (env.ACCESS_HASH || '').trim().toLowerCase();
  if (!expected) return false;
  const code = request.headers.get('X-Access-Code');
  if (!code) return false;
  return constantTimeEqual(await sha256Hex(code), expected);
}

/* ------------------------------------------------------------------ */
/* TrendTrack errors                                                    */
/* ------------------------------------------------------------------ */

async function readErrorEnvelope(res) {
  let text = '';
  try {
    text = await res.text();
  } catch {
    return { code: null, message: null, requestId: null, raw: '' };
  }
  try {
    const body = JSON.parse(text);
    const e = body && typeof body.error === 'object' && body.error ? body.error : body || {};
    return {
      code: typeof e.code === 'string' ? e.code : null,
      message: typeof e.message === 'string' ? e.message : null,
      requestId: typeof e.requestId === 'string' ? e.requestId : body && body.requestId,
      raw: text,
    };
  } catch {
    return { code: null, message: null, requestId: null, raw: text };
  }
}

function retryAfterSeconds(res) {
  const v = res.headers.get('Retry-After');
  if (!v) return null;
  const n = Number(v);
  if (Number.isFinite(n) && n >= 0) return Math.ceil(n);
  const when = Date.parse(v);
  if (Number.isFinite(when)) return Math.max(0, Math.ceil((when - Date.now()) / 1000));
  return null;
}

function mapUpstreamError(res, envelope) {
  const ref = envelope.requestId ? ` TrendTrack reference: ${envelope.requestId}.` : '';
  const status = res.status;
  if (status === 401) {
    const what =
      envelope.code === 'credential_expired'
        ? 'The TrendTrack API key has expired.'
        : envelope.code === 'credential_revoked'
          ? 'The TrendTrack API key was revoked.'
          : envelope.code === 'credential_not_found'
            ? 'The TrendTrack API key was deleted.'
            : 'TrendTrack did not accept the API key.';
    return new ProxyError(
      502,
      'trendtrack_key_invalid',
      `${what} Create a new key in TrendTrack workspace settings under API and set it as the Worker secret TRENDTRACK_API_KEY.${ref}`,
    );
  }
  if (status === 402) {
    return new ProxyError(
      402,
      'trendtrack_no_credits',
      `The TrendTrack workspace is out of credits. Top up in TrendTrack or wait for the monthly refill.${ref}`,
    );
  }
  if (status === 403 && envelope.code === 'workspace_public_api_disabled') {
    return new ProxyError(
      502,
      'trendtrack_api_disabled',
      `Public API access is switched off for this TrendTrack workspace. A workspace admin must switch it on in TrendTrack.${ref}`,
    );
  }
  if (status === 403) {
    const suspended = envelope.code === 'workspace_public_api_suspended';
    return new ProxyError(
      502,
      'trendtrack_forbidden',
      suspended
        ? `TrendTrack has suspended API access for this workspace. Contact TrendTrack support.${ref}`
        : `TrendTrack refused this request for this key or plan.${ref}`,
    );
  }
  if (status === 429) {
    const after = retryAfterSeconds(res);
    return new ProxyError(
      429,
      'trendtrack_rate_limited',
      after
        ? `TrendTrack is rate limiting requests. Try again in ${after} seconds.${ref}`
        : `TrendTrack is rate limiting requests. Try again in a minute.${ref}`,
      after,
    );
  }
  const detail = envelope.message ? ` ${envelope.message.slice(0, 300)}` : '';
  return new ProxyError(
    502,
    'trendtrack_error',
    `TrendTrack answered with status ${status}.${detail}${ref}`,
  );
}

async function fetchOnce(url, init, timeoutMs) {
  try {
    return await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new ProxyError(
      502,
      'trendtrack_unreachable',
      timedOut
        ? 'TrendTrack did not answer in time. Try again.'
        : 'The proxy could not reach TrendTrack. Try again.',
    );
  }
}

// Redirects are never followed blindly: the request carries the Bearer key.
// One redirect to the same origin is followed; any other is an error, so the
// key never goes to another host.
async function upstreamFetch(url, init, timeoutMs) {
  const res = await fetchOnce(url, init, timeoutMs);
  if (res.status < 300 || res.status > 399) return res;
  const location = res.headers.get('Location');
  try {
    await res.body?.cancel();
  } catch {
    // Nothing to read.
  }
  let next = null;
  try {
    next = location ? new URL(location, url) : null;
  } catch {
    next = null;
  }
  if (!next || next.origin !== new URL(url).origin) {
    throw new ProxyError(502, 'trendtrack_error', 'TrendTrack answered with an unexpected redirect.');
  }
  const again = await fetchOnce(next.href, init, timeoutMs);
  if (again.status >= 300 && again.status <= 399) {
    try {
      await again.body?.cancel();
    } catch {
      // Nothing to read.
    }
    throw new ProxyError(502, 'trendtrack_error', 'TrendTrack answered with an unexpected redirect.');
  }
  return again;
}

function requireKey(env) {
  if (!env.TRENDTRACK_API_KEY) {
    throw new ProxyError(
      503,
      'no_key',
      'No TrendTrack API key is set on the server yet. Set the Worker secret TRENDTRACK_API_KEY.',
    );
  }
  return env.TRENDTRACK_API_KEY;
}

/* ------------------------------------------------------------------ */
/* REST: key check and credits (both free)                              */
/* ------------------------------------------------------------------ */

async function restGet(env, path) {
  const key = requireKey(env);
  const base = (env.TRENDTRACK_API_URL || DEFAULT_API_URL).replace(/\/+$/, '');
  const res = await upstreamFetch(
    base + path,
    { method: 'GET', headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } },
    REST_TIMEOUT_MS,
  );
  if (!res.ok) throw mapUpstreamError(res, await readErrorEnvelope(res));
  let body;
  try {
    body = await res.json();
  } catch {
    throw new ProxyError(502, 'trendtrack_error', `TrendTrack sent a reply to ${path} that is not JSON.`);
  }
  // The docs show both a { data } wrapper and top-level fields.
  const data = body && typeof body === 'object' && body.data && typeof body.data === 'object' ? body.data : body;
  return { data, headers: res.headers };
}

function num(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function readCredits(data, headers) {
  const credits = (data && data.credits) || {};
  const recurring = credits.recurring || {};
  const quota = (data && data.includedQuota) || {};
  const billing = (data && data.billing) || {};
  const remaining =
    num(credits.totalRemaining) ??
    num(recurring.remaining) ??
    num(quota.remaining) ??
    num(headers && headers.get('X-Credits-Remaining'));
  return {
    remaining,
    used: num(recurring.used) ?? num(quota.used),
    limit: num(recurring.limit) ?? num(quota.limit),
    periodEnd: typeof billing.currentPeriodEnd === 'string' ? billing.currentPeriodEnd : null,
  };
}

async function getUsage(env) {
  const { data, headers } = await restGet(env, '/v1/usage');
  const credits = readCredits(data, headers);
  noteCredits(credits.remaining);
  return credits;
}

function noteCredits(remaining) {
  if (typeof remaining === 'number') creditsSeen = { remaining, at: Date.now() };
}

async function getStatus(env) {
  const base = { hasKey: Boolean(env.TRENDTRACK_API_KEY), mock: false };
  if (!env.TRENDTRACK_API_KEY) {
    return {
      ...base,
      ok: false,
      keyValid: null,
      workspace: null,
      credits: null,
      error: 'No TrendTrack API key is set on the server yet.',
      code: 'no_key',
    };
  }
  try {
    const me = await restGet(env, '/v1/me');
    const ws = (me.data && me.data.workspace) || {};
    const workspace = ws.name || ws.slug || null;
    let credits = null;
    try {
      credits = await getUsage(env);
    } catch {
      credits = null;
    }
    return { ...base, ok: true, keyValid: true, workspace, credits };
  } catch (err) {
    if (err instanceof ProxyError) {
      const keyValid = err.code === 'trendtrack_key_invalid' ? false : null;
      return {
        ...base,
        ok: false,
        keyValid,
        workspace: null,
        credits: null,
        error: err.message,
        code: err.code,
      };
    }
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* MCP client (Streamable HTTP, tolerant)                               */
/* ------------------------------------------------------------------ */

function nextId() {
  rpcCounter += 1;
  return rpcCounter;
}

function mcpHeaders(env, session) {
  const h = {
    Authorization: `Bearer ${requireKey(env)}`,
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
  };
  if (session) {
    if (session.id) h['Mcp-Session-Id'] = session.id;
    if (session.protocolVersion) h['MCP-Protocol-Version'] = session.protocolVersion;
  }
  return h;
}

// A reply to our request: our id, no method (the server's own requests and
// notifications carry one), and a result or an error.
function isReplyTo(m, id) {
  return Boolean(m) && typeof m === 'object' && m.id === id && !('method' in m) && ('result' in m || 'error' in m);
}

// Reads the JSON-RPC reply with the given id from a JSON or SSE body.
async function readRpc(res, id) {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  let text;
  try {
    text = await res.text();
  } catch (err) {
    throw new ProxyError(
      502,
      'trendtrack_unreachable',
      err && (err.name === 'TimeoutError' || err.name === 'AbortError')
        ? 'TrendTrack did not answer in time. Try again.'
        : 'The connection to TrendTrack broke while reading its reply. Try again.',
    );
  }
  if (!ct.includes('text/event-stream')) {
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new ProxyError(502, 'trendtrack_error', 'TrendTrack sent an MCP reply that is not JSON.');
    }
    if (Array.isArray(body)) {
      const hit = body.find((m) => isReplyTo(m, id));
      if (hit) return hit;
    } else if (body && typeof body === 'object' && !('method' in body) && ('result' in body || 'error' in body)) {
      return body;
    }
    throw new ProxyError(502, 'trendtrack_error', 'TrendTrack sent an MCP reply without an answer.');
  }
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) continue;
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      continue;
    }
    if (isReplyTo(msg, id)) return msg;
  }
  throw new ProxyError(502, 'trendtrack_error', 'TrendTrack ended the MCP stream without an answer.');
}

function mcpUrl(env) {
  return env.TRENDTRACK_MCP_URL || DEFAULT_MCP_URL;
}

async function initializeSession(env) {
  const id = nextId();
  const res = await upstreamFetch(
    mcpUrl(env),
    {
      method: 'POST',
      headers: mcpHeaders(env, null),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'initialize',
        params: {
          protocolVersion: CLIENT_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: SERVICE, version: '1.0.0' },
        },
      }),
    },
    MCP_SETUP_TIMEOUT_MS,
  );
  if (!res.ok) throw mapUpstreamError(res, await readErrorEnvelope(res));
  const sessionId = res.headers.get('Mcp-Session-Id');
  const msg = await readRpc(res, id);
  if (msg.error) {
    throw new ProxyError(
      502,
      'trendtrack_error',
      `TrendTrack refused the MCP handshake: ${String(msg.error.message || 'unknown error').slice(0, 300)}`,
    );
  }
  const session = {
    id: sessionId || null,
    protocolVersion: (msg.result && msg.result.protocolVersion) || CLIENT_PROTOCOL_VERSION,
  };
  // The notification has no id; the server answers 202 with no body.
  const note = await upstreamFetch(
    mcpUrl(env),
    {
      method: 'POST',
      headers: mcpHeaders(env, session),
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    },
    MCP_SETUP_TIMEOUT_MS,
  );
  if (!note.ok && note.status !== 202) {
    throw mapUpstreamError(note, await readErrorEnvelope(note));
  }
  try {
    await note.body?.cancel();
  } catch {
    // Nothing to read.
  }
  return session;
}

// No shared in-flight promise: a promise made in one request must not be
// awaited by another. Two requests on a cold isolate may both initialize;
// that is free.
async function getSession(env) {
  if (mcpSession) return mcpSession;
  const s = await initializeSession(env);
  mcpSession = s;
  return s;
}

const SESSION_ERROR = /mcp-session|session (not found|expired|invalid|unknown)/i;

function looksLikeSessionError(status, raw, sentSession) {
  if (status === 404 && sentSession) return true;
  if (status !== 400 && status !== 404) return false;
  return sentSession && SESSION_ERROR.test(raw || '');
}

// One JSON-RPC request. Re-initializes once when the session is gone.
async function rpc(env, method, params) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const session = await getSession(env);
    const id = nextId();
    const res = await upstreamFetch(
      mcpUrl(env),
      {
        method: 'POST',
        headers: mcpHeaders(env, session),
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      },
      method === 'tools/call' ? MCP_TIMEOUT_MS : MCP_SETUP_TIMEOUT_MS,
    );
    if (!res.ok) {
      const envelope = await readErrorEnvelope(res);
      if (attempt === 0 && looksLikeSessionError(res.status, envelope.raw, Boolean(session.id))) {
        mcpSession = null;
        continue;
      }
      throw mapUpstreamError(res, envelope);
    }
    const msg = await readRpc(res, id);
    if (msg.error) {
      const message = String(msg.error.message || 'unknown error');
      if (attempt === 0 && session.id && SESSION_ERROR.test(message)) {
        mcpSession = null;
        continue;
      }
      throw new ProxyError(
        502,
        'trendtrack_error',
        `TrendTrack returned an MCP error: ${message.slice(0, 300)}`,
      );
    }
    return { result: msg.result || {}, headers: res.headers };
  }
  throw new ProxyError(502, 'trendtrack_error', 'TrendTrack kept losing the MCP session. Try again.');
}

/* ------------------------------------------------------------------ */
/* Tools                                                                */
/* ------------------------------------------------------------------ */

// The Claude API refuses an input_schema with oneOf, anyOf or allOf at its
// top level (TrendTrack's scan_ad says "ad_identifier or collation_id" that
// way). Those three keys are lifted out: allOf branches are merged in; for
// oneOf and anyOf the branches' properties are kept and the either/or rule
// is returned as a sentence for the tool description. Nested uses inside a
// property are allowed by the API and are left alone. The Claude API also
// needs type 'object' at the top of every input_schema.
function claudeSafeSchema(inputSchema) {
  const src = inputSchema && typeof inputSchema === 'object' && !Array.isArray(inputSchema) ? inputSchema : {};
  const { oneOf, anyOf, allOf, ...rest } = src;
  const properties = { ...(rest.properties && typeof rest.properties === 'object' ? rest.properties : {}) };
  const required = new Set(Array.isArray(rest.required) ? rest.required : []);
  const branches = (list) => (Array.isArray(list) ? list.filter((b) => b && typeof b === 'object') : []);
  const addProps = (b) => {
    if (b.properties && typeof b.properties === 'object') {
      for (const [k, v] of Object.entries(b.properties)) if (!(k in properties)) properties[k] = v;
    }
  };
  for (const b of branches(allOf)) {
    addProps(b);
    if (Array.isArray(b.required)) for (const r of b.required) required.add(r);
  }
  const rules = [];
  const describe = (list, lead) => {
    const options = [];
    for (const b of branches(list)) {
      addProps(b);
      if (Array.isArray(b.required) && b.required.length) options.push(b.required.join(' with '));
    }
    if (options.length > 1) rules.push(`${lead} ${options.join(' or ')}.`);
  };
  describe(oneOf, 'Input rule: give exactly one of');
  describe(anyOf, 'Input rule: give at least one of');
  const schema = { ...rest, properties, type: 'object' };
  if (required.size) schema.required = [...required];
  else delete schema.required;
  return { schema, rule: rules.join(' ') };
}

function shapeTools(rawTools) {
  const tools = rawTools
    .filter((t) => t && typeof t.name === 'string' && ALLOWED_TOOLS.has(t.name))
    // A name repeated across pages would make the Claude API refuse the list.
    .filter((t, i, arr) => arr.findIndex((u) => u.name === t.name) === i)
    .map((t) => {
      const { schema, rule } = claudeSafeSchema(t.inputSchema);
      const description = typeof t.description === 'string' ? t.description : '';
      return {
        name: t.name,
        // The either/or rule the schema can no longer carry is said in words.
        description: rule ? `${description}${description ? ' ' : ''}${rule}` : description,
        input_schema: schema,
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  // Serialized once so the browser sees byte-identical lists (its prompt cache depends on it).
  return JSON.stringify({ tools });
}

async function listTools(env) {
  if (toolsCache && Date.now() - toolsCache.at < TOOLS_CACHE_MS) return toolsCache.body;
  const all = [];
  let cursor;
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    const { result } = await rpc(env, 'tools/list', cursor ? { cursor } : {});
    if (Array.isArray(result.tools)) all.push(...result.tools);
    if (!result.nextCursor || result.nextCursor === cursor) break;
    cursor = result.nextCursor;
  }
  const body = shapeTools(all);
  toolsCache = { body, at: Date.now() };
  return body;
}

function shapeCallResult(result, creditsRemaining) {
  const blocks = Array.isArray(result.content) ? result.content : [];
  const fullText = blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n\n');
  let structured = null;
  if (result.structuredContent !== undefined && result.structuredContent !== null) {
    structured = result.structuredContent;
  } else if (fullText) {
    try {
      structured = JSON.parse(fullText);
    } catch {
      structured = null;
    }
  }
  // With no text blocks the model reads the structured result as text, under the same cap.
  let source = fullText;
  let structuredJson = null;
  if (structured !== null) {
    try {
      structuredJson = JSON.stringify(structured);
    } catch {
      structuredJson = null;
    }
  }
  if (!source && result.structuredContent !== undefined && result.structuredContent !== null && structuredJson) {
    source = structuredJson;
  }
  const text = source.length > MAX_TEXT_CHARS ? source.slice(0, MAX_TEXT_CHARS) + CUT_MARKER : source;
  // The screen builds cards from structured, so it is not cut at the text cap;
  // only a reply past 2,000,000 characters is dropped.
  if (structuredJson === null || structuredJson.length > MAX_STRUCTURED_CHARS) structured = null;
  return {
    ok: true,
    isError: result.isError === true,
    text,
    structured,
    credits: { remaining: creditsRemaining },
  };
}

// Refuses a paid call when the shared pool is below MIN_CREDITS_FLOOR. The
// balance is read from /v1/usage (free) at most once a minute and refreshed
// from every call's own credit readout. If it cannot be read, the call goes.
async function checkCreditFloor(env, name) {
  const floor = Number(env.MIN_CREDITS_FLOOR || 0);
  if (!Number.isFinite(floor) || floor <= 0 || FREE_TOOLS.has(name)) return;
  let remaining = null;
  if (creditsSeen && Date.now() - creditsSeen.at < CREDITS_CACHE_MS) {
    remaining = creditsSeen.remaining;
  } else {
    try {
      remaining = (await getUsage(env)).remaining;
    } catch {
      remaining = null;
    }
  }
  if (typeof remaining === 'number' && remaining < floor) {
    throw new ProxyError(
      402,
      'credit_floor',
      `The proxy stops paid TrendTrack calls when fewer than ${floor} credits are left, so the shared pool is not emptied. ${remaining} are left.`,
    );
  }
}

async function callTool(env, name, args) {
  await checkCreditFloor(env, name);
  const { result, headers } = await rpc(env, 'tools/call', { name, arguments: args });
  let remaining = num(headers.get('X-Credits-Remaining'));
  noteCredits(remaining);
  if (remaining === null) {
    // MCP replies may not carry credit headers; /v1/usage is free.
    try {
      remaining = (await getUsage(env)).remaining;
    } catch {
      remaining = null;
    }
  }
  return shapeCallResult(result, remaining);
}

/* ------------------------------------------------------------------ */
/* Mock mode: canned tools and results, no key needed                   */
/* ------------------------------------------------------------------ */

const MOCK_VIDEO = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4';
const MOCK_IMAGE =
  'https://interactive-examples.mdn.mozilla.net/media/cc0-images/grapefruit-slice-332-332.jpg';

const MOCK_TOOLS_RAW = [
  {
    name: 'search_ads',
    description:
      'Mock of TrendTrack search_ads. Search Meta ads by ad copy, brand or domain. Returns normalized ad summaries in structuredContent.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words to search for in ad copy, brand or domain.' },
        media_type: { type: 'string', enum: ['image', 'video'] },
        limit: { type: 'integer', minimum: 1, maximum: 20 },
      },
      required: ['query'],
    },
  },
  {
    name: 'scan_ad',
    description:
      'Mock of TrendTrack scan_ad. Deep-scan one ad by ad_identifier or one creative group by collation_id.',
    inputSchema: {
      type: 'object',
      properties: {
        ad_identifier: { type: 'string' },
        collation_id: { type: 'string' },
      },
    },
  },
  {
    name: 'usage_get',
    description: 'Mock of TrendTrack usage_get. Credit balance snapshot.',
    inputSchema: { type: 'object', properties: {} },
  },
];

const MOCK_ADS = [
  {
    id: 'facebook_9100000000001',
    collationId: 'col_mock_0001',
    platform: 'facebook',
    status: 'active',
    daysRunning: 41,
    firstSeenAt: '2026-10-30T00:00:00.000Z',
    media: { type: 'video', thumbnailUrl: MOCK_IMAGE, mediaUrl: MOCK_VIDEO },
    advertiser: { name: 'Mockridge Legwear (mock)', logoUrl: MOCK_IMAGE, facebookPageId: '900000001', reach: 210000 },
    content: {
      title: 'Socks that stay up without the squeeze',
      body: 'My mother kept rolling her socks down by lunch. These stay put and leave no marks.',
      transcript: 'My mother kept rolling her socks down. I found these and she has not complained since.',
      cta: 'Shop now',
      landingPageUrl: 'https://example.com/mockridge',
    },
    metrics: { reach: 184000, estimatedSpend: 1656, duplicates: 7 },
    rank: { currentRank: 2, rankDelta: 3 },
    flags: { isEuAd: false, isLowReach: false },
  },
  {
    id: 'facebook_9100000000002',
    collationId: null,
    platform: 'facebook',
    status: 'active',
    daysRunning: 12,
    firstSeenAt: '2026-11-28T00:00:00.000Z',
    media: { type: 'image', thumbnailUrl: MOCK_IMAGE, mediaUrl: MOCK_IMAGE },
    advertiser: { name: 'Pinecrest Sock Studio (mock)', logoUrl: MOCK_IMAGE, facebookPageId: '900000002', reach: 54000 },
    content: {
      title: 'Nurses wear these on double shifts',
      body: 'Twelve hours on your feet. Graduated support from ankle to calf.',
      transcript: null,
      cta: 'Learn more',
      landingPageUrl: 'https://example.com/pinecrest',
    },
    metrics: { reach: 39000, estimatedSpend: 351, duplicates: 1 },
    rank: { currentRank: 5, rankDelta: -1 },
    flags: { isEuAd: false, isLowReach: true },
  },
];

function mockSearch() {
  const structured = { data: MOCK_ADS, pagination: { page: 1, limit: 20, returned: MOCK_ADS.length } };
  return shapeCallResult(
    { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured },
    22900,
  );
}

function mockScan(args) {
  const want = String((args && (args.collation_id || args.ad_identifier)) || '');
  const ad = MOCK_ADS.find((a) => a.id === want || a.collationId === want);
  if (!ad) {
    return shapeCallResult(
      { content: [{ type: 'text', text: `No ad found for ${want.slice(0, 200)}.` }], isError: true },
      22900,
    );
  }
  const structured = {
    ...ad,
    transcript: ad.content.transcript
      ? { language: 'en', languageConfidence: 0.98, fullText: ad.content.transcript, segments: [] }
      : null,
    links: { adLibraryUrl: 'https://www.facebook.com/ads/library/?id=' + ad.id.replace('facebook_', '') },
    scalingVerdict: 'scaling',
  };
  return shapeCallResult(
    { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured },
    22898,
  );
}

const MOCK_USAGE = { remaining: 22900, used: 7100, limit: 30000, periodEnd: '2026-12-30T00:00:00.000Z' };

function mockCall(name, args) {
  if (name === 'search_ads') return mockSearch();
  if (name === 'scan_ad') return mockScan(args);
  if (name === 'usage_get') {
    const structured = {
      credits: { totalRemaining: MOCK_USAGE.remaining, recurring: { limit: MOCK_USAGE.limit, used: MOCK_USAGE.used, remaining: MOCK_USAGE.remaining } },
      billing: { currentPeriodEnd: MOCK_USAGE.periodEnd },
    };
    return shapeCallResult(
      { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured },
      MOCK_USAGE.remaining,
    );
  }
  return shapeCallResult(
    { content: [{ type: 'text', text: `The mock server has no tool named ${name}.` }], isError: true },
    MOCK_USAGE.remaining,
  );
}

/* ------------------------------------------------------------------ */
/* Router                                                               */
/* ------------------------------------------------------------------ */

function isMock(env) {
  return String(env.MOCK || '0') === '1';
}

async function readCallBody(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    throw new ProxyError(400, 'bad_request', 'The request body must be JSON with name and arguments.');
  }
  if (!body || typeof body.name !== 'string' || !body.name) {
    throw new ProxyError(400, 'bad_request', 'The request body needs a tool name.');
  }
  const args = body.arguments;
  if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args))) {
    throw new ProxyError(400, 'bad_request', 'The tool arguments must be a JSON object.');
  }
  return { name: body.name, args: args || {} };
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const mock = isMock(env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    if (request.method === 'GET' && path === '/') {
      return json(
        { ok: true, service: SERVICE, hasKey: Boolean(env.TRENDTRACK_API_KEY), mock },
        200,
        request,
        env,
      );
    }

    const known =
      (request.method === 'GET' && (path === '/status' || path === '/usage' || path === '/tools')) ||
      (request.method === 'POST' && path === '/call');
    if (!known) {
      return json({ error: 'Not found', code: 'not_found' }, 404, request, env);
    }

    if (!isOriginAllowed(request, env)) {
      return json({ error: 'Origin not allowed', code: 'origin_not_allowed' }, 403, request, env);
    }

    if (!(await isAccessOk(request, env))) {
      return json(
        { error: 'The access code is missing or wrong. Sign in to the app again.', code: 'access_denied' },
        401,
        request,
        env,
      );
    }

    try {
      if (path === '/status') {
        if (mock) {
          return json(
            { ok: true, keyValid: true, workspace: 'Mock workspace', credits: MOCK_USAGE, hasKey: false, mock: true },
            200,
            request,
            env,
          );
        }
        return json(await getStatus(env), 200, request, env);
      }

      if (path === '/usage') {
        if (mock) return json(MOCK_USAGE, 200, request, env);
        return json(await getUsage(env), 200, request, env);
      }

      if (path === '/tools') {
        if (mock) return json(shapeTools(MOCK_TOOLS_RAW), 200, request, env);
        return json(await listTools(env), 200, request, env);
      }

      // POST /call
      const { name, args } = await readCallBody(request);
      if (!ALLOWED_TOOLS.has(name)) {
        return json(
          { error: `The tool ${name.slice(0, 100)} is not on the read-only list.`, code: 'tool_not_allowed' },
          403,
          request,
          env,
        );
      }
      if (env.CALL_LIMITER) {
        let allowed = true;
        try {
          const { success } = await env.CALL_LIMITER.limit({
            key: request.headers.get('CF-Connecting-IP') || 'unknown',
          });
          allowed = success !== false;
        } catch {
          // A limiter failure never blocks the call.
          allowed = true;
        }
        if (!allowed) {
          return json(
            { error: 'Too many TrendTrack calls in a minute. Wait a minute and try again.', code: 'proxy_rate_limited' },
            429,
            request,
            env,
            { 'Retry-After': '60' },
          );
        }
      }
      // Per-call size caps, only on numbers the caller sent above them.
      const limitCap = /transcripts|tiktok/.test(name) ? 50 : 20;
      if (typeof args.limit === 'number' && args.limit > limitCap) args.limit = limitCap;
      if (typeof args.max_ads === 'number' && args.max_ads > 20) args.max_ads = 20;
      if (mock) return json(mockCall(name, args), 200, request, env);
      return json(await callTool(env, name, args), 200, request, env);
    } catch (err) {
      return errorResponse(err, request, env);
    }
  },
};
