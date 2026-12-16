// Calls the brief program, py/brief_ops.py, which prints one JSON object per command.
// VX_PY_STUB=1 swaps in a small JavaScript stand-in (lib/pystub.mjs) for development only.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { childEnv } from './config.mjs';
import { err } from './http.mjs';

const TIMEOUT_MS = 120000;

export function pyMode(cfg) {
  if (process.env.VX_PY_STUB === '1') return 'stub';
  return fs.existsSync(cfg.pyScript) ? 'real' : 'missing';
}

// args: ['open', '--brief', dir]; input: text for stdin (for `--ops -`).
export async function brief(cfg, args, input) {
  const mode = pyMode(cfg);
  if (mode === 'stub') {
    const { runStub } = await import('./pystub.mjs');
    return check(await runStub(cfg, args, input), args[0]);
  }
  if (mode === 'missing') throw err(503, 'brief_tool_missing', 'The brief program (py/brief_ops.py) is not in the helper folder yet.');
  const out = await run(cfg, args, input);
  return check(out, args[0]);
}

function check(out, cmd) {
  if (!out || out.ok === false) {
    const m = out && (out.error?.message || out.error || out.message);
    // Keep the brief program's own code (unknown_row, nothing_to_undo, bad_docx, not_applicable, …).
    const code = typeof out?.error?.code === 'string' && /^[a-z_]{2,40}$/.test(out.error.code) ? out.error.code : 'brief_tool';
    const status = code === 'not_found' || code === 'unknown_row' ? 404 : code === 'nothing_to_undo' || code === 'would_regress' ? 409 : code === 'internal' ? 500 : 422;
    // would_regress (the guard refused a change): the problems it would add travel with the error.
    const extra = code === 'would_regress' ? { new: Array.isArray(out.new) ? out.new : Array.isArray(out.error?.new) ? out.error.new : [], checked: out.checked !== false } : undefined;
    throw err(status, code, typeof m === 'string' && m ? m : `The brief program could not ${cmd} this brief.`, extra);
  }
  return out;
}

function run(cfg, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(cfg.python3, ['-I', cfg.pyScript, ...args], {
      cwd: cfg.engineDir,
      env: childEnv(cfg, { PYTHONDONTWRITEBYTECODE: '1', VX_SKILLS_DIR: cfg.skillsDir, VX_NODE: cfg.node }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = ''; let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, TIMEOUT_MS);
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', (e) => { clearTimeout(timer); reject(err(503, 'python_missing', `Python could not start (${e.code || e.message}).`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const parsed = lastJson(stdout);
      if (parsed) return resolve(parsed);
      if (stderr.trim()) console.error(`[brief_ops ${args[0]}] ${stderr.trim().slice(-2000)}`);
      reject(err(502, 'brief_tool', `The brief program failed on "${args[0]}"${code ? ` (exit ${code})` : ''}. Details are in the helper's terminal window.`));
    });
    if (input != null) child.stdin.end(input); else child.stdin.end();
  });
}

function lastJson(text) {
  const t = text.trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch { /* try the last line */ }
  const lines = t.split('\n').reverse();
  for (const l of lines) { try { return JSON.parse(l); } catch { /* next */ } }
  return null;
}
