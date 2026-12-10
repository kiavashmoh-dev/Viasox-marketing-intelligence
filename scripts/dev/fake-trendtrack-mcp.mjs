#!/usr/bin/env node
/**
 * Fake TrendTrack for local tests of trendtrack-proxy. Node built-ins only.
 *
 *   node scripts/dev/fake-trendtrack-mcp.mjs
 *
 * Port 8788. Speaks enough MCP Streamable HTTP on POST /v1/mcp
 * (initialize with an Mcp-Session-Id, notifications/initialized -> 202,
 * tools/list with one write tool so the Worker's allowlist is exercised,
 * tools/call) plus GET /v1/me, /v1/workspace and /v1/usage.
 *
 * Env:
 *   FAKE_TT_KEY=...   the Bearer key it accepts (default tt_test_local_fake_key)
 *   FAKE_SSE=1        tools/call replies as text/event-stream (also ?sse=1 on the URL)
 *   PORT=8788
 *
 * Dev helpers:
 *   POST /__reset-sessions   forgets every session, so the next call gets
 *                            404 "Session not found" (tests re-initialize)
 *   GET  /media/missing.mp4  always 404 (the broken-video ad points here)
 *
 * Every value here is fictional. Nothing leaves this machine.
 */

import http from 'node:http';
import { randomUUID } from 'node:crypto';

const PORT = Number(process.env.PORT || 8788);
const EXPECTED_KEY = process.env.FAKE_TT_KEY || 'tt_test_local_fake_key';
const SSE_ALWAYS = process.env.FAKE_SSE === '1';
const PROTOCOL_VERSION = '2025-06-18';

const VIDEO = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4';
const IMAGE = 'https://interactive-examples.mdn.mozilla.net/media/cc0-images/grapefruit-slice-332-332.jpg';
const BROKEN_VIDEO = `http://localhost:${PORT}/media/missing.mp4`;

const sessions = new Set();
let creditsUsed = 7100;
const CREDIT_LIMIT = 30000;

/* ------------------------------------------------------------------ */
/* Data                                                                 */
/* ------------------------------------------------------------------ */

const BRANDS = {
  bramble: {
    id: 'adv_fake_bramble',
    name: 'Bramble & Hearth Hosiery',
    logoUrl: IMAGE,
    facebookPageId: '100000000000101',
    reach: 412000,
  },
  tidewell: {
    id: 'adv_fake_tidewell',
    name: 'Tidewell Comfort Co.',
    logoUrl: IMAGE,
    facebookPageId: '100000000000202',
    reach: 168000,
  },
  quillfoot: {
    id: 'adv_fake_quillfoot',
    name: 'Quillfoot Socks',
    logoUrl: IMAGE,
    facebookPageId: '100000000000303',
    reach: 73000,
  },
};

function ad({ n, collationId, brand, type, mediaUrl, title, body, transcript, cta, days, reach, dup, rank, delta }) {
  const id = `facebook_900000000000${n}`;
  return {
    id,
    collationId,
    platform: 'facebook',
    status: 'active',
    createdAt: '2026-10-01T00:00:00.000Z',
    firstSeenAt: new Date(Date.UTC(2026, 11, 10) - days * 86400000).toISOString(),
    lastSeenAt: null,
    daysRunning: days,
    media: { type, thumbnailUrl: IMAGE, mediaUrl },
    advertiser: { ...BRANDS[brand] },
    content: {
      title,
      body,
      transcript,
      cta,
      callToAction: cta,
      landingPageUrl: `https://example.com/${brand}/landing`,
      landingPageDomain: 'example.com',
    },
    metrics: {
      reach,
      aggregatedReach: reach * Math.max(1, dup),
      estimatedSpend: Math.round((reach * 9) / 1000),
      duplicates: dup,
      reachDelta1d: Math.round(reach * 0.02),
      reachDelta7d: Math.round(reach * 0.11),
      reachDelta30d: Math.round(reach * 0.4),
    },
    audience: { targetedCountries: ['US'], mainCountry: 'US', gender: 'all', ageMin: 45, ageMax: 65 },
    rank: { positionInPage: rank, currentRank: rank, rankDelta: delta, improvementPct: delta * 10 },
    flags: { isEuAd: false, isLowReach: reach < 50000, isMediaChanged: false, hasPartnerBadge: false },
  };
}

const ADS = [
  ad({
    n: 1,
    collationId: 'col_fake_bramble_01',
    brand: 'bramble',
    type: 'video',
    mediaUrl: VIDEO,
    title: 'She stopped cutting the tops off her socks',
    body: 'Grandma used scissors on every new pair because the bands dug in. Then she found these.',
    transcript:
      'My grandmother used to cut the tops off every pair of socks she owned. The bands left deep red rings by lunchtime. These ones have no band at all, and she wears them all day.',
    cta: 'Shop now',
    days: 63,
    reach: 388000,
    dup: 9,
    rank: 1,
    delta: 2,
  }),
  ad({
    n: 2,
    collationId: null,
    brand: 'bramble',
    type: 'video',
    mediaUrl: VIDEO,
    title: 'A nurse on what twelve hours does to your ankles',
    body: 'I have been a nurse for nineteen years. This is what I wear on a double.',
    transcript:
      'Nineteen years on hospital floors. By the end of a shift my ankles were twice the size. Graduated compression changed my evenings.',
    cta: 'Learn more',
    days: 21,
    reach: 96000,
    dup: 2,
    rank: 4,
    delta: 5,
  }),
  ad({
    n: 3,
    collationId: 'col_fake_tidewell_01',
    brand: 'tidewell',
    type: 'image',
    mediaUrl: IMAGE,
    title: 'Five pairs, one drawer, no more sock marks',
    body: 'Soft, wide top. Cushioned sole. Made for feet that swell by evening.',
    transcript: null,
    cta: 'Shop now',
    days: 9,
    reach: 41000,
    dup: 1,
    rank: 6,
    delta: -1,
  }),
  ad({
    n: 4,
    collationId: 'col_fake_tidewell_02',
    brand: 'tidewell',
    type: 'video',
    mediaUrl: BROKEN_VIDEO,
    title: 'Why your socks feel tighter by dinner',
    body: 'It is not the socks shrinking. Here is what is going on in your legs.',
    transcript:
      'If your socks feel tighter at dinner than at breakfast, fluid is pooling in your lower legs. Here is what helps.',
    cta: 'Learn more',
    days: 34,
    reach: 152000,
    dup: 4,
    rank: 2,
    delta: 1,
  }),
  ad({
    n: 5,
    collationId: null,
    brand: 'quillfoot',
    type: 'video',
    mediaUrl: VIDEO,
    title: 'Diabetic and tired of red rings',
    body: 'My doctor told me to watch my feet. My old socks were not helping.',
    transcript:
      'When you have diabetes you check your feet every day. I kept finding red rings from my socks. These leave nothing behind.',
    cta: 'Shop now',
    days: 47,
    reach: 64000,
    dup: 3,
    rank: 3,
    delta: 0,
  }),
  ad({
    n: 6,
    collationId: 'col_fake_quillfoot_01',
    brand: 'quillfoot',
    type: 'video',
    mediaUrl: VIDEO,
    title: 'Getting socks on after hip surgery',
    body: 'After my hip replacement I could not bend to pull socks on. These slide on in seconds.',
    transcript:
      'After my hip replacement my daughter had to put my socks on for me. These stretch wide enough that I can do it myself again.',
    cta: 'Shop now',
    days: 15,
    reach: 29000,
    dup: 1,
    rank: 7,
    delta: 3,
  }),
];

/* ------------------------------------------------------------------ */
/* Tools                                                                */
/* ------------------------------------------------------------------ */

const TOOLS = [
  {
    name: 'search_ads',
    description:
      'Search Meta ads by ad copy, brand or domain with filters for media type, status, countries, language and trend signals. Rows are creative-collation aggregates; pass collationId to scan_ad.collation_id for the combined creative. Returns compact text plus structuredContent with normalized ad summaries only (no raw backend payload). 1.5 credits per returned ad.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 200, description: 'Keywords, brand name or domain.' },
        search_in: { type: 'string', enum: ['ad_copy', 'brand', 'domain'], default: 'ad_copy' },
        media_type: { type: 'string', enum: ['image', 'video'] },
        active_only: { type: 'boolean', default: true },
        sort_by: { type: 'string', enum: ['reach', 'recent', 'days_running', 'spend'] },
        max_ads_per_brand: { type: 'integer', minimum: 1, maximum: 15 },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 20 },
        page: { type: 'integer', minimum: 1 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'scan_ad',
    description:
      'Deep-scan one ad (ad_identifier: Meta Ad Library URL, TrendTrack ad URL or public ad id) or one collation (collation_id): opening hook from existing transcript data, copy framing, creative structure, landing page, reach, estimated spend, lifetime, media links and a scaling verdict. Provide exactly one of the two. 1.5 credits.',
    inputSchema: {
      type: 'object',
      properties: {
        ad_identifier: { type: 'string', maxLength: 500 },
        collation_id: { type: 'string', maxLength: 200 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lookup',
    description:
      'Resolve a brand name, domain, Facebook page id or Instagram handle to brandtracker_id, shop_id and facebook_page_id. Free.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 200 },
        limit: { type: 'integer', minimum: 1, maximum: 10, default: 5 },
      },
      required: ['query'],
    },
  },
  {
    name: 'usage_get',
    description: 'Credit balance snapshot for the workspace: recurring quota, top-up balance and period dates. Free.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_tracked_brands',
    description: 'List brands tracked in the workspace Brandtracker with their brandtracker ids. 1 credit per row.',
    inputSchema: {
      type: 'object',
      properties: {
        folder_id: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
        page: { type: 'integer', minimum: 1 },
      },
    },
  },
  {
    name: 'add_to_brandtracker',
    description:
      'Start tracking a brand in the workspace Brandtracker. Uses brandtracker quota and slots. API-key MCP callers are workspace-authorized like REST API keys and do not use OAuth scopes.',
    inputSchema: {
      type: 'object',
      properties: {
        facebook_page_id: { type: 'string' },
        folder_id: { type: 'string' },
      },
      required: ['facebook_page_id'],
    },
  },
];

function usageBody() {
  const remaining = CREDIT_LIMIT - creditsUsed;
  return {
    requestId: `req_${randomUUID()}`,
    workspace: { id: 'ws_fake_0001', slug: 'fake-workspace', name: 'Fake Workspace' },
    credential: { id: 'cred_fake_0001', accessLevel: 'full_access', lastUsedAt: new Date().toISOString() },
    billing: {
      configured: true,
      planCode: 'business',
      currentPeriodStart: '2026-11-30T00:00:00.000Z',
      currentPeriodEnd: '2026-12-30T00:00:00.000Z',
      updatedAt: '2026-11-30T00:00:00.000Z',
    },
    includedQuota: { limit: CREDIT_LIMIT, used: creditsUsed, remaining },
    credits: {
      balance: remaining,
      recurring: { limit: CREDIT_LIMIT, used: creditsUsed, remaining },
      topup: { balance: 0 },
      totalRemaining: remaining,
    },
  };
}

function toolResult(structured, isError = false) {
  const out = { content: [{ type: 'text', text: JSON.stringify(structured, null, 2) }], structuredContent: structured };
  if (isError) out.isError = true;
  return out;
}

function toolError(message) {
  return { content: [{ type: 'text', text: message }], isError: true };
}

function callTool(name, args) {
  args = args || {};
  if (name === 'search_ads') {
    if (typeof args.query !== 'string' || !args.query.trim()) {
      return toolError('search_ads needs a non-empty query.');
    }
    let rows = ADS;
    if (args.media_type) rows = rows.filter((a) => a.media.type === args.media_type);
    const limit = Math.min(20, Math.max(1, Number(args.limit) || 20));
    rows = rows.slice(0, limit);
    creditsUsed += Math.round(rows.length * 1.5);
    return toolResult({
      data: rows,
      pagination: { page: Number(args.page) || 1, limit, returned: rows.length, hasMore: false },
      query: args.query,
    });
  }
  if (name === 'scan_ad') {
    const want = String(args.collation_id || args.ad_identifier || '');
    if (!want) return toolError('Provide exactly one of ad_identifier or collation_id.');
    const digits = want.replace(/^facebook_/, '');
    const hit = ADS.find((a) => a.id === want || a.collationId === want || a.id === `facebook_${digits}`);
    if (!hit) return toolError(`No ad found for ${want}.`);
    creditsUsed += 2;
    const related = ADS.filter((a) => a.advertiser.id === hit.advertiser.id).map((a) => a.id);
    return toolResult({
      ...hit,
      transcript: hit.content.transcript
        ? {
            language: 'en',
            languageConfidence: 0.97,
            fullText: hit.content.transcript,
            segments: [{ start: 0, end: 4.2, text: hit.content.transcript.split('. ')[0] }],
          }
        : null,
      hook: hit.content.transcript
        ? { source: 'transcript', text: hit.content.transcript.split('. ')[0] }
        : { source: 'ad_copy', text: hit.content.title },
      copyFraming: 'personal story, problem first',
      creativeStructure: hit.media.type === 'video' ? 'talking head with b-roll' : 'single image with headline',
      links: {
        adLibraryUrl: `https://www.facebook.com/ads/library/?id=${hit.id.replace('facebook_', '')}`,
        landingPageUrl: hit.content.landingPageUrl,
      },
      scalingVerdict: hit.rank.rankDelta > 0 ? 'scaling' : 'steady',
      collation: hit.collationId
        ? { relatedAdIds: related, totalCount: related.length, activeCount: related.length, truncated: false }
        : null,
    });
  }
  if (name === 'lookup') {
    const q = String(args.query || '').toLowerCase();
    const rows = Object.values(BRANDS)
      .filter((b) => b.name.toLowerCase().includes(q))
      .map((b) => ({
        name: b.name,
        brandtrackerId: `bt_${b.id}`,
        shopId: `shop_${b.id}`,
        facebookPageId: b.facebookPageId,
      }));
    return toolResult({ data: rows });
  }
  if (name === 'usage_get') return toolResult(usageBody());
  if (name === 'list_tracked_brands') {
    return toolResult({
      data: Object.values(BRANDS).map((b) => ({ brandtrackerId: `bt_${b.id}`, name: b.name, facebookPageId: b.facebookPageId })),
    });
  }
  if (name === 'add_to_brandtracker') {
    // Reaching this means a write slipped past the Worker's allowlist.
    console.warn('[fake-trendtrack] WRITE tool add_to_brandtracker was called');
    return toolResult({ ok: true, tracked: args.facebook_page_id || null });
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                 */
/* ------------------------------------------------------------------ */

function send(res, status, body, headers = {}) {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    ...(text ? { 'Content-Type': 'application/json' } : {}),
    'X-Request-Id': `req_${randomUUID()}`,
    ...headers,
  });
  res.end(text);
}

function ttError(res, status, code, message, headers = {}) {
  send(res, status, { error: { code, message, requestId: `req_${randomUUID()}` } }, headers);
}

function checkKey(req, res) {
  const auth = req.headers['authorization'] || '';
  if (!auth) {
    ttError(res, 401, 'missing_api_key', 'Missing Authorization header.');
    return false;
  }
  const m = /^Bearer\s+(.+)$/.exec(auth);
  if (!m || m[1].trim() !== EXPECTED_KEY) {
    ttError(res, 401, 'invalid_api_key', 'The API key is not recognised.');
    return false;
  }
  return true;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function creditHeaders() {
  return { 'X-Credits-Remaining': String(CREDIT_LIMIT - creditsUsed), 'X-Usage-Cost': '0', 'X-Credits-Used': '0' };
}

function rpcReply(res, message, sse, extraHeaders = {}) {
  if (sse) {
    // A progress notification first, then the answer, like a real stream.
    const progress = { jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1, total: 2 } };
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', ...extraHeaders });
    res.write(`event: message\ndata: ${JSON.stringify(progress)}\n\n`);
    res.write(`event: message\nid: 1\ndata: ${JSON.stringify(message)}\n\n`);
    res.end();
    return;
  }
  send(res, 200, message, extraHeaders);
}

async function handleMcp(req, res, url) {
  if (!checkKey(req, res)) return;
  let msg;
  try {
    msg = JSON.parse(await readBody(req));
  } catch {
    send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  const sse = SSE_ALWAYS || url.searchParams.get('sse') === '1';

  if (msg.method === 'initialize') {
    const sid = randomUUID();
    sessions.add(sid);
    send(
      res,
      200,
      {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'fake-trendtrack', version: '0.0.1' },
          instructions: 'Fake TrendTrack server for local tests.',
        },
      },
      { 'Mcp-Session-Id': sid },
    );
    return;
  }

  const sid = req.headers['mcp-session-id'];
  if (!sid) {
    send(res, 400, { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32000, message: 'Bad Request: No valid session ID provided' } });
    return;
  }
  if (!sessions.has(sid)) {
    send(res, 404, { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32001, message: 'Session not found' } });
    return;
  }

  if (msg.method === 'notifications/initialized') {
    res.writeHead(202);
    res.end();
    return;
  }
  if (msg.method === 'tools/list') {
    rpcReply(res, { jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } }, false);
    return;
  }
  if (msg.method === 'tools/call') {
    const name = msg.params && msg.params.name;
    const result = callTool(name, msg.params && msg.params.arguments);
    if (!result) {
      rpcReply(res, { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `Unknown tool: ${name}` } }, sse);
      return;
    }
    rpcReply(res, { jsonrpc: '2.0', id: msg.id, result }, sse, creditHeaders());
    return;
  }
  send(res, 200, { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32601, message: `Method not found: ${msg.method}` } });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const path = url.pathname;
  try {
    if (path === '/v1/mcp' && req.method === 'POST') return await handleMcp(req, res, url);
    if (path === '/v1/mcp' && req.method === 'DELETE') {
      const sid = req.headers['mcp-session-id'];
      if (sid) sessions.delete(sid);
      return send(res, 200, undefined);
    }
    if (path === '/__reset-sessions' && req.method === 'POST') {
      sessions.clear();
      return send(res, 200, { ok: true });
    }
    if (path === '/media/missing.mp4') return send(res, 404, { error: 'not found' });
    if (req.method === 'GET' && path === '/v1/me') {
      if (!checkKey(req, res)) return;
      return send(
        res,
        200,
        {
          data: {
            credential: {
              id: 'cred_fake_0001',
              name: 'Local test key',
              description: 'Fake key for the local proxy',
              accessLevel: 'full_access',
              expiresAt: null,
              createdAt: '2026-12-01T00:00:00.000Z',
              lastUsedAt: new Date().toISOString(),
            },
            workspace: { id: 'ws_fake_0001', slug: 'fake-workspace', name: 'Fake Workspace', createdAt: '2025-01-01T00:00:00.000Z' },
          },
          requestId: `req_${randomUUID()}`,
        },
        creditHeaders(),
      );
    }
    if (req.method === 'GET' && path === '/v1/workspace') {
      if (!checkKey(req, res)) return;
      return send(
        res,
        200,
        {
          data: {
            workspace: { id: 'ws_fake_0001', slug: 'fake-workspace', name: 'Fake Workspace', createdAt: '2025-01-01T00:00:00.000Z' },
            authenticatedAs: { accessLevel: 'full_access', delegatedUserId: null, delegatedUserRole: null },
          },
          requestId: `req_${randomUUID()}`,
        },
        creditHeaders(),
      );
    }
    if (req.method === 'GET' && path === '/v1/usage') {
      if (!checkKey(req, res)) return;
      return send(res, 200, usageBody(), creditHeaders());
    }
    return ttError(res, 404, 'not_found', `No route for ${req.method} ${path}.`);
  } catch (err) {
    console.error('[fake-trendtrack]', err);
    return ttError(res, 500, 'internal_error', 'Fake server error.');
  }
});

server.listen(PORT, () => {
  console.log(
    `[fake-trendtrack] listening on http://localhost:${PORT} (SSE ${SSE_ALWAYS ? 'on' : 'off'}, expected key ${EXPECTED_KEY === 'tt_test_local_fake_key' ? 'default' : 'custom'})`,
  );
});
