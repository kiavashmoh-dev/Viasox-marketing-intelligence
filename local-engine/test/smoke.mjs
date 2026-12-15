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
      const s = S.sugs.find((x) => x.applicable && x.kind === 'change-line') || S.sugs.find((x) => x.applicable);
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
      const prompts = fs.readdirSync(path.join(tmp, 'ws', 'batches', S.early)).filter((f) => f === 'DONE.json');
      assert(prompts.length === 1, 'no DONE.json after the retry');
      const none = await request('POST', `/batches/${S.early}/retry`, { body: {} });
      assert(none.status === 409 && none.json.error.code === 'nothing_to_retry', `retry of a delivered batch got ${none.status}`);
      return `delivered ${b.tasks[0].briefId}`;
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
        for (const purpose of ['batch', 'answer', 'retry', 'review', 'intake', 'regen']) {
          const d = at(purpose);
          out[purpose] = await eng.run({ cwd: d, prompt: 'x', purpose, tools: ['Read'], timeoutMs: 20000 });
          seen[purpose] = fs.readFileSync(path.join(d, 'bg-wait.txt'), 'utf8');
        }
        const gone = await eng.run({ cwd: at('gone'), prompt: 'x', purpose: 'retry', resumeSessionId: 'gone', timeoutMs: 20000 });
        for (const p of ['batch', 'answer', 'retry', 'review']) assert(seen[p] === '0', `${p} run got ${BG_WAIT_VAR}=${seen[p]}`);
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
    await step('real engine (mock claude): a rewrite session starts with the product truth and the line rules quoted', async () => {
      const { loadConfig } = await import(path.join(ROOT, 'lib', 'config.mjs'));
      const { Workspace } = await import(path.join(ROOT, 'lib', 'store.mjs'));
      const { createClaudeEngine } = await import(path.join(ROOT, 'lib', 'engine', 'claude.mjs'));
      const { regen } = await import(path.join(ROOT, 'lib', 'briefs.mjs'));
      const { quotedRuleFiles, skillFor } = await import(path.join(ROOT, 'lib', 'formats.mjs'));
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
      const quoted = quotedRuleFiles(meta.formatId);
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
