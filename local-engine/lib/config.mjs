// Config: config.default.json in this folder, overridden by ~/.viasox-engine/config.json.
// The user file is made on first start with a fresh random token (folder 700, file 600).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ENGINE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function expandHome(p) {
  if (typeof p !== 'string' || !p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    if (k.startsWith('_')) continue;
    out[k] = isObj(v) && isObj(base[k]) ? merge(base[k], v) : v;
  }
  return out;
}

// opts: { configDir, workspace, port, fake }
export function loadConfig(opts = {}) {
  const defaults = JSON.parse(fs.readFileSync(path.join(ENGINE_DIR, 'config.default.json'), 'utf8'));
  const configDir = opts.configDir || process.env.VX_ENGINE_CONFIG_DIR || path.join(os.homedir(), '.viasox-engine');
  const userFile = path.join(configDir, 'config.json');
  let firstStart = false;
  let user = {};
  if (fs.existsSync(userFile)) {
    try { user = JSON.parse(fs.readFileSync(userFile, 'utf8')); }
    catch (e) { throw new Error(`The settings file ${userFile} is not valid JSON: ${e.message}`); }
  }
  if (!user.token) {
    firstStart = true;
    user.token = crypto.randomBytes(24).toString('base64url');
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(userFile, JSON.stringify(user, null, 2) + '\n', { mode: 0o600 });
  }
  try { fs.chmodSync(userFile, 0o600); } catch { /* best effort */ }

  const cfg = merge(defaults, user);
  if (opts.workspace) cfg.workspace = opts.workspace;
  if (opts.port) cfg.port = Number(opts.port);
  if (opts.fake) cfg.engine = 'fake';
  if (process.env.VX_ENGINE_KIND) cfg.engine = process.env.VX_ENGINE_KIND;

  for (const k of ['workspace', 'projectDir', 'skillsDir', 'node', 'python3', 'claude', 'lessonsDir']) cfg[k] = expandHome(cfg[k]);
  cfg.review = { repairRounds: 2, ...(cfg.review || {}) };
  cfg.claudeSearch = (cfg.claudeSearch || []).map(expandHome);
  cfg.childPath = (cfg.childPath || []).map(expandHome);
  for (const k of Object.keys(cfg.references || {})) cfg.references[k] = expandHome(cfg.references[k]);
  cfg.engineDir = ENGINE_DIR;
  cfg.configDir = configDir;
  cfg.configFile = userFile;
  cfg.firstStart = firstStart;
  cfg.pyScript = process.env.VX_PY_SCRIPT || path.join(ENGINE_DIR, 'py', 'brief_ops.py');
  cfg.fixturesDir = process.env.VX_FIXTURES_DIR || path.join(ENGINE_DIR, 'fixtures');
  return cfg;
}

// The environment every child process gets: node, python3 and ffmpeg findable.
export function childEnv(cfg, extra = {}) {
  const env = { ...process.env, ...extra };
  const parts = [...cfg.childPath, ...(process.env.PATH || '').split(':')].filter(Boolean);
  env.PATH = [...new Set(parts)].join(':');
  return env;
}
