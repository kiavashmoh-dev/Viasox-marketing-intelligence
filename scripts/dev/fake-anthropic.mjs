#!/usr/bin/env node
/**
 * Fake Claude Messages API for local testing of the research agent loop
 * (src/next/core/claudeAgent.ts). Node built-ins only. No real key, no network.
 *
 *   node scripts/dev/fake-anthropic.mjs
 *   then in the app's DEV build:
 *   localStorage.viasox_claude_base_url = 'http://localhost:8789'
 *
 * It answers POST /v1/messages with scripted SSE in the real event order:
 *   turn one   (no tool_result yet): thinking, a line of text, search_ads
 *   turn two   (search_ads answered): thinking, a line of text, three
 *              record_ad_breakdown calls
 *   turn three (breakdowns answered): thinking, the final text
 *
 * Env:
 *   PORT=8789                 listen port
 *   FAKE_DELAY_MS=12          pause between events, so streaming is visible
 *   FAKE_ERROR=overloaded     the first response breaks mid-stream with an
 *                             overloaded error event (once), to exercise retry
 *   FAKE_MODEL_404=1          answer 404 not_found_error for claude-fable-5-2,
 *                             to exercise the model fallback
 *   FAKE_RECORD=/path/file    append every request body as one JSON line
 */

import http from 'node:http';
import { appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const PORT = Number(process.env.PORT || 8789);
const DELAY_MS = Number(process.env.FAKE_DELAY_MS ?? 12);
const ALLOWED_ORIGIN = 'http://localhost:5173';
const PRIMARY_MODEL = 'claude-fable-5-2';

let pendingOverload = process.env.FAKE_ERROR === 'overloaded';
const model404 = process.env.FAKE_MODEL_404 === '1';
const recordPath = process.env.FAKE_RECORD || '';
let toolCounter = 0;

function cors() {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers':
      'content-type, x-api-key, anthropic-version, anthropic-dangerous-direct-browser-access, anthropic-beta',
    'Access-Control-Max-Age': '86400',
  };
}

function sendJson(res, status, body) {
  res.writeHead(status, { ...cors(), 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function apiError(res, status, type, message) {
  sendJson(res, status, { type: 'error', error: { type, message } });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toolId() {
  toolCounter += 1;
  return `toolu_fake${String(toolCounter).padStart(4, '0')}${randomBytes(6).toString('hex')}`;
}

/** Split a string into n roughly equal pieces (n >= 2 when long enough). */
function pieces(str, n) {
  const size = Math.max(1, Math.ceil(str.length / n));
  const out = [];
  for (let i = 0; i < str.length; i += size) out.push(str.slice(i, i + size));
  return out;
}

// ─── The scripted turns ─────────────────────────────────────────────────────

const BREAKDOWNS = [
  {
    ad_id: 'facebook_9000000000001',
    brand: 'Bramble & Hearth Hosiery',
    label: 'Nurse shift swelling check',
    market: 'Nurses on long shifts whose feet and ankles swell and ache by the end of the day.',
    angle: 'The ache is fluid pooling from standing still, and a sock can push it back up.',
    angle_evidence: 'After twelve hours on the floor my ankles used to look like someone else\'s.',
    persona: 'Women nurses 30 to 55 on twelve hour shifts.',
    framework: 'Testimonial: problem, failed fixes, product, result.',
    format: 'UGC selfie video in scrubs, filmed in a hospital break room.',
    their_hypothesis:
      'For women nurses who want legs that do not ache after a shift, they bet that pooling fluid is the cause would land as a testimonial told through a scrubs selfie video, because a working nurse is believed on her own feet, and they would know it worked when shift workers comment with their own stories.',
    our_hypothesis:
      'For women nurses who want legs that do not ache after a shift, we bet that graduated compression moves the pooled fluid back up would land as a testimonial told through a scrubs selfie video, with COMP at 12 to 15 mmHg as the answer. Changed parameter: none.',
    our_product: 'COMP',
    changed_parameter: 'none',
    ad_name: 'SOX-TBD_COMP_LegSwelling_FluidPooling_NurseWomen_Testimonial_UGC_Mid_ProblemAware_Evergreen_na_Competitor_TBD_TBD',
    notes: 'The ad shows no measured result; the evidence is her story only.',
  },
  {
    ad_id: 'col_fake_tidewell_01',
    brand: 'Tidewell Comfort Co.',
    label: 'Grandpa cannot feel the sock line',
    market: 'Older men with neuropathy who want socks that do not cut off feeling in their feet.',
    angle: 'Tight cuffs are the hidden reason numb feet feel worse by evening.',
    angle_evidence: 'He kept rubbing the red ring on his leg and never knew it was the sock.',
    persona: 'Adult daughters 40 to 60 who buy for a father with diabetes.',
    framework: 'Story archetype: overcoming the monster, the cuff as the monster.',
    format: 'Animated explainer with a narrator, warm illustrated style.',
    their_hypothesis:
      'For adult daughters who want their father comfortable, they bet that tight cuffs make numb feet worse would land as an overcoming the monster story told through an animated explainer, because the red ring is something she has seen, and they would know it worked when gifting orders rise.',
    our_hypothesis:
      'For adult daughters who want their father comfortable, we bet that a top with no elastic band leaves no ring at all would land as an overcoming the monster story told through an animated explainer, with EasyStretch as the answer. Changed parameter: none.',
    our_product: 'ES',
    changed_parameter: 'none',
    ad_name: 'SOX-TBD_ES_Neuropathy_TightCuff_CaregiverDaughters_OvercomingMonster_AIAnimation_Mid_ProblemAware_Evergreen_na_Competitor_TBD_TBD',
    notes: 'TrendTrack returned a collation id; the card uses it.',
  },
  {
    ad_id: 'facebook_9000000000004',
    brand: 'Tidewell Comfort Co.',
    label: 'Three socks for plantar pain',
    market: 'Active adults with heel and arch pain who still want to walk every day.',
    angle: 'Arch support in the sock itself takes the sting out of the first steps.',
    angle_evidence: 'The first step out of bed used to feel like stepping on a nail.',
    persona: 'Women 45 to 65 who walk for exercise.',
    framework: 'Listicle: three reasons, each with a demo.',
    format: 'Studio product demo with on-screen text and a voiceover.',
    their_hypothesis:
      'For women who walk for exercise and want to keep walking, they bet that arch support in the sock eases heel pain would land as a listicle told through a studio demo, because the first step pain is universal, and they would know it worked when the ad holds attention past the third reason.',
    our_hypothesis:
      'For women who walk for exercise and want to keep walking, we bet that even compression around the arch and ankle eases the first steps would land as a testimonial told through a studio demo, with ACS as the answer. Changed parameter: framework.',
    our_product: 'ACS',
    changed_parameter: 'framework',
    ad_name: 'SOX-TBD_ACS_HeelPain_FirstStep_WalkingWomen_Testimonial_StudioDemo_Short_ProblemAware_Evergreen_na_Competitor_TBD_TBD',
    notes: '',
  },
];

function turnOne() {
  return {
    thinking: 'The strategist wants competitor sock ads. I will search TrendTrack first.',
    text: 'Searching TrendTrack for recent compression and comfort sock ads.',
    tools: [
      {
        name: 'search_ads',
        input: { query: 'compression socks', platform: 'facebook', mediaType: 'video', sort: 'reach', limit: 10 },
      },
    ],
    stop: 'tool_use',
  };
}

function turnTwo() {
  return {
    thinking: 'Three of the results are clear video ads with transcripts. I will break each one down.',
    text: 'Found three strong ads. Breaking each one down now.',
    tools: BREAKDOWNS.map((b) => ({ name: 'record_ad_breakdown', input: b })),
    stop: 'tool_use',
  };
}

function turnThree() {
  return {
    thinking: 'All three cards are recorded. A one line summary per ad is all the chat needs.',
    text:
      'Bramble & Hearth Hosiery: a nurse tells her own swelling story.\n' +
      'Tidewell Comfort Co.: a cartoon about the tight cuff on a father\'s leg.\n' +
      'Tidewell Comfort Co.: a three reason demo for heel pain. I could not see their evidence for the result claim.',
    tools: [],
    stop: 'end_turn',
  };
}

/** Pick the turn from the incoming messages: which tools have been answered. */
function chooseTurn(messages) {
  const names = new Map();
  for (const m of messages) {
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue;
    for (const b of m.content) if (b.type === 'tool_use') names.set(b.id, b.name);
  }
  const answered = new Set();
  for (const m of messages) {
    if (m.role !== 'user' || !Array.isArray(m.content)) continue;
    for (const b of m.content) if (b.type === 'tool_result') answered.add(names.get(b.tool_use_id));
  }
  if (answered.has('record_ad_breakdown')) return turnThree();
  if (answered.has('search_ads')) return turnTwo();
  return turnOne();
}

// ─── SSE writer ─────────────────────────────────────────────────────────────

async function streamTurn(res, body, turn, breakMidStream) {
  res.writeHead(200, {
    ...cors(),
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  let closed = false;
  res.on('close', () => {
    closed = true;
  });
  const send = async (event, data) => {
    if (closed) return false;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    if (DELAY_MS > 0) await sleep(DELAY_MS);
    return !closed;
  };

  const cacheRead = body.messages.length > 1 ? 4200 : 0;
  const cacheWrite = body.messages.length > 1 ? 380 : 4200;
  const msgId = `msg_fake${randomBytes(8).toString('hex')}`;
  if (
    !(await send('message_start', {
      type: 'message_start',
      message: {
        id: msgId,
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 57, output_tokens: 1, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite },
      },
    }))
  )
    return;
  await send('ping', { type: 'ping' });

  let index = 0;
  // Thinking block with a signature.
  await send('content_block_start', { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
  for (const p of pieces(turn.thinking, 3)) {
    if (!(await send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: p } }))) return;
  }
  const signature = `EqQBCgIYAhIM${randomBytes(24).toString('base64')}`;
  await send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature } });
  await send('content_block_stop', { type: 'content_block_stop', index });
  index++;

  // Text block.
  await send('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
  const words = turn.text.split(/(?<= )/);
  let sent = 0;
  for (const w of words) {
    if (!(await send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: w } }))) return;
    sent++;
    if (breakMidStream && sent === 3) {
      await send('error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
      res.end();
      return;
    }
  }
  await send('content_block_stop', { type: 'content_block_stop', index });
  index++;

  // Tool calls, the input split across several deltas.
  for (const t of turn.tools) {
    const id = toolId();
    await send('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name: t.name, input: {} } });
    await send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: '' } });
    for (const p of pieces(JSON.stringify(t.input), 5)) {
      if (!(await send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: p } }))) return;
    }
    await send('content_block_stop', { type: 'content_block_stop', index });
    index++;
  }

  await send('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: turn.stop, stop_sequence: null },
    usage: { input_tokens: 57, output_tokens: 120 + 90 * turn.tools.length, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite },
  });
  await send('message_stop', { type: 'message_stop' });
  res.end();
}

// ─── Server ─────────────────────────────────────────────────────────────────

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors());
    res.end();
    return;
  }
  const path = (req.url || '/').split('?')[0];
  if (req.method === 'GET' && path === '/') {
    sendJson(res, 200, { ok: true, service: 'fake-anthropic' });
    return;
  }
  if (req.method !== 'POST' || path !== '/v1/messages') {
    apiError(res, 404, 'not_found_error', `Not found: ${req.method} ${path}`);
    return;
  }

  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const key = String(req.headers['x-api-key'] || '');
    if (!key.startsWith('sk-ant-')) {
      apiError(res, 401, 'authentication_error', 'invalid x-api-key');
      return;
    }
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      apiError(res, 400, 'invalid_request_error', 'Body is not valid JSON.');
      return;
    }
    if (recordPath) {
      try {
        appendFileSync(recordPath, JSON.stringify(body) + '\n');
      } catch (err) {
        console.error('[fake-anthropic] could not record the request:', err.message);
      }
    }
    if (!Array.isArray(body.messages) || !body.messages.length) {
      apiError(res, 400, 'invalid_request_error', 'messages: at least one message is required');
      return;
    }
    if (model404 && body.model === PRIMARY_MODEL) {
      apiError(res, 404, 'not_found_error', `model: ${PRIMARY_MODEL}`);
      return;
    }
    if (!body.stream) {
      apiError(res, 400, 'invalid_request_error', 'This fake only answers streaming requests.');
      return;
    }
    const breakNow = pendingOverload;
    pendingOverload = false;
    const turn = chooseTurn(body.messages);
    console.log(`[fake-anthropic] ${body.model}: ${turn.tools.map((t) => t.name).join(', ') || 'final text'}${breakNow ? ' (breaking mid-stream)' : ''}`);
    try {
      await streamTurn(res, body, turn, breakNow);
    } catch (err) {
      console.error('[fake-anthropic] stream failed:', err.message);
      res.end();
    }
  });
});

server.listen(PORT, () => {
  console.log(`[fake-anthropic] listening on http://localhost:${PORT}`);
});
