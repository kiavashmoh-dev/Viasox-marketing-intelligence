// POST /intake/screenshot: the engine reads the week's Asana screenshot and returns the tasks.
import fs from 'node:fs';
import path from 'node:path';
import { err, readBody } from './http.mjs';
import { newId, writeJsonFile, nowIso } from './store.mjs';
import { render } from './prompts.mjs';
import { parseAnswer } from './engine/index.mjs';
import { isFormat } from './formats.mjs';

const AWARE = new Set(['unaware', 'problem-aware', 'solution-aware', 'product-aware', 'most-aware']);

function imageExt(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return '.png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return '.webp';
  if (buf.toString('latin1', 0, 3) === 'GIF') return '.gif';
  return null;
}

const str = (v, n = 500) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));

// The medium as read: the usual values (Shortform, Midform, Expanded, Longform, with or without a
// bracketed length such as "Longform(3-5min)") and any other text are kept exactly as the screenshot says.
// When the reading left the medium empty but a cell of the row holds one of the usual values (the
// column's header was cropped off), that cell's text is the medium.
const MEDIUM_RX = /^\s*(short|mid|long)[\s-]?form\b|^\s*expanded\b/i;
export function mediumOf(t, columns) {
  const own = str(t.medium, 100).trim();
  if (own) return own;
  const byHeader = Object.entries(columns).find(([k, v]) => /medium|length|duration/i.test(k) && String(v).trim());
  if (byHeader) return String(byHeader[1]).trim().slice(0, 100);
  const byValue = [...Object.values(columns), str(t.adType, 100), str(t.angle, 300)].find((v) => MEDIUM_RX.test(String(v)));
  return byValue ? String(byValue).trim().slice(0, 100) : '';
}

export function normaliseTasks(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 60).filter((t) => t && typeof t === 'object').map((t) => {
    const columns = {};
    if (t.columns && typeof t.columns === 'object') for (const [k, v] of Object.entries(t.columns).slice(0, 40)) columns[str(k, 80)] = str(v);
    const aw = typeof t.awareness === 'string' ? t.awareness.toLowerCase().trim() : null;
    return {
      name: str(t.name, 200).trim(), product: str(t.product, 100), angle: str(t.angle), medium: mediumOf(t, columns), adType: str(t.adType, 100),
      formatId: isFormat(t.formatId) ? t.formatId : null, awareness: AWARE.has(aw) ? aw : null, columns,
    };
  });
}

export async function intakeScreenshot(ctx, req) {
  const buf = await readBody(req, ctx.cfg.limits.uploadMB * 1048576);
  const ext = imageExt(buf);
  if (!ext) throw err(415, 'bad_image', 'That is not an image. Send a PNG, JPEG, WebP or GIF screenshot.');
  const id = newId('intake');
  const dir = ctx.ws.intakeDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const file = `asana${ext}`;
  fs.writeFileSync(path.join(dir, file), buf);
  const prompt = render('intake.md', { dir, file });
  const r = await ctx.engine.run({
    cwd: dir, prompt, tools: ctx.cfg.tools.intake, timeoutMs: ctx.cfg.timeoutsMinutes.intake * 60000,
    purpose: 'intake', hint: {}, onEvent: () => {},
  });
  if (!r.ok) throw err(502, 'engine', r.error || 'The engine could not read the screenshot.');
  const ans = parseAnswer(r.resultText);
  if (!ans || !Array.isArray(ans.tasks)) throw err(502, 'engine_answer', 'The screenshot could not be read as a task list. Try a sharper screenshot.');
  const tasks = normaliseTasks(ans.tasks);
  writeJsonFile(path.join(dir, 'tasks.json'), { at: nowIso(), tasks, problem: ans.problem || null });
  return { intakeId: id, tasks, ...(ans.problem ? { problem: str(ans.problem) } : {}) };
}
