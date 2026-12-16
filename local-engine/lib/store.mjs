// Ids the helper issues, the workspace layout (spec section 4), JSON files, and a per-key lock.
// Nothing from a request is ever used as a path: every path here is built from an id that matched ID_RX.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { err } from './http.mjs';

const PREFIX = { batch: 'b', brief: 'br', ref: 'rf', review: 'rv', intake: 'in' };
const ID_RX = { batch: /^b_[a-z0-9]{12}$/, brief: /^br_[a-z0-9]{12}$/, ref: /^rf_[a-z0-9]{12}$/, review: /^rv_[a-z0-9]{12}$/, intake: /^in_[a-z0-9]{12}$/ };
const ALPHA = 'abcdefghijkmnpqrstuvwxyz23456789';

export function newId(kind) {
  const bytes = crypto.randomBytes(12);
  let s = '';
  for (const b of bytes) s += ALPHA[b % ALPHA.length];
  return `${PREFIX[kind]}_${s}`;
}

export function checkId(kind, id) {
  if (typeof id !== 'string' || !ID_RX[kind].test(id)) throw err(404, 'not_found', `No such ${kind}.`);
  return id;
}

export class Workspace {
  constructor(root) { this.root = root; }
  dir(...parts) { const p = path.join(this.root, ...parts); fs.mkdirSync(p, { recursive: true }); return p; }
  batchDir(id) { return path.join(this.root, 'batches', checkId('batch', id)); }
  briefDir(id) { return path.join(this.root, 'briefs', checkId('brief', id)); }
  refDir(id) { return path.join(this.root, 'references', checkId('ref', id)); }
  reviewDir(briefId, reviewId) { return path.join(this.briefDir(briefId), 'review', checkId('review', reviewId)); }
  // The supervisor's record of a delivered brief: review-shaped, with a review id, in its own folder.
  supervisionDir(briefId, reviewId) { return path.join(this.briefDir(briefId), 'supervision', checkId('review', reviewId)); }
  intakeDir(id) { return path.join(this.root, 'intake', checkId('intake', id)); }
  list(kind) {
    const folder = { batch: 'batches', brief: 'briefs', ref: 'references' }[kind];
    const p = path.join(this.root, folder);
    if (!fs.existsSync(p)) return [];
    return fs.readdirSync(p).filter((n) => ID_RX[kind].test(n));
  }
  ensure() { for (const d of ['batches', 'briefs', 'references', 'intake', 'reviews']) this.dir(d); }
}

// A run copies its Word files out of a folder whose name starts with a dot; the Mac marks what stands there as hidden
// and a copy can keep the mark, so the folder looks empty in Finder. Best effort; other systems have no such mark.
export function unhide(dir) {
  if (process.platform !== 'darwin' || !fs.existsSync(dir)) return;
  try { execFileSync('/usr/bin/chflags', ['-R', 'nohidden', dir], { stdio: 'ignore', timeout: 20000 }); } catch { /* the files are there either way */ }
}

export function readJsonFile(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

// True when `p` resolves inside `root` (used for paths a run reports in DONE.json or PROGRESS.jsonl).
export function inside(root, rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0')) return null;
  const abs = path.resolve(root, rel);
  const r = path.resolve(root) + path.sep;
  return abs.startsWith(r) ? abs : null;
}

// One operation at a time per key (a brief, a batch).
const chains = new Map();
export function withLock(key, fn) {
  const prev = chains.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const tail = next.catch(() => {});
  chains.set(key, tail);
  tail.then(() => { if (chains.get(key) === tail) chains.delete(key); });
  return next;
}

export const nowIso = () => new Date().toISOString();
