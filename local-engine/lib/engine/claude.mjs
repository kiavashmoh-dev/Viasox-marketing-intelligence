// The real engine: Claude Code's command-line program run headless (`claude -p`), stream-json output.
// Written from the saved documentation (headless.md, auth.md); it could not be run on the machine it was
// written on, so it stays small and logs the exact command line of every run.
// Never passes the skip-permissions flag: the tool allowlist and permission mode come from config.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { childEnv } from '../config.mjs';

export function findClaude(cfg) {
  const tried = [];
  if (cfg.claude) tried.push(cfg.claude);
  for (const dir of (process.env.PATH || '').split(':').concat(cfg.childPath)) if (dir) tried.push(path.join(dir, 'claude'));
  tried.push(...cfg.claudeSearch);
  for (const p of tried) {
    try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
  }
  return null;
}

// Batch and review runs start helper agents in the background. Headless Claude Code stops them ten
// minutes after the main turn ends unless this variable says otherwise (saved headless.md, "Background
// tasks at exit"); 0 = no ceiling. The run's own time limit (timeoutsMinutes) still bounds the run.
export const BG_WAIT_VAR = 'CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS';
const WAITS_FOR_HELPERS = new Set(['batch', 'review', 'supervise']);

// The supervisor always runs on this model (contract 2026-12-15, Part 4). It is a constant on purpose: a
// user config.json is merged over the defaults, so a config value alone could be changed; this cannot.
// A supervise run whose stream reports another model is failed.
export const SUPERVISOR_MODEL = 'claude-fable-5-2';
// True when the model the stream's init event reports is the supervisor's model (an id with a date or a
// context suffix after it counts, e.g. claude-fable-5-2[1m] or claude-fable-5-2-20261201).
export function isSupervisorModel(m) {
  const s = String(m || '').trim().toLowerCase();
  return s === SUPERVISOR_MODEL || s.startsWith(SUPERVISOR_MODEL + '[') || s.startsWith(SUPERVISOR_MODEL + '-');
}

// The environment for one run: every child's PATH, plus the background wait for batch and review runs
// (their resumed sessions included: an answer or a retry runs as kind 'batch').
export function runEnv(cfg, kind) {
  const extra = {};
  const ms = Number(cfg.backgroundWaitMs);
  if (WAITS_FOR_HELPERS.has(kind) && cfg.backgroundWaitMs !== '' && cfg.backgroundWaitMs != null && Number.isFinite(ms) && ms >= 0) extra[BG_WAIT_VAR] = String(Math.floor(ms));
  return childEnv(cfg, extra);
}

const NUM_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
// A plain reason for a run that ended early, from what Claude Code printed on stderr; null when it says none.
export function stopReasonFrom(stderr) {
  const t = String(stderr || '');
  const m = t.match(/Background tasks still running (\d+)\s*m(?:in)?\b[^\n]*stopping them/i);
  if (m) {
    const n = Number(m[1]);
    return `The engine stopped its helper agents after waiting ${NUM_WORDS[n] || n} ${n === 1 ? 'minute' : 'minutes'}.`;
  }
  if (/Background tasks still running[^\n]*stopping them/i.test(t)) return 'The engine stopped its helper agents before they finished.';
  if (/Nothing reads the output any more/i.test(t)) return 'The engine stopped its background work because nothing was reading its output.';
  if (/max(imum)?[- ]budget/i.test(t) && /stop/i.test(t)) return 'The engine reached its spending cap and stopped its background work.';
  return null;
}

// A resume that Claude Code refused because it does not know the session.
export function resumeRefused(text) {
  return /no conversation found|session[^\n]{0,40}not found|could not (?:find|resume)[^\n]{0,30}session/i.test(String(text || ''));
}

// The kind of run a purpose is (its tools, model, permission mode and background wait): resumed batch
// sessions (answer, retry) are batch runs; a review's repair round resumes the review's own session.
export function runKind(purpose) {
  if (purpose === 'answer' || purpose === 'retry') return 'batch';
  if (purpose === 'review-repair') return 'review';
  if (purpose === 'accept' || purpose === 'accept-place') return 'regen';
  if (purpose === 'supervise-batch' || purpose === 'supervise-review' || purpose === 'supervise') return 'supervise';
  return purpose;
}

const shq = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

export function createClaudeEngine(cfg, log = console.log) {
  const status = { kind: 'claude', installed: false, version: null, command: null, signedIn: null, checkedAt: 0 };
  const children = new Set();
  function killAll() { for (const pid of children) { try { process.kill(-pid, 'SIGTERM'); } catch { /* gone */ } } }

  function probe(force = false) {
    if (!force && Date.now() - status.checkedAt < 30000) return status;
    status.checkedAt = Date.now();
    const cmd = findClaude(cfg);
    status.command = cmd;
    if (!cmd) { status.installed = false; status.version = null; return status; }
    const r = spawnSync(cmd, ['--version'], { env: childEnv(cfg), encoding: 'utf8', timeout: 10000 });
    const v = (r.stdout || '').trim();
    status.installed = r.status === 0 && !!v;
    status.version = status.installed ? v.split('\n')[0] : null;
    // Spec section 3: `claude auth status` exits 0 when signed in. A run's own result can still correct it.
    if (status.installed) {
      const a = spawnSync(cmd, ['auth', 'status'], { env: childEnv(cfg), encoding: 'utf8', timeout: 8000 });
      status.signedIn = a.error ? status.signedIn : a.status === 0;
    }
    return status;
  }

  // The argument list for one run. The prompt goes straight after -p, before any list-taking flag.
  function buildArgs({ prompt, resumeSessionId, tools, permissionMode, addDirs, model }) {
    const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose',
      '--permission-mode', permissionMode || cfg.permissionMode || 'acceptEdits'];
    for (const d of addDirs || []) args.push('--add-dir', d);
    if (tools && tools.length) args.push('--allowedTools', tools.join(','));
    if (cfg.denyTools && cfg.denyTools.length) args.push('--disallowedTools', cfg.denyTools.join(','));
    const m = model || cfg.model; // per-kind model (config.models) wins over the one global setting
    if (m) args.push('--model', m);
    if (resumeSessionId) args.push('--resume', resumeSessionId);
    return args;
  }

  function commandLine(cmd, args, promptFile) {
    return [cmd || 'claude', ...args.map((a, i) => (i === 1 ? `"$(cat ${shq(promptFile)})"` : shq(a)))].join(' ');
  }

  // run({cwd, prompt, resumeSessionId, onEvent, tools, timeoutMs, signal}) → {sessionId, resultText, ok, error}
  async function run(opts) {
    // cwd: where Claude Code opens (the project folder for batches and reviews, spec section 3);
    // workDir: the run's own folder (added with --add-dir when it differs; holds .engine/).
    const { cwd, prompt, resumeSessionId, onEvent = () => {}, tools, timeoutMs = 600000, signal, purpose } = opts;
    const workDir = opts.workDir || cwd;
    const addDirs = workDir !== cwd ? [workDir] : [];
    probe(true);
    const cmd = status.command;
    const kind = runKind(purpose);
    // A supervise run takes the constant model, whatever config.models or config.model say.
    const model = kind === 'supervise' ? SUPERVISOR_MODEL : (cfg.models || {})[kind];
    const args = buildArgs({ prompt, resumeSessionId, tools, permissionMode: (cfg.permissionModes || {})[kind], addDirs, model });
    const runDir = path.join(workDir, '.engine');
    fs.mkdirSync(runDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const promptFile = path.join(runDir, `prompt-${stamp}.md`);
    fs.writeFileSync(promptFile, prompt);
    const env = runEnv(cfg, kind);
    const line = (env[BG_WAIT_VAR] != null ? `${BG_WAIT_VAR}=${env[BG_WAIT_VAR]} ` : '') + commandLine(cmd, args, promptFile);
    fs.writeFileSync(path.join(runDir, `command-${stamp}.txt`), `cd ${shq(cwd)} && ${line}\n`);
    log(`[engine] ${resumeSessionId ? 'resume' : 'run'} in ${cwd}\n[engine] ${line}`);
    if (!cmd || !status.installed) {
      return { ok: false, sessionId: resumeSessionId || null, resultText: '', error: 'The engine is not installed on this Mac yet (Claude Code\'s command-line program was not found).' };
    }

    return new Promise((resolve) => {
      const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      if (child.pid) children.add(child.pid);
      const transcript = fs.createWriteStream(path.join(runDir, `stream-${stamp}.jsonl`));
      let sessionId = resumeSessionId || null; let result = null; let buf = ''; let stderr = ''; let authFail = false;
      let finished = false; let killedFor = null; let wrongModel = null;

      const kill = (why) => {
        if (finished || killedFor) return;
        killedFor = why;
        const grp = (sig) => { try { process.kill(-child.pid, sig); } catch { /* gone */ } };
        grp('SIGINT');
        setTimeout(() => grp('SIGTERM'), 5000).unref();
        setTimeout(() => grp('SIGKILL'), 10000).unref();
      };
      const timer = setTimeout(() => kill('timeout'), timeoutMs);
      const onAbort = () => kill('cancelled');
      if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }

      const handle = (ev) => {
        if (ev.session_id && !sessionId) { sessionId = ev.session_id; onEvent({ type: 'session', sessionId }); }
        if (ev.type === 'system' && ev.subtype === 'init') {
          // The supervisor must run on its own model: read the model the program reports and stop otherwise.
          if (kind === 'supervise' && !isSupervisorModel(ev.model)) {
            wrongModel = String(ev.model || 'an unnamed model');
            kill('wrong-model');
            return;
          }
          onEvent({ type: 'progress', text: 'The engine started.' });
          return;
        }
        if (ev.type === 'system' && ev.subtype === 'api_retry') {
          if (ev.error === 'authentication_failed' || ev.error === 'oauth_org_not_allowed') authFail = true;
          onEvent({ type: 'progress', text: `The engine is retrying (attempt ${ev.attempt || '?'}).` });
          return;
        }
        if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
          const helper = ev.parent_tool_use_id ? 'helper: ' : '';
          for (const b of ev.message.content) {
            if (b.type === 'tool_use') onEvent({ type: 'progress', text: helper + describeTool(b) });
            else if (b.type === 'text' && b.text && b.text.trim() && !helper) onEvent({ type: 'progress', text: short(b.text) });
          }
          return;
        }
        if (ev.type === 'result') { result = ev; if (ev.session_id) sessionId = ev.session_id; }
      };

      child.stdout.on('data', (chunk) => {
        transcript.write(chunk);
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!l) continue;
          try { handle(JSON.parse(l)); } catch { /* not JSON: ignore */ }
        }
      });
      child.stderr.on('data', (c) => { stderr += c; if (stderr.length > 20000) stderr = stderr.slice(-10000); });
      child.on('error', (e) => {
        finished = true; clearTimeout(timer); transcript.end();
        resolve({ ok: false, sessionId, resultText: '', error: `The engine could not start (${e.code || e.message}).` });
      });
      child.on('close', (code) => {
        children.delete(child.pid);
        finished = true; clearTimeout(timer); transcript.end();
        if (signal) signal.removeEventListener?.('abort', onAbort);
        const text = result && typeof result.result === 'string' ? result.result : '';
        if (authFail || /not logged in|please run \/login|invalid api key|authentication_failed/i.test(text + stderr)) status.signedIn = false;
        const ok = code === 0 && !!result && !result.is_error && !killedFor;
        if (ok) status.signedIn = true;
        let error = null;
        if (killedFor === 'cancelled') error = 'Stopped.';
        else if (killedFor === 'timeout') error = 'The engine took too long and was stopped.';
        else if (killedFor === 'wrong-model') error = `The supervisor must run on ${SUPERVISOR_MODEL}, but the engine started it on ${wrongModel}, so it was stopped.`;
        else if (!ok) error = status.signedIn === false ? 'The engine is not signed in. Open Terminal, run claude, and sign in.' : (text || stderr.trim().split('\n').pop() || `The engine stopped (exit ${code}).`).slice(0, 400);
        if (stderr.trim()) fs.writeFileSync(path.join(runDir, `stderr-${stamp}.txt`), stderr);
        const stopReason = stopReasonFrom(stderr);
        const resumeFailed = !!resumeSessionId && !ok && !killedFor && resumeRefused(`${text}\n${stderr}`);
        resolve({ ok, sessionId, resultText: text, error, cancelled: killedFor === 'cancelled', ...(stopReason ? { stopReason } : {}), ...(resumeFailed ? { resumeFailed } : {}) });
      });
    });
  }

  return { kind: 'claude', status, probe, run, buildArgs, commandLine, killAll };
}

function short(t) { const s = String(t).replace(/\s+/g, ' ').trim(); return s.length > 160 ? s.slice(0, 157) + '…' : s; }

function describeTool(b) {
  const i = b.input || {};
  const base = (p) => (p ? path.basename(String(p)) : '');
  switch (b.name) {
    case 'Read': return `Reading ${base(i.file_path)}`;
    case 'Write': return `Writing ${base(i.file_path)}`;
    case 'Edit': return `Editing ${base(i.file_path)}`;
    case 'Bash': return short(i.description || `Running ${String(i.command || '').split(/\s+/).slice(0, 3).map(base).join(' ')}`);
    case 'Skill': return `Using the ${i.skill || i.name || ''} skill`;
    case 'Agent': case 'Task': return short(`Helper: ${i.description || 'started'}`);
    case 'Glob': case 'Grep': return 'Looking through files';
    default: return b.name;
  }
}
