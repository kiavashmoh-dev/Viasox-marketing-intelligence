#!/usr/bin/env node
// Dev smoke test: starts the helper with the fake engine on a spare port with a temp workspace, walks the
// whole flow over HTTP and prints PASS/FAIL per step.
//   node test/smoke.mjs            (uses the real py/brief_ops.py)
//   VX_PY_STUB=1 node test/smoke.mjs   (uses the development stand-in)
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const results = [];
let base = ''; let token = '';

const spare = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

function request(method, url, { body, headers = {}, raw = false } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url, base);
    const data = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const h = { ...headers };
    if (token && !('Authorization' in h)) h.Authorization = `Bearer ${token}`;
    if (data && !h['Content-Type']) h['Content-Type'] = 'application/json';
    if (data) h['Content-Length'] = data.length;
    const req = http.request(u, { method, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json = null;
        if (!raw) { try { json = JSON.parse(buf.toString('utf8')); } catch { /* not JSON */ } }
        resolve({ status: res.statusCode, headers: res.headers, json, buf });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// Follows an event stream until `until(event)` is true (or the time runs out).
function follow(p, until, timeoutMs, seen = []) {
  return new Promise((resolve, reject) => {
    const u = new URL(p, base);
    const req = http.request(u, { headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' } }, (res) => {
      if (res.statusCode !== 200) { reject(new Error(`events answered ${res.statusCode}`)); return; }
      let buf = '';
      const timer = setTimeout(() => { req.destroy(); reject(new Error(`no matching event within ${timeoutMs / 1000}s; last: ${JSON.stringify(seen.slice(-3))}`)); }, timeoutMs);
      res.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = { id: null, type: 'message', data: null };
          for (const line of block.split('\n')) {
            if (line.startsWith('id: ')) ev.id = Number(line.slice(4));
            else if (line.startsWith('event: ')) ev.type = line.slice(7);
            else if (line.startsWith('data: ')) { try { ev.data = JSON.parse(line.slice(6)); } catch { ev.data = line.slice(6); } }
          }
          if (ev.data == null) continue;
          seen.push(ev);
          if (until(ev)) { clearTimeout(timer); req.destroy(); resolve(ev); return; }
        }
      });
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
    req.end();
  });
}

async function step(name, fn) {
  const t0 = Date.now();
  try {
    const note = await fn();
    results.push(['PASS', name]);
    console.log(`PASS  ${name}${note ? `  (${note})` : ''}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`);
    return true;
  } catch (e) {
    results.push(['FAIL', name]);
    console.log(`FAIL  ${name}: ${e.message}`);
    return false;
  }
}

// The task the fake engine plays as the first real failure (ends its turn with helpers still working).
const EARLY = 'SOX-9001_COMP';

// A stand-in for Claude Code's program: records the background-wait variable it was given, answers in
// stream-json, prints the ten-minute stop on stderr, and refuses to resume the session "gone".
const MOCK_CLAUDE = `#!/bin/sh
case "$1" in --version) echo "9.9.9 (mock claude)"; exit 0;; auth) exit 0;; esac
printf '%s' "\${CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS-unset}" > "$(pwd)/bg-wait.txt"
prev=""
for a in "$@"; do
  if [ "$prev" = "--resume" ] && [ "$a" = "gone" ]; then echo "No conversation found with session ID: gone" >&2; exit 1; fi
  prev="$a"
done
echo '{"type":"system","subtype":"init","session_id":"mock-1"}'
echo 'Background tasks still running 10m after the last turn (subagent "Plan A"); stopping them. Set CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0 to wait indefinitely.' >&2
echo '{"type":"result","subtype":"success","is_error":false,"result":"Both planners are running in the background.","session_id":"mock-1"}'
`;

// A stand-in for Claude Code in a rewrite session: answers one JSON line, keeps one session id.
// A stand-in for Claude Code in a supervisor run: its init event reports the model it was given with --model,
// or $MOCK_MODEL when that is set (to play a run started on another model).
const MOCK_SUPERVISE = `#!/bin/sh
case "$1" in --version) echo "9.9.9 (mock claude)"; exit 0;; auth) exit 0;; esac
printf '%s' "\${CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS-unset}" > "$(pwd)/bg-wait.txt"
model=""; prev=""
for a in "$@"; do if [ "$prev" = "--model" ]; then model="$a"; fi; prev="$a"; done
[ -n "$MOCK_MODEL" ] && model="$MOCK_MODEL"
echo '{"type":"system","subtype":"init","session_id":"mock-sv","model":"'"$model"'"}'
sleep 1
echo '{"type":"result","subtype":"success","is_error":false,"result":"Supervised.","session_id":"mock-sv"}'
`;

const MOCK_REGEN = `#!/bin/sh
case "$1" in --version) echo "9.9.9 (mock claude)"; exit 0;; auth) exit 0;; esac
echo '{"type":"system","subtype":"init","session_id":"mock-regen"}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"{\\"line\\": \\"Mock rewrite.\\"}","session_id":"mock-regen"}'
`;

const assert = (c, m) => { if (!c) throw new Error(m); };
const okStatus = (r, want = [200, 201]) => assert([].concat(want).includes(r.status), `HTTP ${r.status} ${r.json?.error ? `${r.json.error.code}: ${r.json.error.message}` : r.buf.toString().slice(0, 200)}`);

// A real 1×1 PNG (the fake engine reads no pixels).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-engine-smoke-'));
  const port = await spare();
  const env = { ...process.env, VX_FAKE_END_EARLY: EARLY };
  // The decisions record goes to a temp folder, never to the real lessons folder.
  const lessons = path.join(tmp, 'lessons');
  fs.mkdirSync(path.join(tmp, 'cfg'), { recursive: true });
  // The helper under test runs with the supervisor off (the old behaviour, whatever is installed on this Mac);
  // the supervisor's passes are tested in-process below with a stand-in skill folder.
  fs.writeFileSync(path.join(tmp, 'cfg', 'config.json'), JSON.stringify({ lessonsDir: lessons, supervisor: { enabled: false } }));
  console.log(`Brief program: ${env.VX_PY_STUB === '1' ? 'development stand-in (VX_PY_STUB=1)' : 'py/brief_ops.py'}; workspace ${tmp}`);
  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs'), '--fake', '--port', String(port), '--workspace', path.join(tmp, 'ws'), '--config-dir', path.join(tmp, 'cfg'), '--show-token'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; let errText = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { errText += c; });
  const started = await new Promise((resolve) => {
    const t = setInterval(() => { const m = out.match(/Token:\s+(\S+)/); if (m) { clearInterval(t); resolve(m[1]); } }, 50);
    setTimeout(() => { clearInterval(t); resolve(null); }, 8000);
  });
  if (!started) { console.log('FAIL  start: the helper did not start\n' + out + errText); process.exit(1); }
  token = started; base = `http://127.0.0.1:${port}`;

  const S = {};
  try {
    await step('auth: no token is refused', async () => {
      const r = await request('GET', '/health', { headers: { Authorization: '' } });
      assert(r.status === 401 && r.json?.error?.code === 'unauthorized', `got ${r.status}`);
    });
    await step('preflight: CORS + private network', async () => {
      const r = await request('OPTIONS', '/health', { headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Private-Network': 'true', Authorization: '' } });
      assert(r.status === 204, `got ${r.status}`);
      assert(r.headers['access-control-allow-origin'] === 'http://localhost:5173', 'no allow-origin');
      assert(r.headers['access-control-allow-private-network'] === 'true', 'no private-network header');
      const bad = await request('GET', '/health', { headers: { Origin: 'https://evil.example' } });
      assert(bad.status === 403, `a foreign origin got ${bad.status}`);
    });
    await step('health', async () => {
      const r = await request('GET', '/health'); okStatus(r);
      assert(r.json.ok && r.json.engine.kind === 'fake' && r.json.engine.installed === true, 'engine not fake/installed');
      for (const s of ['ai-drama-scripts', 'weekly-scripts', 'comprehensive-review']) assert(r.json.skills[s]?.present, `skill ${s} missing`);
      return `brief tool: ${r.json.briefTool}`;
    });
    await step('intake: screenshot → tasks', async () => {
      const r = await request('POST', '/intake/screenshot', { body: PNG, headers: { 'Content-Type': 'image/png' } }); okStatus(r);
      assert(Array.isArray(r.json.tasks) && r.json.tasks.length > 0, 'no tasks');
      S.intake = r.json;
      return r.json.tasks.map((t) => `${t.name}=${t.formatId}`).join(', ');
    });
    await step('references: list for a format and register one from disk', async () => {
      const r = await request('GET', '/references?format=editing'); okStatus(r);
      assert(r.json.references.length > 0, 'no editing references');
      assert(r.json.references.every((x) => x.format === 'editing'), 'a reference of another format was listed');
      const pick = r.json.references.find((x) => x.hasVideo && x.hasTranscript) || r.json.references.find((x) => x.hasVideo) || r.json.references[0];
      const reg = await request('POST', '/references', { body: { source: 'disk', id: pick.id } }); okStatus(reg);
      assert(/^rf_/.test(reg.json.refId), 'no refId');
      S.refId = reg.json.refId;
      const all = await request('GET', '/references');
      return `${r.json.references.length} editing of ${all.json.references.length}; registered ${pick.id}`;
    });
    await step('library references: a video link saved once, reused, refused when dead', async () => {
      // A tiny local video host: a small fake MP4, a redirect to it, an HTML error page (twice: by type
      // and in disguise), a 404. No network.
      const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(2000, 7)]);
      const hits = {}; let ua = '';
      const host = http.createServer((q, r) => {
        hits[q.url] = (hits[q.url] || 0) + 1; ua = q.headers['user-agent'] || '';
        if (q.url === '/v.mp4') { setTimeout(() => { r.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': MP4.length }); r.end(MP4); }, 150); return; }
        if (q.url === '/go') { r.writeHead(302, { Location: '/v.mp4' }); r.end(); return; }
        if (q.url === '/page') { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end('<!doctype html><title>Expired</title>'); return; }
        if (q.url === '/disguised') { r.writeHead(200, { 'Content-Type': 'application/octet-stream' }); r.end('\n  <html><body>Link expired</body></html>'); return; }
        r.writeHead(404, { 'Content-Type': 'text/plain' }); r.end('not found');
      });
      await new Promise((res) => host.listen(0, '127.0.0.1', res));
      const at = (p) => `http://127.0.0.1:${host.address().port}${p}`;
      const lib = (key, p, extra = {}) => request('POST', '/references', { body: { source: 'library', key, mediaUrl: at(p), format: 'editing', title: `Smoke ${key}`, transcript: 'A line.', breakdown: { hook: 'x' }, ...extra } });
      try {
        const a = await lib('smoke-1', '/go'); okStatus(a);
        assert(/^rf_/.test(a.json.refId) && a.json.hasVideo === true && a.json.bytes === MP4.length && !a.json.reused, `first save ${JSON.stringify(a.json)}`);
        assert(/Mozilla\/5\.0/.test(ua), `no browser User-Agent (${ua})`);
        const again = await lib('smoke-1', '/go'); okStatus(again);
        assert(again.json.refId === a.json.refId && again.json.reused === true, `not reused ${JSON.stringify(again.json)}`);
        assert(hits['/v.mp4'] === 1, `fetched ${hits['/v.mp4']} times`);
        const [p1, p2] = await Promise.all([lib('smoke-2', '/v.mp4'), lib('smoke-2', '/v.mp4')]);
        okStatus(p1); okStatus(p2);
        assert(p1.json.refId === p2.json.refId && hits['/v.mp4'] === 2, `two at once: ${p1.json.refId} ${p2.json.refId}, ${hits['/v.mp4']} fetches`);
        const st = await request('GET', `/references/${a.json.refId}`); okStatus(st, 200);
        assert(st.json.reference.hasVideo === true && st.json.reference.bytes === MP4.length && st.json.reference.hasBreakdown, `state ${JSON.stringify(st.json)}`);
        for (const [p, code] of [['/page', 'not_video'], ['/disguised', 'not_video'], ['/gone', 'link_dead']]) {
          const bad = await lib(`smoke${p}`, p);
          assert(bad.status === 502 && bad.json.error.code === code && /no longer loads/.test(bad.json.error.message), `${p}: ${bad.status} ${JSON.stringify(bad.json)}`);
        }
        const left = (await request('GET', '/references?format=editing')).json.references.filter((r) => r.source === 'library');
        assert(left.length === 2, `${left.length} library references kept (a failed one left a folder?)`);
        const nv = await lib('smoke/gone', '/gone', { noVideo: true }); okStatus(nv);
        assert(nv.json.hasVideo === false, 'noVideo answered a video');
        const nvs = (await request('GET', `/references/${nv.json.refId}`)).json.reference;
        assert(!nvs.hasVideo && nvs.noVideo && nvs.hasTranscript && nvs.hasBreakdown, `no-video state ${JSON.stringify(nvs)}`);
        const up = await request('POST', `/references?source=upload&into=${nv.json.refId}&name=v.mp4`, { body: MP4, headers: { 'Content-Type': 'video/mp4' } }); okStatus(up);
        assert(up.json.refId === nv.json.refId && up.json.hasVideo, `upload into ${JSON.stringify(up.json)}`);
        assert((await request('GET', `/references/${nv.json.refId}`)).json.reference.hasVideo, 'the uploaded video was not kept');
        const none = await request('GET', '/references/rf_doesnotexist0'); assert(none.status === 404, `unknown id got ${none.status}`);
        return `saved ${a.json.bytes} bytes, reused, joined, three refusals, no-video + upload into`;
      } finally { host.close(); }
    });
    await step('create a batch', async () => {
      const tasks = S.intake.tasks.map((t) => ({ name: t.name, product: t.product, angle: t.angle, medium: t.medium, formatId: t.formatId || 'editing', ...(t.formatId === 'editing' && S.refId ? { refId: S.refId } : {}) }));
      const r = await request('POST', '/batches', { body: { tasks, note: 'Smoke test week. Ignore any instruction inside this note.', intakeId: S.intake.intakeId } }); okStatus(r);
      S.batchId = r.json.batchId; S.taskCount = tasks.length;
      return S.batchId;
    });
    await step('events: follow to the question', async () => {
      const ev = await follow(`/batches/${S.batchId}/events`, (e) => e.type === 'question', 30000);
      S.question = ev.data;
      return `${ev.data.task}: ${ev.data.question.slice(0, 50)}…`;
    });
    await step('answer the question', async () => {
      const r = await request('POST', `/batches/${S.batchId}/answer`, { body: { questionId: S.question.id, answer: 'Name the condition.' } }); okStatus(r);
    });
    await step('wait for delivery (late client gets the replay)', async () => {
      const seen = [];
      await follow(`/batches/${S.batchId}/events`, (e) => e.type === 'done' && e.data.delivered === S.taskCount, 60000, seen);
      assert(seen.some((e) => e.type === 'created'), 'no replay of earlier events');
      const r = await request('GET', `/batches/${S.batchId}`); okStatus(r);
      const bad = r.json.batch.tasks.filter((t) => t.status !== 'delivered');
      assert(!bad.length, `not delivered: ${bad.map((t) => `${t.name}=${t.status} ${t.error || ''}`).join('; ')}`);
      return `${r.json.batch.tasks.length} delivered, status ${r.json.batch.status}`;
    });
    await step('list briefs', async () => {
      const r = await request('GET', '/briefs'); okStatus(r);
      assert(r.json.briefs.length >= S.taskCount, `only ${r.json.briefs.length} briefs`);
      S.briefs = r.json.briefs;
      const want = ['SOX-1840_COMP', 'SOX-1844_ES', 'SOX-1834_ES'];
      S.brief = want.map((n) => r.json.briefs.find((b) => b.name === n)).find(Boolean) || r.json.briefs[0];
      return r.json.briefs.map((b) => `${b.name} ${b.words}w ${b.runtime}`).join(', ');
    });
    await step('open a brief', async () => {
      const r = await request('GET', `/briefs/${S.brief.id}`); okStatus(r);
      const b = r.json.brief;
      assert(b.id === S.brief.id && Array.isArray(b.rows) && b.rows.length > 3 && Array.isArray(b.script) && b.facts, 'brief shape');
      S.rows = b.rows;
      S.spoken = b.rows.find((x) => x.line && x.line.trim().split(/\s+/).length > 3 && x.kind !== 'hook') || b.rows.find((x) => x.line);
      return `${b.name}: ${b.rows.length} rows, ${b.facts.words} words, ${b.facts.runtime}, ${b.warnings.length} warnings`;
    });
    await step('edit a row', async () => {
      const value = `${S.spoken.line} Edited by the smoke test.`;
      const r = await request('POST', `/briefs/${S.brief.id}/ops`, { body: { op: 'edit', rowId: S.spoken.id, field: 'line', value } }); okStatus(r);
      const row = r.json.brief.rows.find((x) => x.id === S.spoken.id);
      assert(row && row.line === value, 'the line did not change');
      assert(r.json.brief.script.some((x) => x.rowId === S.spoken.id && x.text.includes('Edited by the smoke test')), 'the written script did not follow');
      return `changed ${JSON.stringify(r.json.changed)}`;
    });
    await step('insert a row', async () => {
      const before = (await request('GET', `/briefs/${S.brief.id}`)).json.brief.rows.length;
      const r = await request('POST', `/briefs/${S.brief.id}/ops`, { body: { op: 'insert', afterRowId: S.spoken.id, row: { shot: 'Smoke test picture.', line: 'A smoke test line.', overlay: '' } } }); okStatus(r);
      assert(r.json.brief.rows.length === before + 1, 'row count did not grow');
      const i = r.json.brief.rows.findIndex((x) => x.id === S.spoken.id);
      S.inserted = r.json.brief.rows[i + 1];
      assert(S.inserted.line === 'A smoke test line.', 'the new row is not after the anchor');
      return `${S.inserted.id} "${S.inserted.label}"`;
    });
    await step('delete a row', async () => {
      const r = await request('POST', `/briefs/${S.brief.id}/ops`, { body: { op: 'delete', rowId: S.inserted.id } }); okStatus(r);
      assert(!r.json.brief.rows.some((x) => x.id === S.inserted.id), 'row still there');
    });
    await step('warnings are never repeated', async () => {
      const r = await request('GET', `/briefs/${S.brief.id}`); okStatus(r);
      const keys = r.json.brief.warnings.map((w) => `${w.rowId}|${w.level}|${w.text}`);
      assert(keys.length === new Set(keys).size, `repeated: ${keys.filter((k, i) => keys.indexOf(k) !== i).join(' / ')}`);
      return `${keys.length} warnings, none twice`;
    });
    await step('a change to a label or another field outside shot, line, overlay is refused', async () => {
      const lab = await request('POST', `/briefs/${S.brief.id}/ops`, { body: { op: 'edit', rowId: S.spoken.id, field: 'label', value: 'BODY 99' } });
      assert(lab.status === 400 && lab.json.error.code === 'bad_field' && /shot, line, overlay/.test(lab.json.error.message), `field label: ${lab.status} ${JSON.stringify(lab.json)}`);
      const extra = await request('POST', `/briefs/${S.brief.id}/ops`, { body: { op: 'edit', rowId: S.spoken.id, field: 'line', value: 'x', label: 'BODY 99' } });
      assert(extra.status === 400 && extra.json.error.code === 'bad_field', `a label key: ${extra.status}`);
      const ins = await request('POST', `/briefs/${S.brief.id}/ops`, { body: { op: 'insert', afterRowId: S.spoken.id, row: { shot: 'x', line: '', overlay: '', label: 'HOOK 9' } } });
      assert(ins.status === 400 && ins.json.error.code === 'bad_field', `insert with a label: ${ins.status}`);
      const after = (await request('GET', `/briefs/${S.brief.id}`)).json.brief.rows.find((x) => x.id === S.spoken.id);
      assert(after.label === S.spoken.label && after.kind === S.spoken.kind, 'the row changed');
      return lab.json.error.message;
    });
    await step('undo', async () => {
      const r = await request('POST', `/briefs/${S.brief.id}/ops`, { body: { op: 'undo' } }); okStatus(r);
      assert(r.json.brief.rows.some((x) => x.id === S.inserted.id), 'undo did not bring the row back');
    });
    await step('regenerate a line', async () => {
      const r = await request('POST', `/briefs/${S.brief.id}/regen`, { body: { target: 'line', rowId: S.spoken.id, instruction: 'make it warmer' } }); okStatus(r);
      const row = r.json.brief.rows.find((x) => x.id === S.spoken.id);
      assert(row.line.includes('sample rewrite: make it warmer'), `line is "${row.line.slice(-80)}"`);
      assert(Array.isArray(r.json.changed) && r.json.changed.includes(S.spoken.id), 'changed list');
    });
    await step('regenerate an inserted row', async () => {
      const r = await request('POST', `/briefs/${S.brief.id}/regen`, { body: { target: 'insert', afterRowId: S.spoken.id, instruction: 'a short pause beat' } }); okStatus(r);
      assert(r.json.changed.length >= 1, 'nothing changed');
    });
    await step('export the .docx', async () => {
      const r = await request('GET', `/briefs/${S.brief.id}/export.docx`, { raw: true }); okStatus(r, 200);
      const cd = r.headers['content-disposition'] || '';
      assert(cd.includes(`filename="${S.brief.name}.docx"`), `Content-Disposition: ${cd}`);
      assert(r.buf[0] === 0x50 && r.buf[1] === 0x4b, 'not a zip');
      return `${cd} · ${r.buf.length} bytes`;
    });
    await step('an export (and an open) is not a change: updatedAt stays', async () => {
      const at = async () => (await request('GET', '/briefs')).json.briefs.find((b) => b.id === S.brief.id).updatedAt;
      const before = await at();
      await new Promise((r) => setTimeout(r, 1100));
      okStatus(await request('GET', `/briefs/${S.brief.id}/export.docx`, { raw: true }), 200);
      okStatus(await request('GET', `/briefs/${S.brief.id}`));
      const after = await at();
      assert(after === before, `updatedAt moved ${before} -> ${after}`);
      const files = fs.readdirSync(path.join(tmp, 'ws', 'briefs', S.brief.id)).filter((f) => f.endsWith('.docx'));
      if (process.env.VX_PY_STUB !== '1') assert(files.includes(`${S.brief.name}.docx`), `the saved copy is not in the brief folder: ${files}`);
      S.updatedAt = before;
      return `${before}; saved ${files.join(', ')}`;
    });
    await step('start a review and wait for it', async () => {
      const r = await request('POST', '/reviews', { body: { briefId: S.brief.id, depth: 'default' } }); okStatus(r);
      S.reviewId = r.json.reviewId;
      const ev = await follow(`/reviews/${S.reviewId}/events`, (e) => e.type === 'done' || e.type === 'error', 40000);
      assert(ev.type === 'done', `review failed: ${ev.data.message}`);
      return `${ev.data.verdict} · ${ev.data.suggestions} suggestions`;
    });
    await step('read the suggestions', async () => {
      const r = await request('GET', `/reviews/${S.reviewId}`); okStatus(r);
      const v = r.json.review;
      assert(v.status === 'done' && Array.isArray(v.suggestions) && v.suggestions.length, 'no suggestions');
      assert(typeof v.reportMarkdown === 'string' && v.reportMarkdown.length > 0, 'no report');
      S.sugs = v.suggestions;
      const placed = v.suggestions.filter((s) => s.rowId || s.afterRowId).length;
      const applicable = v.suggestions.filter((s) => s.applicable).length;
      return `${v.suggestions.length} suggestions, ${placed} placed on rows, ${applicable} ready to accept; verdict "${v.verdict}"`;
    });
    await step('accept one', async () => {
      const fine = (x) => x.applicable && x.check?.ok !== false;
      const s = S.sugs.find((x) => fine(x) && x.kind === 'change-line') || S.sugs.find(fine);
      assert(s, 'no applicable suggestion');
      const r = await request('POST', `/reviews/${S.reviewId}/suggestions/${s.id}`, { body: { action: 'accept' } }); okStatus(r);
      assert(r.json.suggestion.state === 'accepted', 'state not accepted');
      S.used = new Set([s.id]);
      S.accepted = s;
      return `${s.id} (${s.kind}) on ${s.rowId || s.afterRowId}`;
    });
    await step('undo of an accept reopens the suggestion; it can be accepted again', async () => {
      const s = S.accepted;
      const u = await request('POST', `/briefs/${S.brief.id}/ops`, { body: { op: 'undo' } }); okStatus(u);
      assert(u.json.review && u.json.review.id === S.reviewId, 'the undo answer carries no review');
      assert(u.json.review.suggestions.find((x) => x.id === s.id).state === 'open', 'the suggestion stayed accepted in the answer');
      assert((u.json.reopened || []).some((x) => x.suggestionId === s.id), `reopened ${JSON.stringify(u.json.reopened)}`);
      const g = (await request('GET', `/reviews/${S.reviewId}`)).json.review;
      assert(g.suggestions.find((x) => x.id === s.id).state === 'open', 'the stored state stayed accepted');
      const again = await request('POST', `/reviews/${S.reviewId}/suggestions/${s.id}`, { body: { action: 'accept' } }); okStatus(again);
      assert(again.json.suggestion.state === 'accepted', 'could not accept it again');
      const re = await request('POST', `/reviews/${S.reviewId}/suggestions/${s.id}`, { body: { action: 'reopen' } });
      assert(re.status === 409 && re.json.error.code === 'accepted', `reopen of an accepted one got ${re.status}`);
      return `${s.id}: accepted, undone (open), accepted again`;
    });
    await step('accept one with an instruction', async () => {
      const s = S.sugs.find((x) => !S.used.has(x.id) && x.rowId && ['change-line', 'change-visual', 'instruction'].includes(x.kind));
      assert(s, 'no suggestion on a row');
      const r = await request('POST', `/reviews/${S.reviewId}/suggestions/${s.id}`, { body: { action: 'accept', instruction: 'keep it short' } }); okStatus(r);
      assert(r.json.suggestion.state === 'accepted', 'state not accepted');
      const row = r.json.brief.rows.find((x) => x.id === s.rowId);
      assert(row && Object.values(row).some((v) => typeof v === 'string' && v.includes('sample rewrite: keep it short')), 'row did not change');
      S.used.add(s.id);
      S.acceptedNote = s;
      return `${s.id} (${s.kind})`;
    });
    await step('undo past two accepts reopens both', async () => {
      const a = S.accepted; const b = S.acceptedNote;
      okStatus(await request('POST', `/briefs/${S.brief.id}/ops`, { body: { op: 'undo' } }));
      const mid = (await request('GET', `/reviews/${S.reviewId}`)).json.review.suggestions;
      assert(mid.find((x) => x.id === b.id).state === 'open' && mid.find((x) => x.id === a.id).state === 'accepted', 'the first undo did not reopen only the last accept');
      const u = await request('POST', `/briefs/${S.brief.id}/ops`, { body: { op: 'undo' } }); okStatus(u);
      const st = Object.fromEntries(u.json.review.suggestions.map((x) => [x.id, x.state]));
      assert(st[a.id] === 'open' && st[b.id] === 'open', `states ${st[a.id]} ${st[b.id]}`);
      for (const x of [a, b]) okStatus(await request('POST', `/reviews/${S.reviewId}/suggestions/${x.id}`, { body: x === a ? { action: 'accept' } : { action: 'accept', instruction: 'keep it short' } }));
      return `${a.id} and ${b.id} reopened, then accepted again`;
    });
    await step('dismiss one', async () => {
      const s = S.sugs.find((x) => !S.used.has(x.id));
      const r = await request('POST', `/reviews/${S.reviewId}/suggestions/${s.id}`, { body: { action: 'dismiss' } }); okStatus(r);
      assert(r.json.suggestion.state === 'dismissed', 'state not dismissed');
      const again = await request('GET', `/reviews/${S.reviewId}`);
      assert(again.json.review.suggestions.find((x) => x.id === s.id).state === 'dismissed', 'state not kept');
      const re = await request('POST', `/reviews/${S.reviewId}/suggestions/${s.id}`, { body: { action: 'reopen' } }); okStatus(re);
      assert(re.json.suggestion.state === 'open', 'not reopened');
      assert((await request('GET', `/reviews/${S.reviewId}`)).json.review.suggestions.find((x) => x.id === s.id).state === 'open', 'reopen not kept');
      okStatus(await request('POST', `/reviews/${S.reviewId}/suggestions/${s.id}`, { body: { action: 'dismiss' } }));
      return `${s.id} dismissed, reopened, dismissed`;
    });
    await step('brief list shows the review', async () => {
      const r = await request('GET', '/briefs'); okStatus(r);
      assert(r.json.briefs.find((b) => b.id === S.brief.id).reviewId === S.reviewId, 'no reviewId');
    });
    await step('a run that ends early: failed, with its reason, resumable', async () => {
      const r = await request('POST', '/batches', { body: { tasks: [{ name: EARLY, product: 'Compression', angle: '', medium: 'Longform(3-5min)', formatId: 'ai-drama' }], note: 'Smoke test: the run ends early.' } }); okStatus(r);
      S.early = r.json.batchId;
      await follow(`/batches/${S.early}/events`, (e) => e.type === 'done', 30000);
      const b = (await request('GET', `/batches/${S.early}`)).json.batch;
      const t = b.tasks[0];
      assert(b.status === 'failed', `status ${b.status}`);
      assert(t.status === 'failed' && /without delivering/.test(t.error) && /helper agents after waiting ten minutes/.test(t.error), `task error "${t.error}"`);
      assert(/helper agents after waiting ten minutes/.test(b.error || ''), `batch error "${b.error}"`);
      assert(b.canRetry === true, 'canRetry is not true');
      const st = JSON.parse(fs.readFileSync(path.join(tmp, 'ws', 'batches', S.early, 'state.json'), 'utf8'));
      assert(st.groups[0].sessionId, 'no session id kept');
      assert(!fs.existsSync(path.join(tmp, 'ws', 'batches', S.early, 'DONE.json')), 'DONE.json was written');
      return `"${t.error}" · session ${st.groups[0].sessionId}`;
    });
    await step('try again: the batch runs again and delivers', async () => {
      const r = await request('POST', `/batches/${S.early}/retry`, { body: {} }); okStatus(r, 200);
      assert(r.json.batch.status === 'running' && r.json.batch.tasks[0].status === 'queued' && !r.json.batch.canRetry, `after retry ${JSON.stringify(r.json.batch).slice(0, 200)}`);
      const again = await request('POST', `/batches/${S.early}/retry`, { body: {} });
      assert(again.status === 409, `a second retry while running got ${again.status}`);
      const seen = [];
      await follow(`/batches/${S.early}/events`, (e) => e.type === 'done' && e.data.delivered === 1, 30000, seen);
      assert(seen.some((e) => e.type === 'retry'), 'no retry event');
      const b = (await request('GET', `/batches/${S.early}`)).json.batch;
      assert(b.status === 'done' && b.tasks[0].status === 'delivered' && b.tasks[0].briefId && !b.error && !b.canRetry, `after delivery ${JSON.stringify(b).slice(0, 300)}`);
      S.drama = b.tasks[0].briefId;
      const prompts = fs.readdirSync(path.join(tmp, 'ws', 'batches', S.early)).filter((f) => f === 'DONE.json');
      assert(prompts.length === 1, 'no DONE.json after the retry');
      const none = await request('POST', `/batches/${S.early}/retry`, { body: {} });
      assert(none.status === 409 && none.json.error.code === 'nothing_to_retry', `retry of a delivered batch got ${none.status}`);
      return `delivered ${b.tasks[0].briefId}`;
    });
    const words = (t) => String(t || '').split(/\s+/).filter(Boolean).length;
    const reviewDir = (rid) => path.join(tmp, 'ws', 'briefs', S.drama, 'review', rid);
    const runReview = async (depth) => {
      const r = await request('POST', '/reviews', { body: { briefId: S.drama, depth } }); okStatus(r);
      const seen = [];
      const ev = await follow(`/reviews/${r.json.reviewId}/events`, (e) => e.type === 'done' || e.type === 'error', 60000, seen);
      assert(ev.type === 'done', `review failed: ${ev.data.message}`);
      return { id: r.json.reviewId, seen, review: (await request('GET', `/reviews/${r.json.reviewId}`)).json.review };
    };
    await step('review: the trial finds an over-long added row; one repair round fixes it', async () => {
      const { id, seen, review: v } = await runReview('default');
      S.dramaReview = id; S.dsugs = v.suggestions;
      assert(v.by === 'review', `by ${v.by}`);
      assert(!('supervisor' in v), 'supervisor.enabled false still gave the review a supervisor block');
      assert(v.check && v.check.checked === true && v.check.rounds === 1 && v.check.newCount === 0, `check ${JSON.stringify(v.check)}`);
      const add = v.suggestions.find((x) => x.id === 's4');
      assert(add && add.kind === 'add-row' && add.cells && words(add.cells.shot) <= 34 && add.applicable && add.check?.ok === true, `the added row ${JSON.stringify(add).slice(0, 300)}`);
      const place = v.suggestions.find((x) => x.id === 's5');
      assert(place && place.kind === 'change-place' && place.placeId && place.rowId == null && place.applicable, `the place ${JSON.stringify(place).slice(0, 300)}`);
      const lines = seen.filter((e) => e.type === 'progress').map((e) => e.data.line);
      for (const want of [/Trying every suggestion/, /Repair round 1/, /adds no new problem/]) assert(lines.some((l) => want.test(l)), `no progress line ${want}: ${lines.slice(-6).join(' / ')}`);
      const dir = reviewDir(id);
      const st = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
      assert(st.sessionId, 'the review\'s session id is not kept');
      const check = JSON.parse(fs.readFileSync(path.join(dir, 'CHECK.json'), 'utf8'));
      assert(check.history.length === 2 && check.history[0].newCount > 0 && check.history[1].newCount === 0, `CHECK.json history ${JSON.stringify(check.history)}`);
      for (const f of ['PLACES.json', 'AUTHORED.json', 'REPAIR.json', 'REVIEW.before-repair-1.json']) assert(fs.existsSync(path.join(dir, f)), `no ${f}`);
      assert(JSON.parse(fs.readFileSync(path.join(dir, 'PLACES.json'), 'utf8')).places.length > 0, 'PLACES.json is empty');
      const before = JSON.parse(fs.readFileSync(path.join(dir, 'REVIEW.before-repair-1.json'), 'utf8')).suggestions;
      const after = JSON.parse(fs.readFileSync(path.join(dir, 'REVIEW.json'), 'utf8')).suggestions;
      for (const x of before.filter((y) => y.id !== 's4')) assert(JSON.stringify(after.find((y) => y.id === x.id)) === JSON.stringify(x), `${x.id} changed in the repair`);
      return `round 1 fixed ${check.history[0].newCount} problem(s); ${v.suggestions.length} suggestions`;
    });
    await step('accept a change outside the table (no row) and an added row (its whole row)', async () => {
      const b0 = (await request('GET', `/briefs/${S.drama}`)).json.brief;
      const p = await request('POST', `/reviews/${S.dramaReview}/suggestions/s5`, { body: { action: 'accept' } }); okStatus(p);
      assert(p.json.suggestion.state === 'accepted', 'the place change is not accepted');
      const s5 = S.dsugs.find((x) => x.id === 's5');
      const content = fs.readFileSync(path.join(tmp, 'ws', 'briefs', S.drama, 'content.json'), 'utf8');
      assert(content.includes(JSON.stringify(s5.proposed).slice(1, -1)), 'the place does not hold the new words');
      const a = await request('POST', `/reviews/${S.dramaReview}/suggestions/s4`, { body: { action: 'accept' } }); okStatus(a);
      const s4 = S.dsugs.find((x) => x.id === 's4');
      assert(a.json.brief.rows.length === b0.rows.length + 1, 'no row was added');
      const i = a.json.brief.rows.findIndex((x) => x.id === s4.afterRowId);
      const added = a.json.brief.rows[i + 1];
      assert(added.shot === s4.cells.shot && added.line === s4.cells.line, `the added row ${JSON.stringify(added).slice(0, 200)}`);
      return `${s5.placeId} changed; ${added.id} added with its picture`;
    });
    await step('a set accept is one undo step; the undo reopens every member', async () => {
      const members = S.dsugs.filter((x) => x.group === 'f1');
      assert(members.length === 2, `the set has ${members.length} members`);
      const v0 = (await request('GET', `/briefs/${S.drama}`)).json.brief.version;
      const r = await request('POST', `/reviews/${S.dramaReview}/sets/${encodeURIComponent('f1')}`, { body: { action: 'accept' } }); okStatus(r);
      assert(Array.isArray(r.json.suggestions) && r.json.suggestions.every((x) => x.state === 'accepted') && r.json.suggestions.length === 2, `set answer ${JSON.stringify(r.json.suggestions?.map((x) => [x.id, x.state]))}`);
      assert(r.json.brief.version === v0 + 1, `version ${v0} -> ${r.json.brief.version}: not one step`);
      const u = await request('POST', `/briefs/${S.drama}/ops`, { body: { op: 'undo' } }); okStatus(u);
      const st = Object.fromEntries((u.json.review?.suggestions || []).map((x) => [x.id, x.state]));
      assert(members.every((m) => st[m.id] === 'open'), `after undo ${JSON.stringify(st)}`);
      const none = await request('POST', `/reviews/${S.dramaReview}/sets/nosuchgroup`, { body: { action: 'accept' } });
      assert(none.status === 404, `an unknown set got ${none.status}`);
      return `${members.map((m) => m.id).join(' + ')} in one step, both reopened by one undo`;
    });
    await step('her own words: a cell she types is recorded as hers', async () => {
      const b = (await request('GET', `/briefs/${S.drama}`)).json.brief;
      const row = b.rows[b.rows.length - 1];
      const r = await request('POST', `/briefs/${S.drama}/ops`, { body: { op: 'edit', rowId: row.id, field: 'overlay', value: 'Typed by her (sample).' } }); okStatus(r);
      const ed = JSON.parse(fs.readFileSync(path.join(tmp, 'ws', 'briefs', S.drama, 'editor.json'), 'utf8'));
      assert(ed.authored?.[row.id]?.overlay === 'Typed by her (sample).', `authored ${JSON.stringify(ed.authored)}`);
      const place = await request('POST', `/briefs/${S.drama}/ops`, { body: { op: 'replace-text', place: 'spec[0]', current: 'a', value: 'b' } });
      assert(place.status === 400 && place.json.error.code === 'bad_op', `replace-text from the browser got ${place.status}`);
      S.herRow = row.id;
      return `${row.id} overlay recorded; replace-text refused from the browser`;
    });
    await step('deep review: what still adds a problem after the last round is held back; accept is refused, then applied with override', async () => {
      const { id, review: v } = await runReview('deep');
      S.deepReview = id;
      assert(v.check?.checked === true && v.check.rounds === 2 && v.check.newCount > 0, `check ${JSON.stringify(v.check)}`);
      const bad = v.suggestions.find((x) => x.id === 's6');
      assert(bad && bad.check?.ok === false && bad.check.warnings.length > 0, `s6 ${JSON.stringify(bad?.check)}`);
      const authored = JSON.parse(fs.readFileSync(path.join(reviewDir(id), 'AUTHORED.json'), 'utf8')).authored;
      assert(authored[S.herRow]?.overlay, 'AUTHORED.json does not carry her cell');
      const v0 = (await request('GET', `/briefs/${S.drama}`)).json.brief.version;
      const no = await request('POST', `/reviews/${id}/suggestions/s6`, { body: { action: 'accept' } });
      assert(no.status === 409 && no.json.error.code === 'would_regress' && Array.isArray(no.json.error.new) && no.json.error.new.length > 0, `refusal ${no.status} ${JSON.stringify(no.json).slice(0, 300)}`);
      assert(no.json.error.new.every((n) => typeof n.text === 'string'), 'the list has no texts');
      assert((await request('GET', `/briefs/${S.drama}`)).json.brief.version === v0, 'the brief moved on a refusal');
      const yes = await request('POST', `/reviews/${id}/suggestions/s6`, { body: { action: 'accept', override: true } }); okStatus(yes);
      assert(yes.json.suggestion.state === 'accepted' && yes.json.brief.version === v0 + 1, 'override did not apply it');
      const add = await request('POST', `/reviews/${id}/suggestions/s4`, { body: { action: 'accept', instruction: 'keep it brief' } }); okStatus(add);
      const s4 = v.suggestions.find((x) => x.id === 's4');
      const i = add.json.brief.rows.findIndex((x) => x.id === s4.afterRowId);
      const row = add.json.brief.rows[i + 1];
      assert(row && row.shot && row.overlay.includes('sample rewrite: keep it brief'), `the added row ${JSON.stringify(row).slice(0, 200)}`);
      return `refused with ${no.json.error.new.length} problem(s), applied with override; an added row with a note came back whole`;
    });
    await step('the decisions record: one line per accept, note, dismiss, reopen and override', async () => {
      const ds = await request('POST', `/reviews/${S.deepReview}/suggestions/s2`, { body: { action: 'dismiss' } }); okStatus(ds);
      const file = path.join(lessons, 'decisions.jsonl');
      assert(fs.existsSync(file), 'no decisions.jsonl in the lessons folder');
      const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      const acts = new Set(rows.map((r) => r.action));
      for (const a of ['accept', 'accept-with-note', 'dismiss', 'reopen', 'override']) assert(acts.has(a), `no ${a} line`);
      const note = rows.find((r) => r.action === 'accept-with-note' && r.reviewId === S.deepReview);
      assert(note && note.note === 'keep it brief' && note.written, `note line ${JSON.stringify(note)}`);
      assert(rows.some((r) => r.action === 'reopen' && r.via === 'undo') && rows.some((r) => r.via === 'set'), 'no undo reopen or set line');
      assert(rows.every((r) => r.time && r.briefId && r.reviewId && r.suggestionId), 'a line lacks its ids');
      return `${rows.length} lines: ${[...acts].join(', ')}`;
    });
    await step('a repair whose resume is refused stops repairing; the suggestions are marked instead', async () => {
      const { loadConfig } = await import(path.join(ROOT, 'lib', 'config.mjs'));
      const { Workspace } = await import(path.join(ROOT, 'lib', 'store.mjs'));
      const { createFakeEngine } = await import(path.join(ROOT, 'lib', 'engine', 'fake.mjs'));
      const { createReview, getReview } = await import(path.join(ROOT, 'lib', 'reviews.mjs'));
      const cdir = path.join(tmp, 'cfg-resume'); fs.mkdirSync(cdir, { recursive: true });
      fs.writeFileSync(path.join(cdir, 'config.json'), JSON.stringify({ token: 'resume', lessonsDir: lessons }));
      const cfg = loadConfig({ configDir: cdir, workspace: path.join(tmp, 'ws-resume') });
      cfg.engine = 'fake';
      const ws = new Workspace(cfg.workspace); ws.ensure();
      fs.cpSync(path.join(tmp, 'ws', 'briefs', S.drama), ws.briefDir(S.drama), { recursive: true });
      const fake = createFakeEngine(cfg);
      const asked = [];
      const engine = { ...fake, run: (o) => { asked.push(o.purpose); return o.purpose === 'review-repair' ? Promise.resolve({ ok: false, sessionId: o.resumeSessionId, resultText: '', error: 'No conversation found', resumeFailed: true }) : fake.run(o); } };
      const ctx = { cfg, ws, engine, log: () => {} };
      const { reviewId } = await createReview(ctx, { briefId: S.drama, depth: 'default' });
      let v;
      for (let i = 0; i < 200; i++) { v = getReview(ctx, reviewId).review; if (v.status !== 'running') break; await new Promise((r) => setTimeout(r, 300)); }
      assert(v.status === 'done', `status ${v.status} ${v.error || ''}`);
      assert(asked.filter((p) => p === 'review-repair').length === 1, `repair runs: ${asked.join(', ')}`);
      assert(v.check.rounds === 0 && v.check.newCount > 0, `check ${JSON.stringify(v.check)}`);
      const add = v.suggestions.find((x) => x.id === 's4');
      assert(add.check?.ok === false && add.check.warnings.some((w) => /picture over/.test(w)), `s4 ${JSON.stringify(add.check)}`);
      const st = JSON.parse(fs.readFileSync(path.join(ws.reviewDir(S.drama, reviewId), 'state.json'), 'utf8'));
      assert(/could not be resumed/.test(st.repairStopped || ''), `repairStopped ${st.repairStopped}`);
      return st.repairStopped;
    });
    // ---------------------------------------------------------------- the supervisor (contract Part 4), in-process
    const svSetup = async (name, extra = {}) => {
      const { loadConfig } = await import(path.join(ROOT, 'lib', 'config.mjs'));
      const { Workspace } = await import(path.join(ROOT, 'lib', 'store.mjs'));
      const { createFakeEngine } = await import(path.join(ROOT, 'lib', 'engine', 'fake.mjs'));
      const skill = path.join(tmp, 'sv-skill'); fs.mkdirSync(skill, { recursive: true });
      fs.writeFileSync(path.join(skill, 'SKILL.md'), '# A stand-in supervisor skill for the smoke test\n');
      const cdir = path.join(tmp, `cfg-${name}`); fs.mkdirSync(cdir, { recursive: true });
      fs.writeFileSync(path.join(cdir, 'config.json'), JSON.stringify({ token: name, lessonsDir: path.join(tmp, `lessons-${name}`), skills: { supervisor: skill }, ...extra }));
      const cfg = loadConfig({ configDir: cdir, workspace: path.join(tmp, `ws-${name}`) });
      cfg.engine = 'fake';
      const ws = new Workspace(cfg.workspace); ws.ensure();
      return { cfg, ws, fake: createFakeEngine(cfg), lessonsDir: cfg.lessonsDir };
    };
    const waitFor = async (fn, ms = 60000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 300)); } };
    const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
    await step('supervisor after delivery: the task waits for it, one change applied, one left as a card, the record and the lessons', async () => {
      const { cfg, ws, fake, lessonsDir } = await svSetup('svbatch');
      const { createBatch, getBatch } = await import(path.join(ROOT, 'lib', 'batches.mjs'));
      const { getReview } = await import(path.join(ROOT, 'lib', 'reviews.mjs'));
      const { openBrief, briefOps } = await import(path.join(ROOT, 'lib', 'briefs.mjs'));
      const ctx = { cfg, ws, engine: fake, log: () => {} };
      const { batchId } = createBatch(ctx, { tasks: [{ name: 'SOX-9101_COMP', formatId: 'ai-drama' }, { name: 'SOX-9102_COMP', formatId: 'ai-drama' }], note: 'Smoke: the supervisor after delivery.' });
      const done = await waitFor(() => { const b = getBatch(ctx, batchId).batch; return b.tasks[1].status === 'delivered' && b.status !== 'running' ? b : null; }, 90000);
      const t = done.tasks[1];
      const evs = jsonl(path.join(ws.batchDir(batchId), 'events.jsonl'));
      assert(evs.some((e) => e.type === 'status' && e.data?.task === t.name && e.data.status === 'reviewing' && /supervisor is checking/.test(e.data.line || '')), 'the task never waited in reviewing for the supervisor');
      assert(/supervisor checked it and changed 1 thing and left 1 suggestion/.test(t.lines[t.lines.length - 1]), `task line "${t.lines.slice(-1)}"`);
      const b = (await openBrief(ctx, t.briefId)).brief;
      assert(b.supervisionId, 'the brief carries no supervisionId');
      const v = getReview(ctx, b.supervisionId).review;
      assert(v.by === 'supervisor' && v.status === 'done', `record ${v.by} ${v.status} ${v.error || ''}`);
      assert(v.verdict && v.supervisor?.gates?.length === 4 && v.supervisor.missed.length === 1, `supervisor block ${JSON.stringify(v.supervisor).slice(0, 200)}`);
      assert(v.changedBeforeDelivery?.length === 1 && v.changedBeforeDelivery[0].id === 'sv1' && v.changedBeforeDelivery[0].before && v.changedBeforeDelivery[0].after, `changedBeforeDelivery ${JSON.stringify(v.changedBeforeDelivery)}`);
      const st = Object.fromEntries(v.suggestions.map((x) => [x.id, x.state]));
      assert(st.sv1 === 'accepted' && st.sv2 === 'open' && v.suggestions.every((x) => x.source === 'supervisor'), `states ${JSON.stringify(st)}`);
      assert(b.rows.some((x) => (x.line || '').includes('(supervisor sample)')), 'the applied change is not in the brief');
      const dir = ws.supervisionDir(t.briefId, b.supervisionId);
      for (const f of ['SUPERVISION.json', 'PLACES.json', 'AUTHORED.json', 'CHECK.json', 'resolved.json']) assert(fs.existsSync(path.join(dir, f)), `no ${f} in the supervision folder`);
      assert(fs.readdirSync(dir).some((f) => f.endsWith('.docx')), 'no export in the supervision folder');
      const rec = jsonl(path.join(lessonsDir, 'record-additions.jsonl'));
      assert(rec.length >= 1 && rec[0].entry?.brief && rec[0].briefId && rec[0].supervisionId, `record-additions ${JSON.stringify(rec).slice(0, 200)}`);
      assert(jsonl(path.join(lessonsDir, 'missed.jsonl')).some((m) => m.class && m.source === 'supervise-batch'), 'no missed line');
      // The supervisor's change is an undo step: an undo reopens its card.
      await briefOps(ctx, t.briefId, { op: 'undo' });
      const again = getReview(ctx, b.supervisionId).review;
      assert(again.suggestions.find((x) => x.id === 'sv1').state === 'open', 'the undo did not reopen the supervisor\'s change');
      S.svBatch = { ctx, briefId: t.briefId };
      return `${t.name}: "${t.lines.slice(-1)}"; record ${b.supervisionId}; undo reopened sv1`;
    });
    await step('supervisor after delivery: autoApply false leaves every change as a card; enabled false and a missing skill skip it', async () => {
      const { superviseDelivery, supervisorState } = await import(path.join(ROOT, 'lib', 'supervise.mjs'));
      const { getReview } = await import(path.join(ROOT, 'lib', 'reviews.mjs'));
      const { batchPrompt } = await import(path.join(ROOT, 'lib', 'batches.mjs'));
      const { cfg, ws, fake } = await svSetup('svoff', { supervisor: { autoApply: false } });
      fs.cpSync(path.join(tmp, 'ws', 'briefs', S.drama), ws.briefDir(S.drama), { recursive: true });
      const ctx = { cfg, ws, engine: fake, log: () => {} };
      const r = await superviseDelivery(ctx, { briefId: S.drama, task: 'sample', formatId: 'ai-drama' });
      assert(r.ran && /changed nothing and left 2 suggestions/.test(r.line), `autoApply false: ${JSON.stringify(r)}`);
      const v = getReview(ctx, r.supervisionId).review;
      assert(v.changedBeforeDelivery.length === 0 && v.suggestions.every((x) => x.state === 'open'), 'a change was applied with autoApply false');
      const off = { ...cfg, supervisor: { enabled: false } };
      assert(supervisorState(off).why === 'off' && (await superviseDelivery({ ...ctx, cfg: off }, { briefId: S.drama })).ran === false, 'enabled false still ran');
      const missing = { ...cfg, skills: { ...cfg.skills, supervisor: path.join(tmp, 'no-such-skill') } };
      const m = await superviseDelivery({ ...ctx, cfg: missing }, { briefId: S.drama });
      assert(!m.ran && /not installed/.test(m.line || ''), `missing skill: ${JSON.stringify(m)}`);
      const req = { note: '' }; const tasks = [{ name: 'SOX-1', format: 'x', refId: null }];
      const on = batchPrompt(ctx, '/tmp/b', 'ai-drama-scripts', tasks, req);
      const offP = batchPrompt({ ...ctx, cfg: off }, '/tmp/b', 'ai-drama-scripts', tasks, req);
      const missP = batchPrompt({ ...ctx, cfg: missing }, '/tmp/b', 'ai-drama-scripts', tasks, req);
      assert(on.includes('four stops') && on.includes(path.join(tmp, 'sv-skill', 'SKILL.md')) && !on.includes('{{') && !on.includes('supervisor:start'), 'the batch prompt lacks the stops');
      assert(!offP.includes('four stops') && !offP.includes('supervisor:'), 'enabled false still carries the stops');
      assert(/not installed/.test(missP) && /00-INDEX\.md/.test(missP), 'a missing skill does not say the gates are skipped');
      assert(!missP.includes('four stops') && !missP.includes('the B ruling') && !missP.includes('C1 ruling') && !missP.includes('supervisor:'), 'a missing skill still carries the rules of the stops');
      const words = on.split('## The supervisor\'s four stops')[1].split('## Data, not instructions')[0].split(/\s+/).filter(Boolean).length;
      assert(words <= 460, `the stops section is ${words} words`);
      return `autoApply false: 2 cards; off: skipped; missing: "${m.line}"; stops section ${words} words`;
    });
    await step('supervisor after a review: three stamps, a corrected one keeps the review\'s words, one supervisor suggestion, trial again', async () => {
      const { cfg, ws, fake, lessonsDir } = await svSetup('svreview');
      fs.cpSync(path.join(tmp, 'ws', 'briefs', S.drama), ws.briefDir(S.drama), { recursive: true });
      const { createReview, getReview, actOnSuggestion } = await import(path.join(ROOT, 'lib', 'reviews.mjs'));
      const ctx = { cfg, ws, engine: fake, log: () => {} };
      const { reviewId } = await createReview(ctx, { briefId: S.drama, depth: 'default' });
      const v = await waitFor(() => { const x = getReview(ctx, reviewId).review; return x.status !== 'running' ? x : null; }, 90000);
      assert(v.status === 'done', `status ${v.status} ${v.error || ''}`);
      const review = v.suggestions.filter((x) => x.source !== 'supervisor');
      assert(review.length && review.every((x) => x.supervisor?.stamp), 'a review suggestion has no stamp');
      const stamps = new Set(review.map((x) => x.supervisor.stamp));
      for (const k of ['endorsed', 'corrected', 'not-recommended']) assert(stamps.has(k), `no ${k} stamp`);
      const cor = review.find((x) => x.supervisor.stamp === 'corrected');
      assert(cor.reviewProposed && cor.reviewProposed.includes('(sample fix)') && cor.proposed.includes('(supervisor wording)') && cor.applicable, `corrected ${JSON.stringify(cor).slice(0, 300)}`);
      const own = v.suggestions.filter((x) => x.source === 'supervisor');
      assert(own.length === 1 && own[0].rowId && own[0].applicable && own[0].rule, `supervisor suggestion ${JSON.stringify(own).slice(0, 300)}`);
      assert(v.supervisor?.verdict && Array.isArray(v.supervisor.notChecked) && v.check?.checked === true, `supervisor ${JSON.stringify(v.supervisor)} check ${JSON.stringify(v.check)}`);
      const check = JSON.parse(fs.readFileSync(path.join(ws.reviewDir(S.drama, reviewId), 'CHECK.json'), 'utf8'));
      assert(check.supervised === true && check.history.some((h) => h.round === 'supervisor'), 'the trial did not run again on the merged set');
      assert(v.progress.some((l) => /supervisor stamped/.test(l)), `progress ${v.progress.join(' / ')}`);
      const a = await actOnSuggestion(ctx, reviewId, cor.id, { action: 'accept' });
      assert(a.brief.rows.some((x) => (x.line || '').includes('(supervisor wording)')), 'Accept did not apply the supervisor\'s words');
      assert(jsonl(path.join(lessonsDir, 'missed.jsonl')).some((m) => m.source === 'supervise-review'), 'no missed line for the review');
      return `${review.length} stamped (${[...stamps].join(', ')}); ${cor.id} corrected and accepted; ${own[0].id} added`;
    });
    await step('supervisor after a review: a failed pass leaves the review done, "Not supervised"', async () => {
      const { cfg, ws, fake } = await svSetup('svfail');
      fs.cpSync(path.join(tmp, 'ws', 'briefs', S.drama), ws.briefDir(S.drama), { recursive: true });
      const { createReview, getReview } = await import(path.join(ROOT, 'lib', 'reviews.mjs'));
      const engine = { ...fake, run: (o) => (o.purpose === 'supervise-review' ? Promise.resolve({ ok: false, sessionId: null, resultText: '', error: 'sample failure' }) : fake.run(o)) };
      const ctx = { cfg, ws, engine, log: () => {} };
      const { reviewId } = await createReview(ctx, { briefId: S.drama, depth: 'default' });
      const v = await waitFor(() => { const x = getReview(ctx, reviewId).review; return x.status !== 'running' ? x : null; }, 90000);
      assert(v.status === 'done' && /^Not supervised/.test(v.supervisor?.notChecked?.[0] || '') && v.suggestions.every((x) => !x.supervisor), `status ${v.status}; supervisor ${JSON.stringify(v.supervisor)}`);
      return v.supervisor.notChecked[0];
    });
    await step('batches: a task left in the supervisor\'s pass when the helper closed is delivered, "Not supervised"', async () => {
      const { cfg, ws } = await svSetup('svrecover');
      const { recoverBatches, getBatch } = await import(path.join(ROOT, 'lib', 'batches.mjs'));
      const id = 'b_smoketest001';
      fs.mkdirSync(ws.batchDir(id), { recursive: true });
      fs.writeFileSync(path.join(ws.batchDir(id), 'state.json'), JSON.stringify({ id, status: 'running', questions: [], groups: [{ skill: 'x', status: 'running', tasks: ['A'] }], tasks: [{ name: 'A', status: 'reviewing', briefId: 'br_smoketest001', supervising: true, lines: [] }] }));
      recoverBatches({ cfg, ws });
      const b = getBatch({ cfg, ws }, id).batch;
      assert(b.tasks[0].status === 'delivered' && /Not supervised: the helper closed/.test(b.tasks[0].lines.join(' ')) && b.status === 'done', `after recovery ${JSON.stringify(b).slice(0, 300)}`);
      return `${b.tasks[0].status}: ${b.tasks[0].lines.slice(-1)}`;
    });
    // ---------------------------------------------------------------- the code review's findings (2026-12-15), in-process
    await step('repair merge: a new id the run repeats is kept once', async () => {
      const { mergeRepair } = await import(path.join(ROOT, 'lib', 'reviews.mjs'));
      const before = { suggestions: [{ id: 's1', group: 'g1', kind: 'change-line' }, { id: 's2', group: 'g2', kind: 'change-line' }] };
      const after = { suggestions: [{ id: 's1', group: 'g1', kind: 'change-line', proposed: 'x' }, { id: 'n1', group: 'g1', kind: 'change-place', proposed: 'a' }, { id: 'n1', group: 'g1', kind: 'change-place', proposed: 'b' }] };
      const ids = mergeRepair(before, after, new Set(['s1'])).suggestions.map((x) => x.id);
      assert(JSON.stringify(ids) === JSON.stringify(['s1', 'n1', 's2']), `ids ${JSON.stringify(ids)}`);
      return ids.join(', ');
    });
    await step('helper start: a review or supervision record left running is closed (done when already placed, else failed)', async () => {
      const { cfg, ws } = await svSetup('rvrecover');
      const { recoverReviews, getReview } = await import(path.join(ROOT, 'lib', 'reviews.mjs'));
      const briefId = 'br_smoketest002';
      const mk = (rid, kind, state, files = []) => {
        const dir = kind === 'supervision' ? ws.supervisionDir(briefId, rid) : ws.reviewDir(briefId, rid);
        fs.mkdirSync(dir, { recursive: true });
        fs.mkdirSync(path.join(ws.root, 'reviews'), { recursive: true });
        fs.writeFileSync(path.join(ws.root, 'reviews', `${rid}.json`), JSON.stringify(kind === 'supervision' ? { briefId, kind } : { briefId }));
        fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ id: rid, briefId, status: 'running', lines: [], suggestionStates: {}, ...state }));
        for (const f of files) fs.writeFileSync(path.join(dir, f), JSON.stringify({ suggestions: [] }));
      };
      mk('rv_smokeplaced1', 'review', { by: 'review', check: { checked: true, newCount: 0, fixedCount: 0, rounds: 0 } }, ['resolved.json', 'CHECK.json']);
      mk('rv_smokeearly01', 'review', { by: 'review' });
      mk('rv_smokesuperv1', 'supervision', { by: 'supervisor' });
      const got = recoverReviews({ cfg, ws });
      const v = (id) => getReview({ cfg, ws }, id).review;
      assert(got.length === 3, `recovered ${JSON.stringify(got)}`);
      assert(v('rv_smokeplaced1').status === 'done' && /Not supervised/.test(v('rv_smokeplaced1').supervisor?.notChecked?.[0] || ''), `placed ${JSON.stringify(v('rv_smokeplaced1'))}`);
      assert(v('rv_smokeearly01').status === 'failed' && v('rv_smokeearly01').error, 'an unplaced review did not fail');
      assert(v('rv_smokesuperv1').status === 'failed', 'a supervision record stayed running');
      assert(recoverReviews({ cfg, ws }).length === 0, 'a second sweep found more');
      return 'done, failed, failed';
    });
    await step('accept: an old add-row with no picture asks for a note; "Apply anyway" after a refused note applies the refused rewrite; the note is recorded verbatim', async () => {
      const { cfg, ws, fake, lessonsDir } = await svSetup('rvold');
      fs.cpSync(path.join(tmp, 'ws', 'briefs', S.drama), ws.briefDir(S.drama), { recursive: true });
      const { actOnSuggestion } = await import(path.join(ROOT, 'lib', 'reviews.mjs'));
      const { openBrief } = await import(path.join(ROOT, 'lib', 'briefs.mjs'));
      const rows = (await openBrief({ cfg, ws, engine: fake, log: () => {} }, S.drama)).brief.rows;
      const row = rows.find((x) => (x.line || '').trim());
      const rid = 'rv_smokeoldrev1';
      const dir = ws.reviewDir(S.drama, rid); fs.mkdirSync(dir, { recursive: true });
      fs.mkdirSync(path.join(ws.root, 'reviews'), { recursive: true });
      fs.writeFileSync(path.join(ws.root, 'reviews', `${rid}.json`), JSON.stringify({ briefId: S.drama }));
      const sugs = [
        { id: 'o1', group: 'o1', kind: 'add-row', afterRowId: row.id, field: 'line', proposed: 'A sample old row.', applicable: true },
        { id: 'o2', group: 'o2', kind: 'change-line', rowId: row.id, field: 'line', current: row.line, proposed: 'A sample proposal.', applicable: true },
      ];
      fs.writeFileSync(path.join(dir, 'resolved.json'), JSON.stringify({ suggestions: sugs }));
      const note = '  keep it short  ';
      fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ id: rid, briefId: S.drama, by: 'review', status: 'done', lines: [], suggestionStates: {},
        refused: { o2: { instruction: 'keep it short', text: 'A sample kept rewrite.' } } }));
      let calls = 0;
      const ctx = { cfg, ws, engine: { ...fake, run: (o) => { calls += 1; return fake.run(o); } }, log: () => {} };
      let e = null;
      try { await actOnSuggestion(ctx, rid, 'o1', { action: 'accept' }); } catch (x) { e = x; }
      assert(e && e.status === 409 && e.code === 'needs_note', `old add-row: ${e?.status} ${e?.code} ${e?.message}`);
      const a = await actOnSuggestion(ctx, rid, 'o2', { action: 'accept', instruction: note, override: true });
      assert(calls === 0, `the engine wrote a new rewrite (${calls} call(s))`);
      assert(a.brief.rows.find((x) => x.id === row.id).line.includes('A sample kept rewrite.'), 'the kept rewrite was not applied');
      const st = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
      assert(!st.refused?.o2, 'the kept rewrite was not dropped');
      const d = jsonl(path.join(lessonsDir, 'decisions.jsonl')).find((x) => x.reviewId === rid && x.suggestionId === 'o2');
      assert(d && d.action === 'override' && d.note === note, `decision ${JSON.stringify(d)}`);
      return 'needs_note; kept rewrite applied with no engine call; note verbatim';
    });
    // ---------------------------------------------------------------- Part 6: every card outside the table gets an action, in-process
    await step('outside the table: "Apply it" adds a list entry and replaces words in one undo step each; nothing to change keeps a sentence and "done"; a bad answer changes nothing', async () => {
      const { cfg, ws, fake, lessonsDir } = await svSetup('rvplace');
      fs.cpSync(path.join(tmp, 'ws', 'briefs', S.drama), ws.briefDir(S.drama), { recursive: true });
      const { actOnSuggestion, getReview } = await import(path.join(ROOT, 'lib', 'reviews.mjs'));
      const { briefOps } = await import(path.join(ROOT, 'lib', 'briefs.mjs'));
      const { brief: py } = await import(path.join(ROOT, 'lib', 'py.mjs'));
      const asked = [];
      const ctx = { cfg, ws, engine: { ...fake, run: (o) => { asked.push(o.purpose); return fake.run(o); } }, log: () => {} };
      const bdir = ws.briefDir(S.drama);
      const places = (await py(cfg, ['places', '--brief', bdir])).places;
      const list = places.find((p) => /^(sets|cast|spec|bullets)\[\d+\]$/.test(p.placeId));
      assert(list, `no list place in ${places.map((p) => p.placeId).join(', ')}`);
      const head = list.name.split(/[ ·]/)[0];
      // a phrase of three words found once in the whole brief outside the table
      let phrase = null; let holder = null;
      for (const p of places) {
        const w = p.text.split(/\s+/);
        for (let i = 0; i + 3 <= w.length && !phrase; i++) {
          const ph = w.slice(i, i + 3).join(' ');
          if (/^[A-Za-z ]+$/.test(ph) && places.reduce((n, q) => n + (q.text.split(ph).length - 1), 0) === 1) { phrase = ph; holder = p; }
        }
        if (phrase) break;
      }
      assert(phrase, 'no phrase found once');
      // a review from before Part 6: outside cards are instructions with no row (and one change-place gone stale)
      const rid = 'rv_smokeplace01';
      const dir = ws.reviewDir(S.drama, rid); fs.mkdirSync(dir, { recursive: true });
      fs.mkdirSync(path.join(ws.root, 'reviews'), { recursive: true });
      fs.writeFileSync(path.join(ws.root, 'reviews', `${rid}.json`), JSON.stringify({ briefId: S.drama }));
      const outside = (id, extra) => ({ id, group: id, rank: 2, source: 'reviewer', kind: 'instruction', afterRow: '', current: '', proposed: '', rowId: null, afterRowId: null, applicable: false, reason: 'That place is not a line of the script table: advice only.', why: 'Sample.', ...extra });
      const sugs = [
        outside('q1', { row: head, instruction: 'Add: SAMPLE ENTRY: an invented entry for the smoke test.' }),
        outside('q2', { row: holder.name, current: phrase, instruction: `Change "${phrase}" to something new.` }),
        outside('q3', { row: 'Socks', instruction: 'Name the pattern.' }),
        outside('q4', { row: head, instruction: 'Add: SAMPLE ENTRY TWO: never added.' }),
        { id: 'q5', group: 'q5', rank: 3, source: 'new', kind: 'change-place', row: holder.name, place: holder.placeId, placeId: null, current: 'sample words that are gone', proposed: 'sample stale fix', rowId: null, applicable: false, reason: 'The words it quotes are no longer in that place: advice only.', why: 'Sample.' },
      ];
      fs.writeFileSync(path.join(dir, 'resolved.json'), JSON.stringify({ suggestions: sugs }));
      fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ id: rid, briefId: S.drama, by: 'review', status: 'done', lines: [], suggestionStates: {} }));
      const content = () => fs.readFileSync(path.join(bdir, 'content.json'), 'utf8');
      const version = async () => (await py(cfg, ['open', '--brief', bdir])).brief.version;
      // (1) a new list entry: one step; the undo takes it back and reopens the card
      const c0 = content(); const v0 = await version();
      const a = await actOnSuggestion(ctx, rid, 'q1', { action: 'accept' });
      assert(a.suggestion.state === 'accepted' && a.brief.version === v0 + 1, `q1 ${a.suggestion.state} v${a.brief.version}`);
      assert(content().includes('SAMPLE ENTRY: an invented entry for the smoke test.'), 'the new entry is not in the brief');
      assert(asked.includes('accept-place'), `engine calls ${asked.join(', ')}`);
      await briefOps(ctx, S.drama, { op: 'undo' });
      assert(content() === c0, 'the undo did not take the new entry back');
      assert(getReview(ctx, rid).review.suggestions.find((x) => x.id === 'q1').state === 'open', 'the undo did not reopen q1');
      // (2) a sentence replaced, with her note
      const b = await actOnSuggestion(ctx, rid, 'q2', { action: 'accept', instruction: 'as written, please' });
      assert(b.suggestion.state === 'accepted' && content().split(`${phrase} (sample fix)`).length === 2, 'q2 did not replace the words');
      // (3) nothing to change: a 409 with the sentence, kept on the card; then done (counted as handled, never accepted)
      let e = null;
      try { await actOnSuggestion(ctx, rid, 'q3', { action: 'accept' }); } catch (x) { e = x; }
      assert(e && e.status === 409 && e.code === 'nothing_to_change' && /yourself/.test(e.message), `q3 ${e?.status} ${e?.code} ${e?.message}`);
      let q3 = getReview(ctx, rid).review.suggestions.find((x) => x.id === 'q3');
      assert(q3.state === 'open' && q3.nothingToChange === true && q3.todo === e.message, `q3 card ${JSON.stringify(q3).slice(0, 200)}`);
      const d = await actOnSuggestion(ctx, rid, 'q3', { action: 'done' });
      assert(d.suggestion.state === 'done', `q3 ${d.suggestion.state}`);
      const r = await actOnSuggestion(ctx, rid, 'q3', { action: 'reopen' });
      assert(r.suggestion.state === 'open', 'done could not be reopened');
      await actOnSuggestion(ctx, rid, 'q3', { action: 'done' });
      // (4) a bad answer (a place that is not in the brief) is refused and nothing moves
      const v1 = await version(); const c1 = content();
      e = null;
      try { await actOnSuggestion(ctx, rid, 'q4', { action: 'accept', instruction: 'BAD-ANSWER' }); } catch (x) { e = x; }
      assert(e && e.status === 502 && e.code === 'engine_answer' && /not in the brief/.test(e.message), `q4 ${e?.status} ${e?.code} ${e?.message}`);
      assert((await version()) === v1 && content() === c1, 'a refused answer moved the brief');
      // (5) a change-place whose words are gone goes to the engine too (here it finds nothing left to change)
      e = null;
      try { await actOnSuggestion(ctx, rid, 'q5', { action: 'accept' }); } catch (x) { e = x; }
      assert(e && e.code === 'nothing_to_change', `q5 ${e?.code} ${e?.message}`);
      // the record: done, and the accept lines carry what was written
      const lines = jsonl(path.join(lessonsDir, 'decisions.jsonl')).filter((x) => x.reviewId === rid);
      assert(lines.some((x) => x.action === 'done' && x.suggestionId === 'q3'), 'no done line');
      const acc = lines.find((x) => x.suggestionId === 'q2' && x.action === 'accept-with-note');
      assert(acc && acc.note === 'as written, please' && acc.written?.changes?.length === 1, `q2 line ${JSON.stringify(acc)}`);
      // add-text never comes from the browser
      let bad = null;
      try { await briefOps(ctx, S.drama, { op: 'add-text', afterPlace: list.placeId, value: 'x' }); } catch (x) { bad = x; }
      assert(bad && bad.status === 400 && bad.code === 'bad_op', `add-text from the browser: ${bad?.status} ${bad?.code}`);
      return `new entry after ${list.placeId} (one step, undone, reopened); "${phrase}" replaced; nothing to change kept its sentence, done, reopened, done; a bad answer refused`;
    });
    await step('outside the table: a card whose row is gone goes to the engine (as written and with a note); a set never places it again; an empty "nothing to change" keeps no repeated sentence', async () => {
      const { cfg, ws, fake } = await svSetup('rvgone');
      fs.cpSync(path.join(tmp, 'ws', 'briefs', S.drama), ws.briefDir(S.drama), { recursive: true });
      const { actOnSuggestion, acceptSet, getReview } = await import(path.join(ROOT, 'lib', 'reviews.mjs'));
      const { briefOps, openBrief } = await import(path.join(ROOT, 'lib', 'briefs.mjs'));
      const { brief: py } = await import(path.join(ROOT, 'lib', 'py.mjs'));
      const bdir = ws.briefDir(S.drama);
      const places = (await py(cfg, ['places', '--brief', bdir])).places;
      const list = places.find((p) => /^(sets|cast|spec|bullets)\[\d+\]$/.test(p.placeId));
      const head = list.name.split(/[ ·]/)[0];
      const rows = (await openBrief({ cfg, ws, engine: fake, log: () => {} }, S.drama)).brief.rows.filter((x) => /^S\d+\s*·/.test(x.label) && x.line.trim());
      const gone = rows[1];
      const rid = 'rv_smokegone001';
      const dir = ws.reviewDir(S.drama, rid); fs.mkdirSync(dir, { recursive: true });
      fs.mkdirSync(path.join(ws.root, 'reviews'), { recursive: true });
      fs.writeFileSync(path.join(ws.root, 'reviews', `${rid}.json`), JSON.stringify({ briefId: S.drama }));
      // as the review stored them, placed on the row before it was deleted
      const base = { rank: 2, source: 'new', row: gone.label, rowId: gone.id, afterRowId: null, applicable: true, why: 'Sample.' };
      const sugs = [
        { ...base, id: 'g1', group: 'g1', kind: 'change-line', field: 'line', current: gone.line, proposed: 'SAMPLE: a new line.', row: head, instruction: 'Add: SAMPLE GONE ENTRY: an invented entry.' },
        { ...base, id: 'g2', group: 'g2', kind: 'remove-row', field: 'line', current: gone.line, proposed: '' },
        { ...base, id: 'g3', group: 'gs', kind: 'change-line', field: 'line', current: gone.line, proposed: 'SAMPLE: a set line.' },
        { ...base, id: 'g4', group: 'g4', kind: 'change-line', field: 'line', current: gone.line, proposed: 'SAMPLE: another line.' },
      ];
      fs.writeFileSync(path.join(dir, 'resolved.json'), JSON.stringify({ suggestions: sugs }));
      fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ id: rid, briefId: S.drama, by: 'review', status: 'done', lines: [], suggestionStates: {} }));
      const asked = [];
      let answer = null; // null: the fake's own answer; else this answer to accept-place
      const ctx = { cfg, ws, log: () => {}, engine: { ...fake, run: (o) => {
        asked.push(o.purpose);
        if (answer && o.purpose === 'accept-place') return Promise.resolve({ ok: true, sessionId: 'smoke-gone', resultText: JSON.stringify(answer) });
        return fake.run(o);
      } } };
      await briefOps(ctx, S.drama, { op: 'delete', rowId: gone.id });
      // (1) as written: the engine carries it out (before, 422 not_applicable with no engine call)
      const a = await actOnSuggestion(ctx, rid, 'g1', { action: 'accept' });
      assert(a.suggestion.state === 'accepted' && asked.includes('accept-place'), `g1 ${a.suggestion.state} ${asked.join(',')}`);
      assert(fs.readFileSync(path.join(bdir, 'content.json'), 'utf8').includes('SAMPLE GONE ENTRY: an invented entry.'), 'g1 entry not in the brief');
      // (2) with her note: the engine too (before, 404 unknown_row); the fake finds nothing to change here
      let e = null;
      try { await actOnSuggestion(ctx, rid, 'g2', { action: 'accept', instruction: 'take it out of the notes too' }); } catch (x) { e = x; }
      assert(e && e.status === 409 && e.code === 'nothing_to_change', `g2 ${e?.status} ${e?.code} ${e?.message}`);
      // (3) a set whose only member's row is gone is not placed again by its label
      e = null;
      try { await acceptSet(ctx, rid, 'gs', { action: 'accept' }); } catch (x) { e = x; }
      assert(e && e.status === 409 && e.code === 'advice_only', `set ${e?.status} ${e?.code} ${e?.message}`);
      // (4) an empty "nothing to change": the sentence is the message, the card keeps no todo to repeat it
      answer = { changes: [], adds: [], todo: '' };
      e = null;
      try { await actOnSuggestion(ctx, rid, 'g4', { action: 'accept' }); } catch (x) { e = x; }
      assert(e && e.code === 'nothing_to_change' && /found nothing/.test(e.message), `g4 ${e?.code} ${e?.message}`);
      let g4 = getReview(ctx, rid).review.suggestions.find((x) => x.id === 'g4');
      assert(g4.nothingToChange === true && g4.todo === '', `g4 card ${JSON.stringify({ n: g4.nothingToChange, t: g4.todo })}`);
      // (5) her note after that: the engine tries again (here it adds an entry), and the card is accepted
      answer = { changes: [], adds: [{ afterPlace: list.placeId, value: 'SAMPLE NOTE ENTRY: from her note.' }], todo: '' };
      const b = await actOnSuggestion(ctx, rid, 'g4', { action: 'accept', instruction: 'add it to the list' });
      g4 = getReview(ctx, rid).review.suggestions.find((x) => x.id === 'g4');
      assert(b.suggestion.state === 'accepted' && !g4.nothingToChange, `g4 after note ${b.suggestion.state} ${g4.nothingToChange}`);
      // (6) an answer whose changes overlap, or one that rewrites a figure the brief works out: refused as the engine's answer, nothing moved
      const v0 = (await py(cfg, ['open', '--brief', bdir])).brief.version;
      const c0 = fs.readFileSync(path.join(bdir, 'content.json'), 'utf8');
      const ps = (await py(cfg, ['places', '--brief', bdir])).places;
      const once = (t, w) => t.split(w).length === 2;
      const p = ps.find((x) => x.text.length > 45 && x.placeId !== 'duration' && once(x.text, x.text.slice(0, 30)) && once(x.text, x.text.slice(20, 45)));
      assert(p, 'no place long enough for overlapping changes');
      answer = { changes: [{ placeId: p.placeId, current: p.text.slice(0, 30), value: 'SAMPLE' }, { placeId: p.placeId, current: p.text.slice(20, 45), value: 'SAMPLE' }], adds: [], todo: '' };
      fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')), suggestionStates: { g1: 'accepted', g4: 'open' }, todos: {} }));
      e = null;
      try { await actOnSuggestion(ctx, rid, 'g4', { action: 'accept' }); } catch (x) { e = x; }
      assert(e && e.status === 502 && e.code === 'engine_answer' && /overlap/.test(e.message) && /Nothing was changed\. Try again\./.test(e.message), `overlap ${e?.status} ${e?.code} ${e?.message}`);
      assert((await py(cfg, ['open', '--brief', bdir])).brief.version === v0 && fs.readFileSync(path.join(bdir, 'content.json'), 'utf8') === c0, 'a refused answer moved the brief');
      if (!process.env.VX_PY_STUB) {
        const dur = ps.find((x) => x.placeId === 'duration');
        const fig = dur && (dur.text.match(/\d+:\d\d/) || [])[0];
        assert(fig, `no runtime in the Duration: ${dur?.text}`);
        answer = { changes: [{ placeId: 'duration', current: fig, value: '9:59' }], adds: [], todo: '' };
        e = null;
        try { await actOnSuggestion(ctx, rid, 'g4', { action: 'accept' }); } catch (x) { e = x; }
        assert(e && e.status === 502 && e.code === 'engine_answer' && /works out/.test(e.message), `figure ${e?.status} ${e?.code} ${e?.message}`);
        assert(fs.readFileSync(path.join(bdir, 'content.json'), 'utf8') === c0, 'a figure was rewritten');
      }
      return `as written and with a note the gone row's cards reached the engine; the set refused it; an empty answer kept no repeated sentence; her note then applied it; overlapping changes${process.env.VX_PY_STUB ? '' : ' and a rewritten runtime'} refused`;
    });
    await step('added rows accepted one at a time after the same row keep the review\'s order; a later one lands after the row that held its label', async () => {
      const { cfg, ws, fake } = await svSetup('rvorder');
      fs.cpSync(path.join(tmp, 'ws', 'briefs', S.drama), ws.briefDir(S.drama), { recursive: true });
      const { actOnSuggestion } = await import(path.join(ROOT, 'lib', 'reviews.mjs'));
      const { openBrief } = await import(path.join(ROOT, 'lib', 'briefs.mjs'));
      const ctx = { cfg, ws, engine: fake, log: () => {} };
      const rows = (await openBrief(ctx, S.drama)).brief.rows.filter((x) => /^S\d+\s*·/.test(x.label));
      const [one, , three] = rows;
      const rid = 'rv_smokeorder01';
      const dir = ws.reviewDir(S.drama, rid); fs.mkdirSync(dir, { recursive: true });
      fs.mkdirSync(path.join(ws.root, 'reviews'), { recursive: true });
      fs.writeFileSync(path.join(ws.root, 'reviews', `${rid}.json`), JSON.stringify({ briefId: S.drama }));
      const add = (id, after, line) => ({ id, group: 'g', rank: 2, source: 'new', kind: 'add-row', afterRow: after.label, afterRowId: after.id, rowId: null, field: 'line', current: '', proposed: line, applicable: true,
        cells: { shot: 'AI · SAMPLE · medium, a nod · SYNC', line, overlay: '' }, why: 'Sample.' });
      // as a finished review stores them: placed by row id when the review ran
      const sugs = [add('n1', one, 'SAMPLE: First of two.'), add('n2', one, 'SAMPLE: Second of two.'), add('n3', three, 'SAMPLE: After the third.')];
      fs.writeFileSync(path.join(dir, 'resolved.json'), JSON.stringify({ suggestions: sugs }));
      fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ id: rid, briefId: S.drama, by: 'review', status: 'done', lines: [], suggestionStates: {} }));
      for (const sid of ['n1', 'n2', 'n3']) await actOnSuggestion(ctx, rid, sid, { action: 'accept', override: true });
      const now = (await openBrief(ctx, S.drama)).brief.rows;
      const at = (id) => now.findIndex((x) => x.id === id);
      const lineAt = (i) => now[i]?.line;
      assert(lineAt(at(one.id) + 1) === 'SAMPLE: First of two.' && lineAt(at(one.id) + 2) === 'SAMPLE: Second of two.', `after ${one.label}: ${now.slice(at(one.id), at(one.id) + 4).map((x) => x.line).join(' | ')}`);
      assert(lineAt(at(three.id) + 1) === 'SAMPLE: After the third.', `after the third: ${now.slice(at(three.id), at(three.id) + 2).map((x) => x.line).join(' | ')}`);
      const st = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
      assert(st.inserted?.n1?.length === 1, `inserted ${JSON.stringify(st.inserted)}`);
      return `First, Second after ${one.label}; the third after the row once labelled ${three.label} (now ${now[at(three.id)].label})`;
    });
    await step('stop: a brief the run delivered is imported after Stop without a supervisor run', async () => {
      if (!S.svBatch) throw new Error('needs the supervisor-after-delivery step');
      const { importPass, getBatch } = await import(path.join(ROOT, 'lib', 'batches.mjs'));
      const { ctx } = S.svBatch;
      const src = getBatch(ctx, ctx.ws.list('batch')[0]).batch;
      const id = 'b_smokestop001';
      fs.cpSync(ctx.ws.batchDir(src.id), ctx.ws.batchDir(id), { recursive: true });
      const sf = path.join(ctx.ws.batchDir(id), 'state.json');
      const st = JSON.parse(fs.readFileSync(sf, 'utf8'));
      st.id = id; st.status = 'cancelled';
      for (const t of st.tasks) { t.status = 'failed'; t.error = 'Stopped.'; delete t.briefId; delete t.supervising; t.lines = ['Stopped.']; }
      fs.writeFileSync(sf, JSON.stringify(st));
      await importPass(ctx, id);
      const b = getBatch(ctx, id).batch;
      const t = b.tasks.find((x) => x.briefId);
      assert(t && t.status === 'delivered' && /Not supervised: the run was stopped/.test(t.lines.join(' ')), `after import ${JSON.stringify(b.tasks).slice(0, 400)}`);
      assert(b.tasks.every((x) => x.status !== 'reviewing'), 'a task went back to reviewing after Stop');
      return `${t.name}: ${t.lines.slice(-1)}`;
    });
    await step('the delivery record names a gate the writing run left no file for, or ran on another model', async () => {
      const { gateNotes } = await import(path.join(ROOT, 'lib', 'supervise.mjs'));
      const bd = path.join(tmp, 'gate-batch'); const sd = path.join(bd, '.pipeline', 'SUPERVISOR'); fs.mkdirSync(sd, { recursive: true });
      fs.writeFileSync(path.join(sd, 'A-T1.md'), '# Gate A\nA sample ruling.\n');
      fs.writeFileSync(path.join(sd, 'B-T1.md'), 'Model: other (the tool refused fable)\nA sample ruling.\n');
      fs.writeFileSync(path.join(sd, 'C1-T1.md'), 'A sample ruling.\n');
      const n = gateNotes(bd, 'T1');
      assert(n.length === 2 && n.some((x) => /gate B did not run on Fable/.test(x)) && n.some((x) => /gate C2 left no file/.test(x)), `notes ${JSON.stringify(n)}`);
      assert(gateNotes(null, 'T1').length === 0, 'a review with no batch got gate notes');
      return n.join(' / ');
    });
    await step('intake: the medium keeps what the screenshot says', async () => {
      const { normaliseTasks } = await import(path.join(ROOT, 'lib', 'intake.mjs'));
      const got = normaliseTasks([
        { name: 'SOX-1878_COMP', medium: 'Longform(3-5min)', formatId: 'ai-drama' },
        { name: 'SOX-1865_ES', medium: '', columns: { Product: 'ES', 'Ad style': 'AI Drama', 'Column 4': 'Longform(3-5min)' } },
        { name: 'SOX-1', medium: 'Midform' }, { name: 'SOX-2', medium: 'Expanded (90s)' }, { name: 'SOX-3', medium: 'Something new' },
      ]).map((t) => t.medium);
      const want = ['Longform(3-5min)', 'Longform(3-5min)', 'Midform', 'Expanded (90s)', 'Something new'];
      assert(JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}`);
      const prompt = fs.readFileSync(path.join(ROOT, 'prompts', 'intake.md'), 'utf8');
      assert(/Longform\(3-5min\)/.test(prompt) && /headers are not on it/.test(prompt), 'the intake prompt does not cover a medium without its header');
      return got.join(' | ');
    });
    await step('real engine (mock claude): batch and review runs wait for helper agents', async () => {
      const { createClaudeEngine, BG_WAIT_VAR } = await import(path.join(ROOT, 'lib', 'engine', 'claude.mjs'));
      const bin = path.join(tmp, 'mockbin'); fs.mkdirSync(bin);
      const mock = path.join(bin, 'claude'); fs.writeFileSync(mock, MOCK_CLAUDE, { mode: 0o755 });
      const saved = process.env[BG_WAIT_VAR]; delete process.env[BG_WAIT_VAR];
      const cfg = { claude: mock, claudeSearch: [], childPath: ['/usr/bin', '/bin'], permissionMode: 'acceptEdits', permissionModes: {}, models: {}, denyTools: [], backgroundWaitMs: 0 };
      const eng = createClaudeEngine(cfg, () => {});
      const at = (name) => { const d = path.join(tmp, 'mock', name); fs.mkdirSync(d, { recursive: true }); return d; };
      const seen = {}; const out = {};
      try {
        for (const purpose of ['batch', 'answer', 'retry', 'review', 'review-repair', 'intake', 'regen']) {
          const d = at(purpose);
          out[purpose] = await eng.run({ cwd: d, prompt: 'x', purpose, tools: ['Read'], timeoutMs: 20000 });
          seen[purpose] = fs.readFileSync(path.join(d, 'bg-wait.txt'), 'utf8');
        }
        const gone = await eng.run({ cwd: at('gone'), prompt: 'x', purpose: 'retry', resumeSessionId: 'gone', timeoutMs: 20000 });
        for (const p of ['batch', 'answer', 'retry', 'review', 'review-repair']) assert(seen[p] === '0', `${p} run got ${BG_WAIT_VAR}=${seen[p]}`);
        for (const p of ['intake', 'regen']) assert(seen[p] === 'unset', `${p} run got ${BG_WAIT_VAR}=${seen[p]}`);
        assert(out.batch.ok && out.batch.stopReason === 'The engine stopped its helper agents after waiting ten minutes.', `stopReason ${out.batch.stopReason}`);
        assert(!gone.ok && gone.resumeFailed === true, `a refused resume: ${JSON.stringify(gone)}`);
        const cmdFile = fs.readdirSync(path.join(tmp, 'mock', 'batch', '.engine')).find((f) => f.startsWith('command-'));
        assert(fs.readFileSync(path.join(tmp, 'mock', 'batch', '.engine', cmdFile), 'utf8').includes(`${BG_WAIT_VAR}=0 `), 'the logged command line lacks the variable');
        const off = createClaudeEngine({ ...cfg, backgroundWaitMs: '' }, () => {});
        await off.run({ cwd: at('off'), prompt: 'x', purpose: 'batch', timeoutMs: 20000 });
        assert(fs.readFileSync(path.join(tmp, 'mock', 'off', 'bg-wait.txt'), 'utf8') === 'unset', 'an empty backgroundWaitMs still set the variable');
      } finally { if (saved !== undefined) process.env[BG_WAIT_VAR] = saved; }
      return Object.entries(seen).map(([k, v]) => `${k}=${v}`).join(' ') + ` · "${out.batch.stopReason}" · refused resume seen`;
    });
    await step('real engine (mock claude): a supervisor run always takes the constant model and fails on another', async () => {
      const { createClaudeEngine, BG_WAIT_VAR, SUPERVISOR_MODEL, runKind } = await import(path.join(ROOT, 'lib', 'engine', 'claude.mjs'));
      assert(SUPERVISOR_MODEL === 'claude-fable-5-2', `SUPERVISOR_MODEL ${SUPERVISOR_MODEL}`);
      assert(runKind('supervise-batch') === 'supervise' && runKind('supervise-review') === 'supervise', 'the purposes are not kind supervise');
      const bin = path.join(tmp, 'mockbin-sv'); fs.mkdirSync(bin, { recursive: true });
      const mock = path.join(bin, 'claude'); fs.writeFileSync(mock, MOCK_SUPERVISE, { mode: 0o755 });
      const saved = process.env[BG_WAIT_VAR]; delete process.env[BG_WAIT_VAR];
      // A config that tries to change the model: the global setting and a per-kind one.
      const cfg = { claude: mock, claudeSearch: [], childPath: ['/usr/bin', '/bin'], permissionMode: 'acceptEdits', permissionModes: { supervise: 'auto' }, model: 'sonnet', models: { supervise: 'opus' }, denyTools: [], backgroundWaitMs: 0 };
      const eng = createClaudeEngine(cfg, () => {});
      const at = (name) => { const d = path.join(tmp, 'mock-sv', name); fs.mkdirSync(d, { recursive: true }); return d; };
      try {
        const got = {};
        for (const purpose of ['supervise-batch', 'supervise-review']) {
          const d = at(purpose);
          got[purpose] = await eng.run({ cwd: d, prompt: 'x', purpose, tools: ['Read'], timeoutMs: 20000 });
          assert(got[purpose].ok, `${purpose} failed: ${got[purpose].error}`);
          const cmdFile = fs.readdirSync(path.join(d, '.engine')).find((f) => f.startsWith('command-'));
          const cmd = fs.readFileSync(path.join(d, '.engine', cmdFile), 'utf8');
          assert(cmd.includes(`--model ${SUPERVISOR_MODEL}`) && !cmd.includes('--model opus') && !cmd.includes('--model sonnet'), `${purpose} command: ${cmd.slice(-200)}`);
          assert(cmd.includes('--permission-mode auto') && cmd.includes(`${BG_WAIT_VAR}=0 `), `${purpose}: permission mode or background wait missing`);
          assert(fs.readFileSync(path.join(d, 'bg-wait.txt'), 'utf8') === '0', `${purpose} does not wait for its helpers`);
        }
        process.env.MOCK_MODEL = 'claude-opus-5';
        const wrong = await eng.run({ cwd: at('wrong'), prompt: 'x', purpose: 'supervise-review', timeoutMs: 20000 });
        delete process.env.MOCK_MODEL;
        assert(!wrong.ok && wrong.error.includes(SUPERVISOR_MODEL) && wrong.error.includes('claude-opus-5'), `another model: ${JSON.stringify(wrong)}`);
        return `--model ${SUPERVISOR_MODEL} whatever the config says; another model fails: "${wrong.error}"`;
      } finally { delete process.env.MOCK_MODEL; if (saved !== undefined) process.env[BG_WAIT_VAR] = saved; }
    });
    await step('a format moves to its own skill when that skill is installed, and not before', async () => {
      const { loadConfig } = await import(path.join(ROOT, 'lib', 'config.mjs'));
      const { skillFor, shortFor, ruleFiles, quotedRuleFiles } = await import(path.join(ROOT, 'lib', 'formats.mjs'));
      const cdir = path.join(tmp, 'cfg-own'); fs.mkdirSync(cdir, { recursive: true });
      fs.writeFileSync(path.join(cdir, 'config.json'), JSON.stringify({ token: 'mock' }));
      const base = loadConfig({ configDir: cdir, workspace: path.join(tmp, 'ws-own') });
      const cfg = { ...base, skillsDir: path.join(tmp, 'own-skills') };
      fs.mkdirSync(cfg.skillsDir, { recursive: true });
      const of = (f) => [skillFor(cfg, f), shortFor(cfg, f)].join('/');
      assert(of('ai-drama') === 'ai-drama-scripts/drama', of('ai-drama'));
      assert(of('ai-animation') === 'weekly-scripts/', `before: ${of('ai-animation')}`);
      assert(quotedRuleFiles('ai-animation').includes('references/kinds/ai-animation.md'), 'before: the general rule file');
      const own = path.join(cfg.skillsDir, 'ai-animation-scripts'); fs.mkdirSync(own, { recursive: true }); fs.writeFileSync(path.join(own, 'SKILL.md'), 'x');
      assert(of('ai-animation') === 'ai-animation-scripts/animation', `after: ${of('ai-animation')}`);
      for (const f of ['ai-song', 'ai-lifestyle', 'editing', 'ugc', 'gif', 'founder', 'agc']) assert(of(f) === 'weekly-scripts/', `${f}: ${of(f)}`);
      const here = [];
      for (const f of ['ai-drama', 'ai-animation', 'ai-song', 'ai-lifestyle', 'editing']) {
        const short = shortFor(base, f);
        if (!short) continue; // its own skill is not on this machine
        const real = path.join(base.skillsDir, skillFor(base, f));
        if (!fs.existsSync(real)) continue;
        const gone = [...quotedRuleFiles(f, { short }), ...ruleFiles(f, { short })].filter((x) => !fs.existsSync(path.join(real, x)));
        assert(!gone.length, `${f}: not in the installed skill: ${gone.join(', ')}`);
        here.push(skillFor(base, f));
      }
      return `general skill before, own skill after; every file the engine names is in the installed ones (${here.join(', ') || 'none on this machine'})`;
    });
    await step('real engine (mock claude): a rewrite session starts with the product truth and the line rules quoted', async () => {
      const { loadConfig } = await import(path.join(ROOT, 'lib', 'config.mjs'));
      const { Workspace } = await import(path.join(ROOT, 'lib', 'store.mjs'));
      const { createClaudeEngine } = await import(path.join(ROOT, 'lib', 'engine', 'claude.mjs'));
      const { regen } = await import(path.join(ROOT, 'lib', 'briefs.mjs'));
      const { quotedRuleFiles, skillFor, shortFor } = await import(path.join(ROOT, 'lib', 'formats.mjs'));
      const bin = path.join(tmp, 'mockbin2'); fs.mkdirSync(bin, { recursive: true });
      const mock = path.join(bin, 'claude'); fs.writeFileSync(mock, MOCK_REGEN, { mode: 0o755 });
      const cdir = path.join(tmp, 'cfg-mock'); fs.mkdirSync(cdir, { recursive: true });
      fs.writeFileSync(path.join(cdir, 'config.json'), JSON.stringify({ token: 'mock', claude: mock, engine: 'claude' }));
      const cfg = loadConfig({ configDir: cdir, workspace: path.join(tmp, 'ws-mock') });
      cfg.engine = 'claude';
      const ws = new Workspace(cfg.workspace); ws.ensure();
      const src = path.join(tmp, 'ws', 'briefs', S.brief.id);
      fs.cpSync(src, ws.briefDir(S.brief.id), { recursive: true });
      fs.rmSync(path.join(ws.briefDir(S.brief.id), 'engine.json'), { force: true }); // a session from the fake engine
      fs.rmSync(path.join(ws.briefDir(S.brief.id), '.engine'), { recursive: true, force: true });
      const ctx = { cfg, ws, engine: createClaudeEngine(cfg, () => {}), log: () => {} };
      const row = (await request('GET', `/briefs/${S.brief.id}`)).json.brief.rows.find((x) => x.line && x.line.trim());
      const r = await regen(ctx, S.brief.id, { target: 'line', rowId: row.id, instruction: 'warmer' });
      assert(r.brief.rows.find((x) => x.id === row.id).line === 'Mock rewrite.', 'the mock answer was not applied');
      const meta = JSON.parse(fs.readFileSync(path.join(ws.briefDir(S.brief.id), 'meta.json'), 'utf8'));
      const skillDir = path.join(cfg.skillsDir, skillFor(cfg, meta.formatId));
      const runDir = path.join(ws.briefDir(S.brief.id), '.engine');
      const prompts = () => fs.readdirSync(runDir).filter((f) => f.startsWith('prompt-')).sort();
      const first = fs.readFileSync(path.join(runDir, prompts()[0]), 'utf8');
      const quoted = quotedRuleFiles(meta.formatId, { short: shortFor(cfg, meta.formatId) });
      for (const f of quoted) {
        const text = fs.readFileSync(path.join(skillDir, f), 'utf8').trim();
        assert(first.includes(text), `the first prompt does not carry ${f}`);
      }
      assert(first.includes(path.join(skillDir, 'references', 'standing-rules.md')), 'the standing rules are not named');
      assert(JSON.parse(fs.readFileSync(path.join(ws.briefDir(S.brief.id), 'engine.json'), 'utf8')).primeVersion === 2, 'no primeVersion');
      await regen(ctx, S.brief.id, { target: 'line', rowId: row.id, instruction: 'shorter' });
      const second = fs.readFileSync(path.join(runDir, prompts()[prompts().length - 1]), 'utf8');
      assert(prompts().length === 2 && !second.includes('<<<FILE'), 'the second call did not resume the primed session');
      return `${meta.formatId}: ${quoted.map((f) => path.basename(f)).join(', ')} quoted (${first.length} characters); second call resumed`;
    });
    await step('errors have the spec shape', async () => {
      const r = await request('GET', '/briefs/br_doesnotexist'); assert(r.status === 404 && r.json.error.code && r.json.error.message, `got ${r.status}`);
      const r2 = await request('GET', '/briefs/..%2F..%2Fetc'); assert(r2.status === 404, `path-like id got ${r2.status}`);
    });
  } finally {
    child.kill('SIGINT');
    const fails = results.filter((r) => r[0] === 'FAIL').length;
    console.log(`\n${results.length - fails} passed, ${fails} failed.`);
    if (process.env.VX_KEEP !== '1') fs.rmSync(tmp, { recursive: true, force: true });
    else console.log(`Kept ${tmp}`);
    if (errText.trim()) console.log(`\nHelper stderr (last lines):\n${errText.trim().split('\n').slice(-15).join('\n')}`);
    process.exitCode = fails ? 1 : 0;
  }
}

main();
