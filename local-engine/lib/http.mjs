// Small HTTP helpers on node:http: JSON answers, errors in the spec's shape, size-limited bodies.
import fs from 'node:fs';
import crypto from 'node:crypto';

export class HttpError extends Error {
  constructor(status, code, message, extra) { super(message); this.status = status; this.code = code; if (extra) this.extra = extra; }
}

// extra: more fields for the error object (e.g. would_regress carries `new`, the problems it would add).
export const err = (status, code, message, extra) => new HttpError(status, code, message, extra);

export function sendJson(res, status, body) {
  if (res.headersSent) { try { res.end(); } catch { /* closed */ } return; }
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

export function sendError(res, e) {
  if (e instanceof HttpError) return sendJson(res, e.status, { error: { ...(e.extra || {}), code: e.code, message: e.message } });
  console.error('[error]', e && e.stack || e);
  return sendJson(res, 500, { error: { code: 'internal', message: 'Something went wrong in the helper. Details are in its terminal window.' } });
}

// Reads the whole body into a Buffer, refusing anything over maxBytes.
export function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > maxBytes) { req.resume(); return reject(tooBig(maxBytes)); }
    const chunks = []; let size = 0; let done = false;
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > maxBytes) { done = true; req.resume(); return reject(tooBig(maxBytes)); }
      chunks.push(c);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}

export async function readJson(req, maxBytes) {
  const buf = await readBody(req, maxBytes);
  if (!buf.length) return {};
  try {
    const v = JSON.parse(buf.toString('utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v;
  } catch { throw err(400, 'bad_json', 'The request was not valid JSON.'); }
}

// Streams the body to a file, refusing anything over maxBytes (the partial file is removed).
export function streamBodyToFile(req, file, maxBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > maxBytes) { req.resume(); return reject(tooBig(maxBytes)); }
    const out = fs.createWriteStream(file, { mode: 0o600 });
    let size = 0; let failed = false;
    const fail = (e) => {
      if (failed) return; failed = true;
      req.unpipe(out); out.destroy(); req.resume();
      fs.rm(file, { force: true }, () => reject(e));
    };
    req.on('data', (c) => { size += c.length; if (size > maxBytes) fail(tooBig(maxBytes)); });
    req.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => { if (!failed) resolve(size); });
    req.pipe(out);
  });
}

function tooBig(maxBytes) {
  return err(413, 'too_large', `That file is too big. The limit is ${Math.round(maxBytes / 1048576)} MB.`);
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// A file name safe for Content-Disposition: plain ASCII fallback plus the UTF-8 form.
export function contentDisposition(name) {
  const clean = String(name).replace(/[\u0000-\u001f\u007f"\\/:*?<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'brief';
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}
