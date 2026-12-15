// References: what is on disk per format (the format packs and the Reference Library), and the ones
// registered for a batch (from the app's library, an upload, or a disk id). A registered reference is
// a folder references/<refId>/ with video.*, transcript.*, breakdown.json and ref.json.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { err, streamBodyToFile, readJson } from './http.mjs';
import { newId, readJsonFile, writeJsonFile, checkId, nowIso } from './store.mjs';
import { isFormat } from './formats.mjs';

// Format pack folder → format id, and the folder its videos sit in under "References by format".
const PACKS = {
  'ai-animation': ['ai-animation', 'AI animation references'],
  'ai-drama': ['ai-drama', 'AI drama references'],
  'ai-lifestyle': ['ai-lifestyle', 'AI lifestyle references'],
  song: ['ai-song', 'AI song references'],
  editing: ['editing', 'Editing references'],
  creator: ['ugc', 'UGC references'],
  founder: ['founder', 'Founder references'],
  gif: ['gif', 'GIF references'],
};

// A library card's style_family → format id (first match wins).
const LIB_RULES = [
  [/^ai-?founder/i, 'ai-lifestyle'],
  [/^ai-?lifestyle/i, 'ai-lifestyle'],
  [/^ai-?drama|short film/i, 'ai-drama'],
  [/^ai-?animation.*song|^ai-?song/i, 'ai-song'],
  [/^ai-?animation/i, 'ai-animation'],
  [/^founder|presenter on camera/i, 'founder'],
  [/^ugc/i, 'ugc'],
  [/^agc/i, 'agc'],
  [/^gif/i, 'gif'],
  [/editing/i, 'editing'],
];
export const libraryFormat = (family) => (LIB_RULES.find(([rx]) => rx.test(String(family || '').trim())) || [null, null])[1];

let diskCache = { at: 0, items: [] };

function isFile(p) { try { return fs.statSync(p).isFile(); } catch { return false; } }

const prettyTitle = (file) => path.basename(file, path.extname(file)).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();

// Every reference on disk, with the server-side paths kept out of the answers.
export function diskReferences(cfg, force = false) {
  if (!force && Date.now() - diskCache.at < 60000) return diskCache.items;
  const items = [];
  const packs = cfg.references.formatPacks; const vids = cfg.references.formatPackVideos;
  const lib = cfg.references.referenceLibrary;
  const cards = readJsonFile(path.join(lib, 'library.json'), {})?.cards || [];
  const cardByFile = new Map(cards.filter((c) => c && c.file).map((c) => [c.file, c.id]));
  for (const [pack, [format, vdir]] of Object.entries(PACKS)) {
    const refs = readJsonFile(path.join(packs, pack, 'refs.json'), []);
    const facts = readJsonFile(path.join(packs, pack, 'prep', 'facts.json'), []);
    const factById = new Map((Array.isArray(facts) ? facts : []).map((f) => [f.id, f]));
    for (const r of Array.isArray(refs) ? refs : []) {
      if (!r || typeof r.id !== 'string' || typeof r.file !== 'string') continue;
      const f = factById.get(r.id) || {};
      const video = path.join(vids, vdir, path.basename(r.file));
      const transcript = path.join(packs, pack, 'prep', 'transcripts', `${r.id}-timed.txt`);
      items.push({
        id: `pack:${pack}:${r.id}`, title: cardByFile.get(r.file) || prettyTitle(r.file), format, seconds: Math.round(f.length_s || r.dur || 0) || null,
        hasVideo: isFile(video), hasTranscript: isFile(transcript), source: 'format-pack',
        _video: video, _transcript: transcript, _facts: f,
      });
    }
  }
  for (const c of cards) {
    if (!c || typeof c.id !== 'string') continue;
    const format = libraryFormat(c.style_family);
    const video = c.folder && c.file ? path.join(path.dirname(lib), path.basename(c.folder), path.basename(c.file)) : '';
    const transcript = path.join(lib, 'transcripts', `${c.id}-timed.txt`);
    const card = path.join(lib, 'cards', `${c.id}.json`);
    const sells = String(c.what_it_sells || '').split(/[(.;]/)[0].trim();
    items.push({
      id: `lib:${c.id}`, title: sells ? `${c.id} · ${sells.slice(0, 60)}` : c.id, format, seconds: Math.round(c.runtime_s || 0) || null,
      hasVideo: !!video && isFile(video), hasTranscript: isFile(transcript), source: 'reference-library',
      _video: video, _transcript: transcript, _card: isFile(card) ? card : null,
    });
  }
  diskCache = { at: Date.now(), items };
  return items;
}

const pub = ({ id, title, format, seconds, hasVideo, hasTranscript, source }) => ({ id, title, format, seconds, hasVideo, hasTranscript, source });

export function listReferences(ctx, format) {
  if (format != null && format !== '' && !isFormat(format)) throw err(400, 'bad_format', 'Unknown ad format.');
  const disk = diskReferences(ctx.cfg).filter((r) => !format || r.format === format).map(pub);
  const saved = [];
  for (const id of ctx.ws.list('ref')) {
    const m = readJsonFile(path.join(ctx.ws.refDir(id), 'ref.json'), null);
    if (!m || (format && m.format !== format)) continue;
    saved.push({ id, title: m.title, format: m.format, seconds: m.seconds ?? null, hasVideo: !!m.video, hasTranscript: !!m.transcript, source: m.source });
  }
  return { references: [...saved, ...disk] };
}

// The files of a registered reference, for a batch (relative names inside its folder).
export function refFiles(ctx, refId) {
  const dir = ctx.ws.refDir(checkId('ref', refId));
  const m = readJsonFile(path.join(dir, 'ref.json'), null);
  if (!m) throw err(404, 'not_found', 'That reference is not registered.');
  return { dir, meta: m };
}

const VIDEO_EXT = { 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm', 'video/x-m4v': '.m4v', 'application/octet-stream': '.mp4' };

// Some video hosts refuse a request with no browser User-Agent.
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// The first bytes of a file → 'video' (an MP4/MOV box, WebM, AVI, MPEG), 'html' (a web page or JSON), or null.
export function sniffVideo(head) {
  const b = Buffer.from(head);
  if (b.length >= 8) {
    const box = b.toString('latin1', 4, 8);
    if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'].includes(box)) return 'video';
  }
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'AVI ') return 'video';
  if (b.length >= 4 && b[0] === 0 && b[1] === 0 && b[2] === 1 && (b[3] === 0xba || b[3] === 0xb3)) return 'video';
  const text = b.toString('utf8', 0, Math.min(b.length, 64)).replace(/^﻿/, '').trimStart().toLowerCase();
  if (text.startsWith('<') || text.startsWith('{') || text.startsWith('[')) return 'html';
  return null;
}

const DEAD = 'The video link no longer loads.';

function cleanText(v, n) { return typeof v === 'string' ? v.slice(0, n) : ''; }

export async function registerReference(ctx, req, url) {
  const ctype = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (ctype === 'application/json') {
    const body = await readJson(req, ctx.cfg.limits.uploadMB * 1048576);
    if (body.source === 'library') return fromLibrary(ctx, body);
    if (body.source === 'disk') return fromDisk(ctx, body);
    throw err(400, 'bad_source', 'A reference comes from the library, an upload, or the disk.');
  }
  return fromUpload(ctx, req, url, ctype);
}

// GET /references/:id → the state of a registered reference (so the browser can pick a save up again).
export function getReference(ctx, id) {
  const dir = ctx.ws.refDir(checkId('ref', id));
  const m = readJsonFile(path.join(dir, 'ref.json'), null);
  if (!m) {
    if (fs.existsSync(dir)) return { reference: { id, saving: true, hasVideo: false, bytes: null, seconds: null } };
    throw err(404, 'not_found', 'The engine does not have that reference.');
  }
  const hasVideo = !!m.video && isFile(path.join(dir, m.video));
  let bytes = m.bytes ?? null;
  if (hasVideo && bytes == null) { try { bytes = fs.statSync(path.join(dir, m.video)).size; } catch { /* keep null */ } }
  return {
    reference: {
      id, title: m.title, format: m.format ?? null, source: m.source, key: m.key ?? null, saving: false,
      hasVideo, noVideo: m.noVideo === true, bytes, seconds: m.seconds ?? null, hasTranscript: !!m.transcript, hasBreakdown: !!m.breakdown,
    },
  };
}

function start(ctx, meta) {
  const id = newId('ref');
  const dir = ctx.ws.refDir(id);
  fs.mkdirSync(dir, { recursive: true });
  return { id, dir, meta: { createdAt: nowIso(), ...meta } };
}

function finish(ctx, r, extra = {}) {
  writeJsonFile(path.join(r.dir, 'ref.json'), r.meta);
  return { refId: r.id, ...extra };
}

// Library saves in progress, by library key: a second request for the same key joins the first.
const inflight = new Map();

function savedLibraryRef(ctx, key) {
  for (const id of ctx.ws.list('ref')) {
    const m = readJsonFile(path.join(ctx.ws.refDir(id), 'ref.json'), null);
    if (m && m.source === 'library' && m.key === key && m.video && isFile(path.join(ctx.ws.refDir(id), m.video))) return { id, meta: m };
  }
  return null;
}

async function fromLibrary(ctx, body) {
  const key = cleanText(body.key, 200);
  const format = isFormat(body.format) ? body.format : null;
  const title = cleanText(body.title, 200) || key || 'Library reference';
  if (body.noVideo === true) {
    // She chose to go on without the video: keep what the library holds about it.
    if (body.transcript == null && body.breakdown == null) throw err(400, 'nothing_to_use', 'That reference has no transcript or breakdown to go on without the video.');
    const r = start(ctx, { source: 'library', key, title, format, noVideo: true });
    keepText(r, body);
    return finish(ctx, r, { hasVideo: false });
  }
  const mediaUrl = cleanText(body.mediaUrl, 4000);
  let u;
  try { u = new URL(mediaUrl); } catch { throw err(400, 'bad_url', 'That reference has no video link.'); }
  if (!/^https?:$/.test(u.protocol)) throw err(400, 'bad_url', 'The video link must start with http or https.');
  if (key) {
    const saved = savedLibraryRef(ctx, key);
    if (saved) return { refId: saved.id, reused: true, hasVideo: true, bytes: saved.meta.bytes ?? null };
    const running = inflight.get(key);
    if (running) {
      const out = await running;
      return { ...out, reused: true };
    }
  }
  const job = saveLibrary(ctx, body, { key, format, title, u });
  if (key) {
    inflight.set(key, job);
    job.then(() => inflight.delete(key), () => inflight.delete(key));
  }
  return job;
}

async function saveLibrary(ctx, body, { key, format, title, u }) {
  const r = start(ctx, { source: 'library', key, title, format, mediaHost: u.host });
  const max = ctx.cfg.limits.videoMB * 1048576;
  const tooBig = () => err(413, 'too_large', `That video is over ${ctx.cfg.limits.videoMB} MB.`);
  try {
    let res;
    try {
      res = await fetch(u, {
        redirect: 'follow',
        headers: { 'User-Agent': BROWSER_UA, Accept: 'video/*,*/*;q=0.8' },
        signal: AbortSignal.timeout(ctx.cfg.limits.fetchSeconds * 1000),
      });
    } catch (e) {
      if (e.name === 'TimeoutError') throw err(504, 'fetch_timeout', 'The video took too long to download.');
      throw err(502, 'link_dead', DEAD);
    }
    if (!res.ok || !res.body) throw err(502, 'link_dead', `${DEAD} (It answered ${res.status}.)`);
    const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (type === 'text/html' || type === 'application/xhtml+xml' || type === 'application/json') {
      throw err(502, 'not_video', `${DEAD} It gives a web page instead of the video.`);
    }
    if (Number(res.headers.get('content-length') || 0) > max) throw tooBig();
    const ext = VIDEO_EXT[type] || '.mp4';
    let size = 0;
    // Look at the first bytes before keeping anything: a video by its type or its bytes, never a web page.
    const check = async function* (src) {
      let head = Buffer.alloc(0); let decided = false;
      for await (const c of src) {
        size += c.length;
        if (size > max) throw tooBig();
        if (decided) { yield c; continue; }
        head = Buffer.concat([head, c]);
        if (head.length < 16) continue;
        decide(head); decided = true; yield head;
      }
      if (!decided) {
        if (!head.length) throw err(502, 'link_dead', `${DEAD} It answered with nothing.`);
        // A few bytes are never a video, whatever the link says it is.
        if (sniffVideo(head) !== 'video') throw err(502, 'not_video', 'That link did not give a video.');
        yield head;
      }
    };
    const decide = (head) => {
      const kind = sniffVideo(head);
      if (kind === 'html') throw err(502, 'not_video', `${DEAD} It gives a web page instead of the video.`);
      if (kind !== 'video' && !type.startsWith('video/')) throw err(502, 'not_video', 'That link did not give a video.');
    };
    try {
      await pipeline(Readable.fromWeb(res.body), check, fs.createWriteStream(path.join(r.dir, `video${ext}`)));
    } catch (e) {
      if (e.status) throw e;
      if (e.name === 'TimeoutError' || e.name === 'AbortError') throw err(504, 'fetch_timeout', 'The video took too long to download.');
      throw err(502, 'fetch_failed', 'The video stopped downloading part way. Try again.');
    }
    r.meta.video = `video${ext}`; r.meta.bytes = size;
  } catch (e) {
    fs.rmSync(r.dir, { recursive: true, force: true });
    if (e.status) throw e;
    throw err(502, 'fetch_failed', 'The video could not be downloaded.');
  }
  keepText(r, body);
  return finish(ctx, r, { hasVideo: true, bytes: r.meta.bytes });
}

function keepText(r, body) {
  if (body.transcript != null) {
    const t = typeof body.transcript === 'string' ? { text: body.transcript.slice(0, 500000) } : body.transcript;
    writeJsonFile(path.join(r.dir, 'transcript.json'), t); r.meta.transcript = 'transcript.json';
  }
  if (body.breakdown != null) { writeJsonFile(path.join(r.dir, 'breakdown.json'), body.breakdown); r.meta.breakdown = 'breakdown.json'; }
}

function fromDisk(ctx, body) {
  // A reference already registered (listed first by GET /references, id rf_…) is used as it is;
  // a disk reference registered before is reused rather than copied again.
  const saved = ctx.ws.list('ref');
  if (saved.includes(body.id)) {
    const m = readJsonFile(path.join(ctx.ws.refDir(body.id), 'ref.json'), null);
    return { refId: body.id, reused: true, hasVideo: !!(m && m.video) };
  }
  for (const id of saved) {
    const m = readJsonFile(path.join(ctx.ws.refDir(id), 'ref.json'), null);
    if (m && m.diskId && m.diskId === body.id && (!m.video || fs.existsSync(path.join(ctx.ws.refDir(id), m.video)))) return { refId: id, reused: true, hasVideo: !!m.video };
  }
  const item = diskReferences(ctx.cfg).find((x) => x.id === body.id);
  if (!item) throw err(404, 'not_found', 'That reference is not on disk any more.');
  const r = start(ctx, { source: item.source, diskId: item.id, title: item.title, format: item.format, seconds: item.seconds });
  if (item.hasVideo) {
    const ext = path.extname(item._video).toLowerCase() || '.mp4';
    fs.copyFileSync(item._video, path.join(r.dir, `video${ext}`), fs.constants.COPYFILE_FICLONE);
    r.meta.video = `video${ext}`;
  }
  if (item.hasTranscript) { fs.copyFileSync(item._transcript, path.join(r.dir, 'transcript.txt')); r.meta.transcript = 'transcript.txt'; }
  if (item._card) { fs.copyFileSync(item._card, path.join(r.dir, 'breakdown.json')); r.meta.breakdown = 'breakdown.json'; }
  return finish(ctx, r, { hasVideo: !!r.meta.video });
}

async function fromUpload(ctx, req, url, ctype) {
  if (!(ctype.startsWith('video/') || ctype === 'application/octet-stream')) throw err(415, 'bad_type', 'Send the video file itself (an .mp4 or .mov).');
  const q = url.searchParams;
  const format = isFormat(q.get('format')) ? q.get('format') : null;
  const name = cleanText(q.get('name'), 200);
  const ext = VIDEO_EXT[ctype] || (/\.mov$/i.test(name) ? '.mov' : '.mp4');
  const into = q.get('into');
  if (into) {
    // The video file for a library reference registered without one: it joins that reference.
    const dir = ctx.ws.refDir(checkId('ref', into));
    const m = readJsonFile(path.join(dir, 'ref.json'), null);
    if (!m) throw err(404, 'not_found', 'The engine does not have that reference.');
    if (m.video && isFile(path.join(dir, m.video))) throw err(409, 'has_video', 'That reference already has its video.');
    const file = path.join(dir, `video${ext}`);
    try {
      const size = await streamBodyToFile(req, file, ctx.cfg.limits.videoMB * 1048576);
      if (!size) throw err(400, 'empty', 'The upload was empty.');
      m.video = `video${ext}`; m.bytes = size; delete m.noVideo;
    } catch (e) { fs.rmSync(file, { force: true }); throw e; }
    writeJsonFile(path.join(dir, 'ref.json'), m);
    return { refId: into, hasVideo: true, bytes: m.bytes };
  }
  const r = start(ctx, { source: 'upload', title: cleanText(q.get('title'), 200) || prettyTitle(name || 'Uploaded reference'), format });
  try {
    const size = await streamBodyToFile(req, path.join(r.dir, `video${ext}`), ctx.cfg.limits.videoMB * 1048576);
    if (!size) throw err(400, 'empty', 'The upload was empty.');
    r.meta.video = `video${ext}`; r.meta.bytes = size;
  } catch (e) { fs.rmSync(r.dir, { recursive: true, force: true }); throw e; }
  return finish(ctx, r, { hasVideo: true, bytes: r.meta.bytes });
}
