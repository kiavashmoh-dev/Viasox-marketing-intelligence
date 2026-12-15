#!/usr/bin/env node
/**
 * Checks that a long research run is visibly alive (Daily Ad Research Agent).
 *
 * It drives the real session, engine and Claude tool loop
 * (src/next/research/researchSession.ts and what it imports) against a
 * stand-in Claude stream and a stand-in TrendTrack, in the shape of the run
 * of 2026-12-15 that looked broken: brand searches, a batch of ad reads, then
 * ONE reply that writes every reference. The Claude stream is released piece
 * by piece, so the check can look at the screen's state while that reply is
 * still being written. No network, no key, no credits; brands are made up.
 *
 * No test runner: it bundles the files with the esbuild that Vite already
 * installs, imports the bundle and asserts. Exits 1 on the first failure.
 *
 *   PATH="$HOME/local/node/bin:$PATH" node scripts/dev/check-research-progress.mjs
 */

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = mkdtempSync(join(tmpdir(), 'research-progress-check-'));
const out = join(dir, 'bundle.mjs');
let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok  ${name}`);
};

// ─── Stand-ins ──────────────────────────────────────────────────────────────

/** Every run record the module saved, newest last (instead of IndexedDB). */
globalThis.__savedRuns = [];
const STORE = `
  export const libraryKeys = async () => new Set();
  export const getLibraryEntry = async () => null;
  export const putLibraryEntry = async () => undefined;
  export const newestOpenRun = async () => null;
  export const putRun = async (run) => { const saved = { ...run, updatedAt: Date.now() }; globalThis.__savedRuns.push(saved); return saved; };
`;

const SCRIPT = 'She promised her father he would never see a nursing home. '.repeat(4);
const ad = (n, site, page, type, transcript) => ({
  id: `facebook_${n}`,
  collationId: `${n}`,
  status: 'active',
  media: { type, mediaUrl: `https://example.com/${n}` },
  advertiser: { id: `adv_${page}`, name: page },
  content: { title: null, body: `Ad ${n}`, transcript, landingPageUrl: `https://${site}/p` },
});
// The second brand runs its ads from a page with another name, as real ones do.
const ADS = {
  'fernwalk.example': [ad(101, 'fernwalk.example', 'Fernwalk', 'video', SCRIPT), ad(102, 'fernwalk.example', 'Fernwalk', 'video', null)],
  'milkpaw.example': [ad(201, 'milkpaw.example', 'Cat Notes Daily', 'video', null)],
  'oldmill.example': [ad(301, 'oldmill.example', 'Old Mill', 'video', null), ad(302, 'oldmill.example', 'Old Mill', 'video', 'So soft!')],
  'pinecrate.example': [ad(401, 'pinecrate.example', 'Pinecrate', 'image', null)],
};
const ALL = Object.values(ADS).flat();

const breakdown = (id, brand, label) => ({
  ad_id: id, brand, label, market: 'm', angle: 'a', angle_evidence: 'e', persona: 'p', framework: 'f', format: 'v',
  their_hypothesis: 't', our_hypothesis: 'o', our_product: 'ES', changed_parameter: 'none', ad_name: 'SOX-TBD',
});

const REPLIES = [
  [
    ['lookup', { q: 'Fernwalk' }],
    ['lookup', { q: '104857600021' }],
    ['get_brandtracker_transcripts', { brandtracker_id: 'b7f0' }],
    ['search_ads', { query: 'grandma story', search_in: 'ad_copy' }],
    ...Object.keys(ADS).map((site) => ['search_ads', { query: site, search_in: 'domain', min_video_duration: 180 }]),
  ],
  // The same ad opened twice counts once.
  [...ALL.map((a) => ['scan_ad', { collation_id: a.collationId }]), ['scan_ad', { ad_identifier: 'facebook_101' }]],
  [
    ['record_ad_breakdown', breakdown('101', 'Fernwalk', 'The promise to Dad')],
    ['record_ad_breakdown', breakdown('201', 'Milkpaw (page: Cat Notes Daily)', 'Four hours from goodbye')],
    ['record_ad_breakdown', breakdown('102', 'Fernwalk', 'Three quiet warnings')],
  ],
  [],
];

const toolCalls = [];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function trendTrack(path, init) {
  if (path === '/tools') {
    return json({
      tools: ['lookup', 'search_ads', 'scan_ad', 'get_brandtracker_transcripts'].map((name) => ({ name, description: name, input_schema: { type: 'object' } })),
    });
  }
  if (path === '/usage') return json({ remaining: 1000, used: 0, limit: 1000, periodEnd: null });
  const { name, arguments: args } = JSON.parse(init.body);
  toolCalls.push(name);
  const id = String(args.collation_id ?? args.ad_identifier ?? '').replace('facebook_', '');
  const structured =
    name === 'search_ads' ? { data: ADS[args.query] ?? [] } : name === 'scan_ad' ? ALL.find((a) => a.collationId === id) : { data: [] };
  return json({ ok: true, isError: false, text: 'ok', structured, credits: { remaining: 900 } });
}

/** The reply on the wire: pushed by the check, one event at a time. */
let wire = null;
let requests = [];
let onRequest = null;
const nextRequest = () => new Promise((r) => { onRequest = r; });
function claude(init) {
  requests.push(JSON.parse(init.body));
  const enc = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      init.signal.addEventListener('abort', () => { try { controller.error(new Error('aborted')); } catch { /* already closed */ } });
      wire = {
        send: (ev) => controller.enqueue(enc.encode(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)),
        close: () => controller.close(),
      };
    },
  });
  onRequest?.();
  return new Response(body, { status: 200 });
}
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  return u.hostname === 'api.anthropic.com' ? claude(init) : trendTrack(u.pathname, init);
};

const settle = () => new Promise((r) => setTimeout(r, 15));
let callId = 0;
const beginTool = (index, name) =>
  wire.send({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: `toolu_${++callId}`, name, input: {} } });
const finishTool = (index, input) => {
  wire.send({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
  wire.send({ type: 'content_block_stop', index });
};
const begin = () => wire.send({ type: 'message_start', message: { model: 'claude-fable-5-2', usage: {} } });
const end = (reason) => {
  wire.send({ type: 'message_delta', delta: { stop_reason: reason }, usage: {} });
  wire.send({ type: 'message_stop' });
  wire.close();
};
/** A whole reply of tool calls at once; resolves when the next request is out. */
async function reply(tools) {
  const next = nextRequest();
  begin();
  tools.forEach(([name, input], i) => { beginTool(i, name); finishTool(i, input); });
  end('tool_use');
  await next;
  await settle();
}
const resultsOf = (request) => request.messages.at(-1).content.map((b) => b.content);

// ─── The checks ─────────────────────────────────────────────────────────────

try {
  await build({
    stdin: {
      contents: [
        "export * from './src/next/research/researchSession.ts';",
        "export * from './src/next/research/ui/adResearchFormat.ts';",
      ].join('\n'),
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'error',
    define: { 'import.meta.env.DEV': 'false', 'import.meta.hot': 'undefined' },
    plugins: [
      {
        name: 'stand-ins',
        setup(b) {
          b.onLoad({ filter: /researchStore\.ts$/ }, () => ({ contents: STORE, loader: 'ts' }));
          b.onResolve({ filter: /\?raw$/ }, (a) => ({ path: resolve(a.resolveDir, a.path.replace('?raw', '')), namespace: 'raw' }));
          b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: readFileSync(a.path, 'utf8'), loader: 'text' }));
        },
      },
    ],
  });
  const m = await import(pathToFileURL(out).href);
  const snap = m.getSnapshot;
  const opts = { apiKey: 'sk-ant-check', accessCode: 'check' };

  let asked = nextRequest();
  let turn = m.send('Three references from each of my brands', opts);
  await asked;
  await settle();
  await reply(REPLIES[0]);
  await reply(REPLIES[1]);

  // ── While the agent writes its references (the part that looked frozen) ──
  begin();
  await settle();
  check('nothing is counted before it is written', () => assert.equal(snap().candidates.length, 0));
  const [first, second, third] = REPLIES[2];

  beginTool(0, first[0]);
  finishTool(0, first[1]);
  beginTool(1, second[0]);
  await settle();
  check('a reference counts as soon as it is written, not when the whole reply is', () => {
    assert.equal(snap().status, 'running');
    assert.equal(snap().candidates.length, 1);
    assert.equal(snap().candidates[0].breakdown.label, 'The promise to Dad');
  });
  check('it is saved at that moment too', () => assert.equal(globalThis.__savedRuns.at(-1).candidates.length, 1));
  check('the card names the reference being written', () => {
    assert.equal(snap().activity, 'Writing up reference 2');
    assert.equal(snap().activityLog.at(-1), 'Breaking down Fernwalk: The promise to Dad');
  });

  // ── What the card said on the way ──
  const log = snap().activityLog;
  const said = (line) => assert.ok(log.includes(line), `missing "${line}" in:\n${log.join('\n')}`);
  check('lookups and searches name the brand and the place in the batch', () => {
    said('Looking up Fernwalk (1 of 2)');
    said('Looking up a brand (2 of 2)');
    said('Finding ads for "milkpaw.example" (3 of 5)');
    said('Reading ad scripts');
    assert.ok(!log.includes('Working in TrendTrack'));
  });
  check('an ad being read is named by the brand she knows, not by its page', () => {
    said('Reading an ad from milkpaw.example (3 of 7)');
    assert.ok(!log.some((l) => l.includes('Cat Notes Daily')));
  });
  check('brands searched and ads read are counted once each', () => {
    assert.deepEqual(snap().progress.brandsSearched, Object.keys(ADS), 'a search by words is not a brand');
    assert.equal(snap().progress.adsRead.length, 6);
  });
  check('only brands whose videos came without a script are listed', () =>
    assert.deepEqual(snap().progress.noScript, ['milkpaw.example', 'oldmill.example']));

  finishTool(1, second[1]);
  await settle();
  check('a brand that gets a reference leaves the list', () => {
    assert.equal(snap().candidates.length, 2);
    assert.deepEqual(snap().progress.noScript, ['oldmill.example']);
  });

  // ── The end of the reply: same answers to the agent, nothing twice ──
  m.setBucket('101', 'keep'); // sorted while the agent is still writing
  beginTool(2, third[0]);
  finishTool(2, third[1]);
  const last = nextRequest();
  end('tool_use');
  await last;
  await settle();
  check('each reference is there once, and her sorting is kept', () => {
    assert.deepEqual(snap().candidates.map((c) => [c.key, c.bucket]), [['101', 'keep'], ['201', 'unsorted'], ['102', 'unsorted']]);
    assert.equal(snap().activityLog.filter((l) => l === 'Breaking down Fernwalk: The promise to Dad').length, 1);
  });
  check('the agent is told exactly what it was told before', () =>
    assert.deepEqual(resultsOf(requests.at(-1)), [
      "Recorded the breakdown of the Fernwalk ad 101 for the strategist's review.",
      "Recorded the breakdown of the Milkpaw (page: Cat Notes Daily) ad 201 for the strategist's review.",
      "Recorded the breakdown of the Fernwalk ad 102 for the strategist's review.",
    ]));
  check('no extra TrendTrack calls', () => assert.equal(toolCalls.length, REPLIES[0].length + REPLIES[1].length));

  begin();
  wire.send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  wire.send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done.' } });
  wire.send({ type: 'content_block_stop', index: 0 });
  end('end_turn');
  await turn;
  check('the run ends as before', () => {
    assert.equal(snap().status, 'ready');
    assert.equal(snap().activity, null);
    assert.equal(snap().candidates.length, 3);
    assert.equal(snap().run.status, 'done');
  });

  // ── Cancel while a reply is being written ──
  asked = nextRequest();
  turn = m.send('One more from Old Mill', opts);
  await asked;
  await settle();
  check('the counts start again with each request', () => {
    assert.deepEqual(snap().progress.adsRead, []);
    assert.ok(Date.now() - snap().turnStartedAt < 2000);
  });
  begin();
  beginTool(0, 'record_ad_breakdown');
  finishTool(0, breakdown('301', 'Old Mill', 'The mill floor'));
  beginTool(1, 'record_ad_breakdown');
  await settle();
  m.cancel();
  await turn;
  check('Cancel keeps the references already written', () => {
    assert.equal(snap().candidates.length, 4);
    assert.equal(snap().run.status, 'cancelled');
  });

  // ── The connection breaks while a reply is being written (waits out one real retry, about 6 seconds) ──
  asked = nextRequest();
  turn = m.send('And the other Old Mill one', opts);
  await asked;
  await settle();
  const again = breakdown('302', 'Old Mill', 'So soft');
  begin();
  beginTool(0, 'record_ad_breakdown');
  finishTool(0, again);
  beginTool(1, 'record_ad_breakdown');
  await settle();
  const retried = nextRequest();
  wire.send({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
  await settle();
  check('a broken reply keeps what was written and does not claim to be writing', () => {
    assert.equal(snap().candidates.length, 5);
    assert.equal(snap().activity, 'Thinking');
  });
  await retried;
  await reply([['record_ad_breakdown', again]]);
  begin();
  end('end_turn');
  await turn;
  check('the same reference written again after the retry is still there once', () => {
    assert.deepEqual(snap().candidates.map((c) => c.key), ['101', '201', '102', '301', '302']);
    assert.equal(snap().run.status, 'done');
  });

  // ── Words on the card ──
  check('elapsed time in plain words', () => {
    assert.equal(m.elapsedText(0), '0 sec');
    assert.equal(m.elapsedText(59_900), '59 sec');
    assert.equal(m.elapsedText(60_000), '1 min 0 sec');
    assert.equal(m.elapsedText(845_000), '14 min 5 sec');
  });
  check('the list of brands reads as a sentence', () => {
    assert.equal(m.noScriptText([]), null);
    assert.equal(m.noScriptText(['a.com']), 'No script available so far for a.com. A brand without scripts may get no references.');
    assert.match(m.noScriptText(['a.com', 'b.com', 'c.com']), /for a\.com, b\.com and c\.com\./);
  });

  console.log(`\n${passed} checks passed`);
} catch (err) {
  console.error(`\nFAILED after ${passed} checks\n`, err);
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(process.exitCode ?? 0);
