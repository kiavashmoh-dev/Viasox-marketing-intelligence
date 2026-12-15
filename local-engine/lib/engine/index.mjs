// The engine adapter (spec section 3): one interface,
//   run({cwd, prompt, resumeSessionId?, onEvent, tools?, timeoutMs?, signal?, purpose?, hint?}) → {sessionId, resultText, ok, error?}
// with two implementations. `purpose` and `hint` are read only by the fake engine, so it can play
// the right run; the real engine works from the prompt alone.
import { createClaudeEngine } from './claude.mjs';
import { createFakeEngine } from './fake.mjs';

export function makeEngine(cfg, log) {
  return cfg.engine === 'fake' ? createFakeEngine(cfg) : createClaudeEngine(cfg, log);
}

// Pulls the first JSON object out of an engine's answer (it may be wrapped in prose or a code fence).
export function parseAnswer(text) {
  if (!text) return null;
  const t = String(text).trim();
  try { return JSON.parse(t); } catch { /* look inside */ }
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) { try { return JSON.parse(fence[1]); } catch { /* go on */ } }
  const start = t.indexOf('{');
  for (let end = t.lastIndexOf('}'); start >= 0 && end > start; end = t.lastIndexOf('}', end - 1)) {
    try { return JSON.parse(t.slice(start, end + 1)); } catch { /* shorter */ }
  }
  return null;
}

// Where a batch or review run opens (spec section 3): Claude Code starts in the project folder
// (config `projectDir`), so it loads the same skills, memory and standing rules as a chat there,
// and the run's own folder is added with --add-dir. With `projectDir` empty, the run's folder is the cwd.
export function runPlace(cfg, dir) {
  const project = cfg.projectDir && cfg.projectDir !== dir ? cfg.projectDir : null;
  return project ? { cwd: project, workDir: dir } : { cwd: dir, workDir: dir };
}
