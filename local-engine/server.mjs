#!/usr/bin/env node
// The engine helper: a small HTTP server on 127.0.0.1 that the app's Script Writing and Review modules
// talk to. It drives Claude Code headless so the installed skills do the writing and the reviewing.
// Node 18+, standard library only.
//   node server.mjs [--fake] [--port N] [--workspace DIR] [--show-token] [--config-dir DIR]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './lib/config.mjs';
import { sendJson, sendError, err, readJson, readBody, safeEqual, contentDisposition } from './lib/http.mjs';
import { Workspace, checkId, newId } from './lib/store.mjs';
import { makeEngine } from './lib/engine/index.mjs';
import { pyMode } from './lib/py.mjs';
import { intakeScreenshot } from './lib/intake.mjs';
import { getReference, listReferences, registerReference } from './lib/references.mjs';
import { createBatch, listBatches, getBatch, answerQuestion, cancelBatch, retryBatch, batchEvents, recoverBatches } from './lib/batches.mjs';
import { listBriefs, openBrief, briefOps, regen, importDocx, exportDocx, briefEvents } from './lib/briefs.mjs';
import { createReview, getReview, actOnSuggestion, acceptSet, reviewEvents, cancelReview, recoverReviews } from './lib/reviews.mjs';

const VERSION = '0.1.0';

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--fake') o.fake = true;
    else if (a === '--show-token') o.showToken = true;
    else if (a === '--port') o.port = argv[++i];
    else if (a === '--workspace') o.workspace = argv[++i];
    else if (a === '--config-dir') o.configDir = argv[++i];
    else if (a === '--quiet') o.quiet = true;
  }
  return o;
}

export async function startServer(opts = {}) {
  const cfg = loadConfig(opts);
  const ws = new Workspace(cfg.workspace);
  ws.ensure();
  const log = opts.quiet ? () => {} : (...a) => console.log(...a);
  const engine = makeEngine(cfg, log);
  const ctx = { cfg, ws, engine, log };
  recoverBatches(ctx);
  recoverReviews(ctx);

  const routes = buildRoutes(ctx);
  const server = http.createServer((req, res) => handle(ctx, routes, req, res));
  server.requestTimeout = 0; // long uploads and event streams
  server.headersTimeout = 60000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, cfg.host, resolve);
  });
  const address = `http://${cfg.host}:${server.address().port}`;
  ctx.address = address;
  return { server, ctx, address, close: () => new Promise((r) => { engine.killAll?.(); server.closeAllConnections?.(); server.close(() => r()); }) };
}

// ---------------------------------------------------------------- request handling
function cors(ctx, req, res) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (!ctx.cfg.allowedOrigins.includes(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  return true;
}

function hostOk(ctx, req) {
  const h = String(req.headers.host || '').toLowerCase();
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(h);
}

async function handle(ctx, routes, req, res) {
  try {
    if (!hostOk(ctx, req)) throw err(403, 'bad_host', 'This helper only answers on 127.0.0.1.');
    if (!cors(ctx, req, res)) throw err(403, 'bad_origin', 'This page is not allowed to use the engine helper.');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, Last-Event-ID',
        'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Max-Age': '600',
      });
      return res.end();
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    const route = routes.find((r) => r.method === req.method && r.rx.test(url.pathname));
    if (!route) {
      const any = routes.some((r) => r.rx.test(url.pathname));
      throw any ? err(405, 'bad_method', 'That call does not take this method.') : err(404, 'not_found', 'No such call.');
    }
    const header = String(req.headers.authorization || '');
    const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const token = bearer || (route.sse ? url.searchParams.get('token') || '' : '');
    if (!token || !safeEqual(token, ctx.cfg.token)) throw err(401, 'unauthorized', 'The engine token is missing or wrong. Paste the token the helper printed when it started.');
    const m = url.pathname.match(route.rx);
    let params;
    try { params = m.slice(1).map(decodeURIComponent); } catch { throw err(400, 'bad_path', 'That address is not valid.'); }
    await route.fn(req, res, params, url);
  } catch (e) {
    sendError(res, e);
  }
}

const sseAfter = (req, url) => Number(req.headers['last-event-id'] || url.searchParams.get('after') || 0) || 0;
const jsonMax = (ctx) => ctx.cfg.limits.jsonMB * 1048576;

function buildRoutes(ctx) {
  const R = []; const add = (method, pattern, fn, sse = false) => R.push({ method, rx: new RegExp(`^${pattern}$`), fn, sse });
  const ok = (res, body, status = 200) => sendJson(res, status, body);

  add('GET', '/health', (req, res) => ok(res, health(ctx)));

  add('POST', '/intake/screenshot', async (req, res) => ok(res, await intakeScreenshot(ctx, req)));

  add('GET', '/references', (req, res, p, url) => ok(res, listReferences(ctx, url.searchParams.get('format'))));
  add('POST', '/references', async (req, res, p, url) => ok(res, await registerReference(ctx, req, url), 201));
  add('GET', '/references/([^/]+)', (req, res, [id]) => ok(res, getReference(ctx, id)));

  add('POST', '/batches', async (req, res) => ok(res, createBatch(ctx, await readJson(req, jsonMax(ctx))), 201));
  add('GET', '/batches', (req, res) => ok(res, listBatches(ctx)));
  add('GET', '/batches/([^/]+)', (req, res, [id]) => ok(res, getBatch(ctx, id)));
  add('GET', '/batches/([^/]+)/events', (req, res, [id], url) => {
    getBatch(ctx, id);
    batchEvents(ctx, id).serve(req, res, sseAfter(req, url));
  }, true);
  add('POST', '/batches/([^/]+)/answer', async (req, res, [id]) => ok(res, answerQuestion(ctx, id, await readJson(req, jsonMax(ctx)))));
  add('POST', '/batches/([^/]+)/cancel', (req, res, [id]) => ok(res, cancelBatch(ctx, id)));
  add('POST', '/batches/([^/]+)/retry', (req, res, [id]) => ok(res, retryBatch(ctx, id)));

  add('GET', '/briefs', async (req, res) => ok(res, await listBriefs(ctx)));
  add('POST', '/briefs/import', async (req, res, p, url) => {
    const buf = await readBody(req, ctx.cfg.limits.uploadMB * 1048576);
    if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw err(415, 'bad_docx', 'That is not a Word document (.docx).');
    const dir = ctx.ws.dir('uploads');
    const file = path.join(dir, `${newId('brief')}.docx`);
    fs.writeFileSync(file, buf);
    const name = (url.searchParams.get('name') || '').replace(/\.docx$/i, '').slice(0, 120).trim() || 'Uploaded brief';
    ok(res, await importDocx(ctx, file, name, url.searchParams.get('format')), 201);
  });
  add('GET', '/briefs/([^/]+)', async (req, res, [id]) => ok(res, await openBrief(ctx, checkId('brief', id))));
  add('GET', '/briefs/([^/]+)/events', (req, res, [id], url) => {
    checkId('brief', id);
    if (!fs.existsSync(ctx.ws.briefDir(id))) throw err(404, 'not_found', 'That brief is not in the workspace.');
    briefEvents(ctx, id).serve(req, res, sseAfter(req, url));
  }, true);
  add('POST', '/briefs/([^/]+)/ops', async (req, res, [id]) => ok(res, await briefOps(ctx, checkId('brief', id), await readJson(req, jsonMax(ctx)))));
  add('POST', '/briefs/([^/]+)/regen', async (req, res, [id]) => ok(res, await regen(ctx, checkId('brief', id), await readJson(req, jsonMax(ctx)))));
  add('GET', '/briefs/([^/]+)/export\\.docx', async (req, res, [id]) => {
    const { file, name } = await exportDocx(ctx, checkId('brief', id));
    const size = fs.statSync(file).size;
    res.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'Content-Length': size, 'Content-Disposition': contentDisposition(name), 'Cache-Control': 'no-store',
    });
    fs.createReadStream(file).pipe(res);
  });

  add('POST', '/reviews', async (req, res) => ok(res, await createReview(ctx, await readJson(req, jsonMax(ctx))), 201));
  add('GET', '/reviews/([^/]+)', (req, res, [id]) => ok(res, getReview(ctx, id)));
  add('GET', '/reviews/([^/]+)/events', (req, res, [id], url) => reviewEvents(ctx, id).serve(req, res, sseAfter(req, url)), true);
  add('POST', '/reviews/([^/]+)/cancel', (req, res, [id]) => ok(res, cancelReview(ctx, id)));
  add('POST', '/reviews/([^/]+)/suggestions/([^/]+)', async (req, res, [id, sid]) => ok(res, await actOnSuggestion(ctx, id, sid, await readJson(req, jsonMax(ctx)))));
  // A set: every acceptable member of one group, one guard, one undo step (the group is one path segment, URL-encoded).
  add('POST', '/reviews/([^/]+)/sets/([^/]+)', async (req, res, [id, group]) => ok(res, await acceptSet(ctx, id, group, await readJson(req, jsonMax(ctx)))));
  return R;
}

function health(ctx) {
  const st = ctx.engine.probe();
  const skills = {};
  for (const name of Object.values(ctx.cfg.skills)) {
    const dir = path.resolve(ctx.cfg.skillsDir, name); // an absolute name (a test's stand-in) is used as is
    const present = fs.existsSync(path.join(dir, 'SKILL.md'));
    skills[name] = { present, files: present ? countFiles(dir) : 0 };
  }
  return {
    ok: true, version: VERSION,
    engine: { kind: st.kind, installed: !!st.installed, signedIn: st.signedIn, version: st.version || null },
    skills, workspace: ctx.cfg.workspace, briefTool: pyMode(ctx.cfg),
  };
}

function countFiles(dir) {
  let n = 0;
  const walk = (d, depth) => { if (depth > 4) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name.startsWith('.')) continue; if (e.isDirectory()) walk(path.join(d, e.name), depth + 1); else n++; } };
  try { walk(dir, 0); } catch { /* unreadable */ }
  return n;
}

// ---------------------------------------------------------------- started from the command line
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  startServer(opts).then(({ ctx, address, close }) => {
    const { cfg, engine } = ctx;
    const st = engine.probe(true);
    const out = [];
    out.push('', 'Viasox engine helper is running.', '');
    out.push(`  Address:    ${address}`);
    if (cfg.engine === 'fake') out.push('  Engine:     the fake engine (sample runs for testing; no real writing).');
    else if (st.installed) out.push(`  Engine:     Claude Code found (${st.version}). ${st.signedIn === false ? 'NOT signed in: open Terminal, run claude, and sign in.' : st.signedIn ? 'Signed in.' : 'Sign-in is checked on the first run.'}`);
    else out.push('  Engine:     Claude Code was NOT found on this Mac. Install it and sign in, then start this helper again.');
    const pm = pyMode(cfg);
    out.push(`  Briefs:     ${pm === 'real' ? 'ready' : pm === 'stub' ? 'development stand-in (VX_PY_STUB=1)' : 'the brief program is missing (py/brief_ops.py)'}`);
    out.push(`  Workspace:  ${cfg.workspace}`);
    out.push('');
    if (cfg.firstStart || opts.showToken) {
      out.push('  To connect the app: open Script Writing or Review, and paste this address and token when it asks.');
      out.push(`  Token:      ${cfg.token}`);
      if (cfg.firstStart) out.push('  (The token is shown this once. To see it again, start the helper with --show-token.)');
    } else {
      out.push('  The app is connected with the token from the first start. To see it again: start with --show-token.');
    }
    out.push('', '  Leave this window open while you work. Press Control-C to stop the helper.', '');
    console.log(out.join('\n'));
    const stop = () => { console.log('\nStopping the helper…'); close().then(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  }).catch((e) => {
    if (e.code === 'EADDRINUSE') console.error(`\nThe helper could not start: port ${e.port || ''} is already in use. Is the helper already running in another window?\n`);
    else console.error(`\nThe helper could not start: ${e.message}\n`);
    process.exit(1);
  });
}
