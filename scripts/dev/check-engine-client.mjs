#!/usr/bin/env node
/**
 * Checks the engine client's pure parts and its event reading:
 * the server-sent-event frame parser and the frame → event mapping
 * (src/next/engine/engineEvents.ts), the error mapping, the status a health
 * answer means and the address rule (src/next/engine/engineErrors.ts), the
 * download file name (src/next/engine/engineClient.ts), and the client
 * itself against a small local server: the bearer token, the error codes, an
 * offline engine, an event stream that drops, reconnects after the last
 * id, survives heartbeats and stops at done, and an accept the engine
 * refuses (409 would_regress with its list), sent again with override, for
 * one suggestion and for a set.
 *
 * No test runner: it bundles those files with the esbuild that Vite already
 * installs, imports the bundle and asserts. Exits 1 on the first failure.
 *
 *   PATH="$HOME/local/node/bin:$PATH" node scripts/dev/check-engine-client.mjs
 */

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = mkdtempSync(join(tmpdir(), 'engine-client-check-'));
const out = join(dir, 'bundle.mjs');
let server = null;

try {
  await build({
    stdin: {
      contents: [
        "export * from './src/next/engine/engineEvents.ts';",
        "export * from './src/next/engine/engineErrors.ts';",
        "export * from './src/next/engine/engineClient.ts';",
      ].join('\n'),
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'error',
  });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  const m = await import(pathToFileURL(out).href);

  // ─── SSE frame parser ─────────────────────────────────────────────────────
  const parse = (chunks) => {
    const frames = [];
    const p = m.createSseParser((f) => frames.push(f));
    for (const c of chunks) p.push(c);
    p.end();
    return frames;
  };
  assert.deepEqual(parse(['event: progress\ndata: {"line":"a"}\nid: 4\n\n']), [
    { event: 'progress', data: '{"line":"a"}', id: '4', retry: null },
  ]);
  // Split anywhere, including inside \r\n, and mixed line endings.
  const text = 'retry: 3000\r\n\r\n: heartbeat 1\r\n\r\nid: 1\r\nevent: status\r\ndata: {"a":1}\r\n\r\nid: 2\rdata: x\rdata: y\r\r';
  const whole = parse([text]);
  for (let cut = 1; cut < text.length; cut++) {
    assert.deepEqual(parse([text.slice(0, cut), text.slice(cut)]), whole, `split at ${cut}`);
  }
  const byChar = parse(text.split(''));
  assert.deepEqual(byChar, whole, 'one character at a time');
  assert.deepEqual(whole, [
    { event: 'retry', data: '', id: null, retry: 3000 },
    { event: 'status', data: '{"a":1}', id: '1', retry: null },
    { event: 'message', data: 'x\ny', id: '2', retry: null },
  ]);
  assert.deepEqual(parse([': heartbeat\n\n: another\n\n']), [], 'heartbeats only');
  assert.deepEqual(parse(['data:no-space\n\n']), [{ event: 'message', data: 'no-space', id: null, retry: null }]);
  assert.deepEqual(parse(['data:  two\n\n'])[0].data, ' two', 'only one leading space is dropped');
  assert.deepEqual(parse(['event: x\ndata: cut off']), [], 'a frame with no blank line after it is dropped');
  assert.deepEqual(parse(['retry: soon\ndata: a\n\n'])[0].retry, null, 'a retry that is not digits is ignored');
  assert.deepEqual(parse(['data\n\n']), [{ event: 'message', data: '', id: null, retry: null }], 'a field with no colon');

  // ─── Frames → events ──────────────────────────────────────────────────────
  const ev = (event, data, id = '7') => m.toProgressEvent({ event, data: JSON.stringify(data), id, retry: null });
  assert.deepEqual(ev('progress', { line: 'Planning', task: 'SOX-1', stage: 'planning', at: 't' }), {
    type: 'progress', id: 7, at: 't', line: 'Planning', task: 'SOX-1', stage: 'planning',
  });
  assert.deepEqual(ev('status', { task: 'SOX-1', status: 'delivered', briefId: 'br_x' }), {
    type: 'status', id: 7, at: null, task: 'SOX-1', status: 'delivered', briefId: 'br_x', line: null,
  });
  // The helper's status carries the line it adds to the task (a failure's reason, "Delivered…").
  assert.equal(ev('status', { task: 'SOX-1', status: 'failed', line: 'Stopped.' }).line, 'Stopped.', 'a status keeps its line');
  assert.equal(ev('status', { task: 'SOX-1', status: 'nonsense' }).type, 'other', 'an unknown status stays other');
  // The helper's form: {id, task, question, options}.
  assert.deepEqual(ev('question', { id: 'q1', task: 'SOX-1', question: 'Which offer?', options: ['B2G3', 3] }).question, {
    id: 'q1', task: 'SOX-1', question: 'Which offer?', options: ['B2G3'],
  });
  assert.deepEqual(ev('question', { question: { id: 'q2', text: 'Nested?' } }).question, { id: 'q2', question: 'Nested?' });
  assert.deepEqual(ev('engine', { skill: 'weekly-scripts', line: 'Reading the brief' }), {
    type: 'progress', id: 7, at: null, line: 'Reading the brief', task: null, stage: null,
  });
  assert.deepEqual(ev('working', { rowId: 'r4', target: 'line', state: 'start' }), {
    type: 'working', id: 7, at: null, rowId: 'r4', target: 'line', state: 'start', message: null,
  });
  assert.equal(ev('working', { rowId: 'r4', state: 'odd' }).type, 'other');
  assert.equal(ev('status', { status: 'running', depth: 'default' }).type, 'other', "a review's running status stays other");
  assert.equal(ev('waiting', { status: 'waiting' }).type, 'other');
  assert.deepEqual(ev('done', {}), { type: 'done', id: 7, at: null, ok: true, status: null, message: null });
  assert.equal(ev('done', { status: 'done', delivered: 2 }).ok, true);
  assert.equal(ev('done', { ok: false, message: 'Stopped' }).ok, false);
  assert.equal(ev('done', { status: 'failed' }).ok, false);
  assert.equal(ev('done', { status: 'cancelled' }).ok, false);
  assert.deepEqual(ev('error', { status: 'failed', message: 'The review stopped.' }), {
    type: 'done', id: 7, at: null, ok: false, status: 'failed', message: 'The review stopped.',
  });
  assert.equal(ev('done', {}, null).id, null);
  assert.deepEqual(m.toProgressEvent({ event: 'progress', data: 'not json', id: null, retry: null }), {
    type: 'other', id: null, at: null, event: 'progress', data: { text: 'not json' },
  });
  assert.equal(m.toProgressEvent({ event: 'retry', data: '', id: null, retry: 10 }), null);

  // ─── Errors ───────────────────────────────────────────────────────────────
  const e = (status, body) => {
    const x = m.engineErrorFromResponse(status, body);
    return [x.code, x.message, x.status];
  };
  assert.deepEqual(e(404, { error: { code: 'not_found', message: 'No such brief.' } }), ['not_found', 'No such brief.', 404]);
  assert.equal(e(401, { error: { code: 'whatever', message: 'Wrong code.' } })[0], 'unauthorised');
  assert.equal(e(401, null)[0], 'unauthorised');
  assert.equal(e(403, null)[0], 'unauthorised');
  assert.equal(e(400, { error: { code: 'bad_json', message: 'The request was not valid JSON.' } })[0], 'bad_request');
  assert.equal(e(413, { error: { code: 'too_large', message: 'Too big.' } })[0], 'bad_request');
  assert.equal(e(500, { error: { code: 'internal', message: 'x' } })[0], 'failed');
  assert.equal(e(503, { error: { code: 'engine_missing', message: '' } })[0], 'engine_missing');
  assert.equal(e(503, { error: { code: 'signed_out' } })[0], 'signed_out');
  assert.equal(e(409, null)[0], 'busy');
  assert.equal(e(429, null)[0], 'busy');
  assert.equal(e(502, 'html')[0], 'failed');
  assert.equal(e(500, null)[1], m.DEFAULT_MESSAGES.failed, 'no sentence → the default sentence');
  assert.equal(m.toEngineError(new TypeError('Failed to fetch')).code, 'offline', 'a network failure is offline');
  assert.equal(m.toEngineError(new Error('boom')).code, 'failed');
  assert.equal(m.isAbortError(new DOMException('x', 'AbortError')), true);
  assert.equal(m.isAbortError(new Error('x')), false);
  assert.ok(m.toEngineError(new TypeError('x')) instanceof m.EngineError);

  // A refused change: its own code, this page's sentence, and the list (in the error or beside it).
  const refused = m.engineErrorFromResponse(409, {
    error: { code: 'would_regress', message: 'helper words', new: [{ text: 'S01 · 02: too long.', level: 'judge', rowId: 'r2' }, 'Bare text.', { level: 'x' }, 7] },
  });
  assert.equal(refused.code, 'would_regress');
  assert.equal(refused.status, 409);
  assert.equal(refused.message, m.DEFAULT_MESSAGES.would_regress, 'told in this page\'s words');
  assert.doesNotMatch(refused.message, /regress/i, 'the sentence never says regress');
  assert.deepEqual(refused.problems, [{ text: 'S01 · 02: too long.', level: 'judge', rowId: 'r2' }, { text: 'Bare text.' }]);
  assert.deepEqual(m.regressProblems(refused), refused.problems);
  assert.deepEqual(
    m.engineErrorFromResponse(409, { error: { code: 'would_regress' }, new: [{ text: 'Beside.' }] }).problems,
    [{ text: 'Beside.' }],
    'the list beside the error',
  );
  assert.equal(m.regressProblems(new m.EngineError('busy')), null, 'any other error has no list');
  assert.equal(m.regressProblems(new Error('x')), null);
  assert.deepEqual(m.engineErrorFromResponse(409, { error: { code: 'busy', new: [{ text: 'x' }] } }).problems, [], 'only a refusal carries a list');

  // ─── Status ───────────────────────────────────────────────────────────────
  const health = (installed, signedIn) => ({ ok: true, version: '1', engine: { kind: 'claude', installed, signedIn }, skills: {}, workspace: '' });
  assert.equal(m.statusFromHealth(health(true, true)), 'ready');
  assert.equal(m.statusFromHealth(health(false, false)), 'engine_missing');
  assert.equal(m.statusFromHealth(health(true, false)), 'signed_out');
  assert.equal(m.statusFromHealth(health(true, null)), 'ready', 'sign-in not known yet: not blocked');
  assert.equal(m.statusFromError(new m.EngineError('offline')), 'offline');
  assert.equal(m.statusFromError(new m.EngineError('unauthorised')), 'unauthorised');
  assert.equal(m.statusFromError(new m.EngineError('failed')), 'offline');

  // ─── Address rule ─────────────────────────────────────────────────────────
  assert.equal(m.normaliseEngineAddress('http://127.0.0.1:8791'), 'http://127.0.0.1:8791');
  assert.equal(m.normaliseEngineAddress('127.0.0.1:8791/'), 'http://127.0.0.1:8791');
  assert.equal(m.normaliseEngineAddress(' http://localhost:9000 '), 'http://localhost:9000');
  assert.equal(m.normaliseEngineAddress('http://[::1]:8791'), 'http://[::1]:8791');
  assert.equal(m.normaliseEngineAddress('https://evil.example.com'), null, 'only this Mac');
  assert.equal(m.normaliseEngineAddress('http://127.0.0.1.evil.com:8791'), null);
  assert.equal(m.normaliseEngineAddress('http://127.0.0.1:8791/path'), null);
  assert.equal(m.normaliseEngineAddress('file:///etc'), null);
  assert.equal(m.normaliseEngineAddress(''), null);

  // ─── Download name ────────────────────────────────────────────────────────
  assert.equal(m.fileNameFromDisposition(`attachment; filename="SOX-1844_ES.docx"; filename*=UTF-8''SOX-1844%20%E2%80%94%20ES.docx`), 'SOX-1844 — ES.docx');
  assert.equal(m.fileNameFromDisposition('attachment; filename="SOX-1838_ES.docx"'), 'SOX-1838_ES.docx');
  assert.equal(m.fileNameFromDisposition('attachment; filename=plain.docx'), 'plain.docx');
  assert.equal(m.fileNameFromDisposition(null), null);

  // ─── The client against a local server ────────────────────────────────────
  const TOKEN = 'secret-code';
  let streamCalls = 0;
  const afters = [];
  const posts = [];
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { code: 'unauthorised', message: 'The engine needs its code.' } }));
    }
    if (url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(health(true, true)));
    }
    if (url.pathname === '/briefs/br_missing') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { code: 'not_found', message: 'No such brief.' } }));
    }
    if (url.pathname === '/briefs') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ briefs: [{ id: 'br_1', name: 'SOX-1' }] }));
    }
    if (url.pathname === '/briefs/br_1/export.docx') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="SOX-1.docx"' });
      return res.end('DOCX');
    }
    if (url.pathname === '/briefs/br_1/regen') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ brief: { id: 'br_1', rows: [], seen: JSON.parse(body) }, changed: ['r1'] }));
      });
      return;
    }
    if (url.pathname === '/reviews/rv_1/sets/bad') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ brief: { id: 'br_1', rows: [] } }));
    }
    const reviewPost = /^\/reviews\/rv_1\/(suggestions|sets)\/([^/]+)$/.exec(url.pathname);
    if (reviewPost && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const sent = JSON.parse(body);
        posts.push({ kind: reviewPost[1], id: decodeURIComponent(reviewPost[2]), sent });
        if (!sent.override) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: { code: 'would_regress', message: 'x', new: [{ text: 'S01 · 02: too long.', level: 'judge', rowId: 'r2' }] } }));
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (reviewPost[1] === 'suggestions') {
          return res.end(JSON.stringify({ brief: { id: 'br_1', rows: [] }, suggestion: { id: 's1', state: 'accepted' }, changed: ['r2'] }));
        }
        res.end(JSON.stringify({ brief: { id: 'br_1', rows: [] }, suggestions: [{ id: 's1', state: 'accepted' }, { id: 's2', state: 'accepted' }, { nope: 1 }], changed: ['r2', 'r3', 4] }));
      });
      return;
    }
    if (url.pathname === '/batches/b_1/events') {
      streamCalls += 1;
      afters.push(url.searchParams.get('after'));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (streamCalls === 1) {
        // Two events, a heartbeat, then the connection drops mid-frame.
        res.write('retry: 50\n\n');
        res.write('id: 1\nevent: progress\ndata: {"line":"Reading the reference"}\n\n');
        res.write(': heartbeat\n\n');
        res.write('id: 2\nevent: status\ndata: {"task":"SOX-1","status":"writing"}\n\n');
        res.write('id: 3\nevent: progress\ndata: {"line":"half');
        setTimeout(() => res.destroy(), 20);
        return;
      }
      if (streamCalls === 2) {
        res.end(); // closes cleanly without done: read again
        return;
      }
      res.write('id: 3\nevent: progress\ndata: {"line":"Writing"}\n\n');
      res.write('id: 4\nevent: done\ndata: {"ok":true}\n\n');
      return; // left open: the client stops by itself at done
    }
    if (url.pathname === '/batches/b_gone/events') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { code: 'not_found', message: 'No such batch.' } }));
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const client = m.createEngineClient({ baseUrl: `${base}/`, token: TOKEN });
  assert.equal((await client.health()).engine.signedIn, true);
  assert.deepEqual((await client.listBriefs()).map((b) => b.id), ['br_1']);
  await assert.rejects(client.getBrief('br_missing'), (err) => err.code === 'not_found' && err.message === 'No such brief.');
  const regen = await client.regen('br_1', { target: 'line', rowId: 'r1', instruction: 'Shorter' });
  assert.deepEqual(regen.changed, ['r1']);
  assert.deepEqual(regen.brief.seen, { target: 'line', rowId: 'r1', instruction: 'Shorter' });
  const doc = await client.exportDocx('br_1', { fallbackName: 'ignored' });
  assert.equal(doc.fileName, 'SOX-1.docx');
  assert.equal(await doc.blob.text(), 'DOCX');

  // One suggestion: refused with the list, then applied with override.
  await assert.rejects(
    client.resolveSuggestion('rv_1', 's1', { action: 'accept' }),
    (err) => err.code === 'would_regress' && err.problems.length === 1 && err.problems[0].rowId === 'r2',
  );
  const anyway = await client.resolveSuggestion('rv_1', 's1', { action: 'accept', override: true });
  assert.equal(anyway.suggestion.state, 'accepted');
  assert.deepEqual(anyway.changed, ['r2']);
  assert.deepEqual(posts.at(-1), { kind: 'suggestions', id: 's1', sent: { action: 'accept', override: true } });
  // A set: the group in the address, one call, the members back.
  await assert.rejects(client.acceptSuggestionSet('rv_1', 'f 1/x'), (err) => err.code === 'would_regress' && err.problems.length === 1);
  assert.deepEqual(posts.at(-1), { kind: 'sets', id: 'f 1/x', sent: { action: 'accept' } }, 'the group is sent whole, in one segment');
  const setOut = await client.acceptSuggestionSet('rv_1', 'f1', { action: 'accept', override: true });
  assert.deepEqual(setOut.suggestions.map((x) => x.id), ['s1', 's2'], 'entries without an id are dropped');
  assert.deepEqual(setOut.changed, ['r2', 'r3']);
  assert.equal(setOut.brief.id, 'br_1');
  assert.deepEqual(posts.at(-1).sent, { action: 'accept', override: true });
  await assert.rejects(client.acceptSuggestionSet('rv_1', 'bad', { action: 'accept', override: true }), (err) => err.code === 'failed', 'an answer with no suggestions');

  const wrong = m.createEngineClient({ baseUrl: base, token: 'nope' });
  await assert.rejects(wrong.health(), (err) => err.code === 'unauthorised');

  const offline = m.createEngineClient({ baseUrl: 'http://127.0.0.1:9', token: TOKEN });
  await assert.rejects(offline.health(), (err) => err.code === 'offline');

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(client.health(aborted.signal), (err) => m.isAbortError(err));

  const got = [];
  const states = [];
  const ctl = new AbortController();
  const guard = setTimeout(() => ctl.abort(), 10_000);
  await client.batchEvents('b_1', (x) => got.push(x), ctl.signal, { onState: (s) => states.push(s) });
  clearTimeout(guard);
  assert.equal(ctl.signal.aborted, false, 'stopped at done, not by the guard');
  assert.deepEqual(got.map((x) => [x.type, x.id]), [['progress', 1], ['status', 2], ['progress', 3], ['done', 4]]);
  assert.equal(got[2].line, 'Writing', 'the frame cut off by the drop is not delivered');
  assert.deepEqual(afters, [null, '2', '2'], 'reconnects after the last id seen');
  assert.ok(states.includes('reconnecting'));

  await assert.rejects(
    client.batchEvents('b_gone', () => {}, new AbortController().signal),
    (err) => err.code === 'not_found',
    'a gone job stops the reading',
  );

  // An abort while waiting to reconnect resolves quietly.
  const quiet = new AbortController();
  const offlineStream = offline.batchEvents('b_1', () => {}, quiet.signal);
  setTimeout(() => quiet.abort(), 100);
  await offlineStream;

  console.log('check-engine-client: all checks passed');
} finally {
  if (server) {
    server.closeAllConnections?.();
    server.close();
  }
  rmSync(dir, { recursive: true, force: true });
}
