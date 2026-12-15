// The fake engine, for development and the browser checks. It plays a run by writing the same files a
// real run writes (PROGRESS.jsonl, QUESTIONS.json, DONE.json, the skill's pipeline files), so the server
// code that follows a run is the same for both engines. Finished briefs come from fixtures/briefs/.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { stopReasonFrom } from './claude.mjs';

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new Error('cancelled'));
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('cancelled')); }, { once: true });
});

const KIND_TO_FORMAT = { drama: 'ai-drama', animation: 'ai-animation', ailifestyle: 'ai-lifestyle', lifestyle: 'ai-lifestyle', editing: 'editing', ugc: 'ugc', gif: 'gif', founder: 'founder', agc: 'agc', song: 'ai-song' };
const NAME_RX = /SOX-\d+_[A-Z]+/;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.json')) out.push(p);
  }
  return out;
}

// Every finished brief in fixtures/briefs/, whatever its layout: content JSON (rows + kind),
// three-tab doc JSON (title + tabs), and the nearest week.json.
export function fixtureBriefs(fixturesDir) {
  const root = path.join(fixturesDir, 'briefs');
  const byName = new Map(); const weeks = [];
  for (const f of walk(root)) {
    let j; try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
    if (!j || typeof j !== 'object' || Array.isArray(j)) continue;
    if (j.briefs && typeof j.briefs === 'object' && !j.tabs) { weeks.push(f); continue; }
    const name = (path.basename(f).match(NAME_RX) || String(j.title || '').match(NAME_RX) || [])[0];
    if (!name) continue;
    const e = byName.get(name) || { name };
    if (Array.isArray(j.rows) && j.kind) {
      e.content = f; e.kind = j.kind; e.product = j.product || '';
      e.formatId = /song/i.test(j.format || '') ? 'ai-song' : (KIND_TO_FORMAT[j.kind] || 'editing');
    } else if (Array.isArray(j.tabs)) e.doc = f;
    byName.set(name, e);
  }
  const list = [...byName.values()].filter((e) => e.content && e.doc);
  for (const e of list) {
    let d = path.dirname(e.content);
    while (d.startsWith(root)) {
      const w = weeks.find((x) => path.dirname(x) === d);
      if (w) { e.week = w; break; }
      d = path.dirname(d);
    }
    if (!e.week) e.week = weeks.find((w) => fs.readFileSync(w, 'utf8').includes(e.name)) || null;
  }
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

function pickFixtures(list, tasks) {
  const used = new Set();
  return tasks.map((t) => {
    const pool = list.filter((f) => f.formatId === t.formatId);
    const f = list.find((x) => x.name === t.name && !used.has(x.name)) || pool.find((x) => !used.has(x.name)) || pool[0] || list.find((x) => !used.has(x.name)) || list[0];
    if (f) used.add(f.name);
    return f || null;
  });
}

export function createFakeEngine(cfg) {
  const status = { kind: 'fake', installed: true, version: 'fake engine', command: null, signedIn: true, checkedAt: Date.now() };

  async function run(opts) {
    const { purpose, hint = {}, signal, onEvent = () => {} } = opts;
    const sessionId = opts.resumeSessionId || `fake-${crypto.randomBytes(6).toString('hex')}`;
    onEvent({ type: 'session', sessionId });
    try {
      const out = await (PLAYS[purpose] || (() => { throw new Error(`The fake engine has no play for "${purpose}".`); }))(cfg, { ...opts, cwd: opts.workDir || opts.cwd }, hint, signal, onEvent);
      // A play answers its result text, or {text, stderr} when it plays a run that ended early.
      const resultText = typeof out === 'string' ? out : out?.text || '';
      const stopReason = typeof out === 'object' && out ? stopReasonFrom(out.stderr) : null;
      return { ok: true, sessionId, resultText, error: null, ...(stopReason ? { stopReason } : {}) };
    } catch (e) {
      if (e.message === 'cancelled') return { ok: false, sessionId, resultText: '', error: 'Stopped.', cancelled: true };
      return { ok: false, sessionId, resultText: '', error: e.message };
    }
  }

  return { kind: 'fake', status, probe: () => status, run, buildArgs: () => [], commandLine: () => '(fake engine)', killAll: () => {} };
}

// The switch for a run that ends early: VX_FAKE_END_EARLY lists task names (comma-separated). A first run
// with one of them plays the first real failure: it gets the reference and the plans going, ends its turn
// with "the planners are running in the background", writes no DONE.json, and its stderr says Claude Code
// stopped the helper agents after ten minutes. A retry of it delivers.
const endEarlyNames = () => new Set(String(process.env.VX_FAKE_END_EARLY || '').split(',').map((x) => x.trim()).filter(Boolean));
const STOPPED_HELPERS = 'Background tasks still running 10m after the last turn (subagent "Plan A", subagent "Plan B"); stopping them. Set CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0 to wait indefinitely.';

const PLAYS = {
  // A week's run for one skill. hint: {tasks:[{name, formatId}], askQuestion, totalTasks}
  async batch(cfg, { cwd }, hint, signal, onEvent) {
    const prog = path.join(cwd, 'PROGRESS.jsonl');
    const put = (o) => fs.appendFileSync(prog, JSON.stringify(o) + '\n');
    const tasks = hint.tasks || [];
    const early = endEarlyNames();
    if (tasks.some((t) => early.has(t.name))) {
      for (const t of tasks) {
        put({ task: t.name, stage: 'reference', line: `Reference dissected for ${t.name} (sample).` });
        await sleep(300, signal);
        put({ task: t.name, stage: 'planning', line: 'Two plans are being written by helper agents (sample).' });
        onEvent({ type: 'progress', text: `${t.name}: planning` });
        await sleep(300, signal);
      }
      return { text: 'Both planners are running in the background; the judging follows when their plans arrive.', stderr: STOPPED_HELPERS };
    }
    const fixtures = fixtureBriefs(cfg.fixturesDir);
    if (!fixtures.length) throw new Error('The fake engine has no finished briefs in fixtures/briefs/.');
    const picks = pickFixtures(fixtures, tasks);
    const total = Math.max(5000, 15000 * (tasks.length / Math.max(1, hint.totalTasks || tasks.length)));
    const stages = ['reference', 'planning', 'writing', 'reviewing'];
    const steps = tasks.length * stages.length + 2;
    const gap = Math.floor((total - 1500) / steps);
    const asked = hint.askQuestion ? tasks[0]?.name : null;

    onEvent({ type: 'progress', text: 'Reading the week (sample run).' });
    put({ task: null, stage: 'planning', line: `Reading the week: ${tasks.length} task(s) with ${hint.skill || 'the skill'} (sample run).` });
    await sleep(gap, signal);
    for (const st of stages) {
      for (const t of tasks) {
        if (t.name === asked && st !== 'reference' && st !== 'planning') continue;
        put({ task: t.name, stage: st, line: SAMPLE_LINES[st](t) });
        onEvent({ type: 'progress', text: `${t.name}: ${st}` });
        await sleep(gap, signal);
        if (t.name === asked && st === 'planning') {
          fs.writeFileSync(path.join(cwd, 'QUESTIONS.json'), JSON.stringify({ questions: [{ id: 'q1', task: t.name, question: `For ${t.name}: should the hook name the condition outright, or keep it to the feeling in the legs? (sample question)`, options: ['Name the condition', 'Keep it to the feeling'] }] }, null, 2));
          put({ task: t.name, stage: 'question', line: 'Waiting for the strategist to answer one question (sample).' });
        }
      }
    }
    const done = [];
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      if (t.name === asked) { done.push({ task: t.name, status: 'question' }); continue; }
      done.push(deliver(cwd, t, picks[i], put));
      await sleep(Math.min(400, gap), signal);
    }
    fs.writeFileSync(path.join(cwd, 'DONE.json'), JSON.stringify({ tasks: mergeDone(cwd, done) }, null, 2));
    return 'Sample run finished.';
  },

  // Resumed after a run that stopped early: goes on and delivers. hint: {tasks:[{name, formatId}]}
  async retry(cfg, opts, hint, signal, onEvent) {
    return (await PLAYS.answer(cfg, opts, hint, signal, onEvent)).replace('answer handled', 'retry finished');
  },

  // Resumed after an answer. hint: {tasks:[{name, formatId}], answers}
  async answer(cfg, { cwd }, hint, signal, onEvent) {
    const prog = path.join(cwd, 'PROGRESS.jsonl');
    const put = (o) => fs.appendFileSync(prog, JSON.stringify(o) + '\n');
    const fixtures = fixtureBriefs(cfg.fixturesDir);
    const picks = pickFixtures(fixtures, hint.tasks || []);
    const done = [];
    for (let i = 0; i < (hint.tasks || []).length; i++) {
      const t = hint.tasks[i];
      put({ task: t.name, stage: 'writing', line: 'Writing with the strategist\'s answer (sample).' });
      onEvent({ type: 'progress', text: `${t.name}: writing` });
      await sleep(1200, signal);
      put({ task: t.name, stage: 'reviewing', line: 'Fresh readers on the draft (sample).' });
      await sleep(1200, signal);
      done.push(deliver(cwd, t, picks[i], put));
    }
    fs.writeFileSync(path.join(cwd, 'DONE.json'), JSON.stringify({ tasks: mergeDone(cwd, done) }, null, 2));
    return 'Sample answer handled.';
  },

  // hint: {target, current:{shot,line,overlay}, instruction}
  async regen(cfg, opts, hint, signal) {
    await sleep(2000, signal);
    const tag = ` (sample rewrite: ${hint.instruction || 'no instruction'})`;
    const c = hint.current || {};
    if (hint.target === 'insert') return JSON.stringify({ row: { shot: `Sample picture for the new line${tag}`, line: `This is a sample new line${tag}.`, overlay: '' } });
    if (hint.target === 'row') return JSON.stringify({ row: { shot: (c.shot || '') + tag, line: (c.line || '') + tag, overlay: c.overlay || '' } });
    const field = { line: 'line', visual: 'shot', overlay: 'overlay' }[hint.target] || 'line';
    return JSON.stringify({ [field]: (c[field] || '') + tag });
  },

  // hint: {suggestion, current:{shot,line,overlay}, instruction}
  async accept(cfg, opts, hint, signal) {
    await sleep(2000, signal);
    const s = hint.suggestion || {};
    const tag = ` (sample rewrite: ${hint.instruction})`;
    const field = s.field || 'line';
    const base = s.proposed || (hint.current || {})[field] || '';
    return JSON.stringify({ field, text: base + tag });
  },

  // hint: {titles:[…], rows:[…], depth}
  async review(cfg, { cwd }, hint, signal, onEvent) {
    const steps = ['Reading the brief and its five facts', 'Running the sweep', 'Premise and script reader', 'Rows reader', 'Hooks reader', 'The close: verify, rule, merge, rank', 'Writing the report'];
    const prog = path.join(cwd, 'PROGRESS.jsonl');
    for (const s of steps) {
      fs.appendFileSync(prog, JSON.stringify({ stage: 'review', line: `${s} (sample).` }) + '\n');
      onEvent({ type: 'progress', text: s });
      await sleep(1100, signal);
    }
    const dir = path.join(cfg.fixturesDir, 'reviews');
    const cands = [];
    for (const t of (hint.titles || []).filter(Boolean)) {
      cands.push(path.join(dir, `${path.basename(t)}.REVIEW.json`));
      const bd = path.join(cfg.fixturesDir, 'briefs', path.basename(t));
      if (fs.existsSync(bd)) for (const f of fs.readdirSync(bd).sort()) if (/^REVIEW.*\.json$/.test(f)) cands.push(path.join(bd, f));
    }
    const hit = cands.find((f) => fs.existsSync(f));
    if (hit) {
      fs.copyFileSync(hit, path.join(cwd, 'REVIEW.json'));
      const md = hit.replace(/\.json$/, '.md');
      fs.writeFileSync(path.join(cwd, 'REVIEW.md'), fs.existsSync(md) ? fs.readFileSync(md, 'utf8') : '# Review\n\n(sample: the fixture had no report)\n');
    } else {
      const made = madeUpReview(hint);
      fs.writeFileSync(path.join(cwd, 'REVIEW.json'), JSON.stringify(made, null, 2));
      fs.writeFileSync(path.join(cwd, 'REVIEW.md'), `# Review of ${made.brief} (sample)\n\n**Verdict:** ${made.verdict}. ${made.verdictWhy}\n\nThis is a made-up review from the fake engine.\n`);
    }
    fs.writeFileSync(path.join(cwd, 'REVIEW-notes.md'), '# Notes (sample)\n\nNothing was cut in this sample review.\n');
    return 'Sample review written.';
  },

  // hint: {} → the tasks the fake reads off any screenshot
  async intake(cfg, { cwd }, hint, signal) {
    await sleep(1500, signal);
    const all = fixtureBriefs(cfg.fixturesDir);
    const hasReview = (f) => fs.existsSync(path.join(cfg.fixturesDir, 'reviews', `${f.name}.REVIEW.json`)) || fs.readdirSync(path.dirname(f.content)).some((x) => /^REVIEW.*\.json$/.test(x));
    const ordered = [...all.filter(hasReview), ...all.filter((f) => !hasReview(f))];
    const fixtures = []; const formats = new Set();
    for (const f of ordered) if (fixtures.length < 4 && !formats.has(f.formatId)) { fixtures.push(f); formats.add(f.formatId); }
    for (const f of ordered) if (fixtures.length < 4 && !fixtures.includes(f)) fixtures.push(f);
    const PRODUCTS = { COMP: 'Compression', ACS: 'Ankle Compression', ES: 'EasyStretch' };
    const STYLE = { 'ai-drama': 'AI Lifestyle', 'ai-animation': 'AI Animation', 'ai-lifestyle': 'AI Lifestyle', editing: 'Editing', 'ai-song': 'AI Animation Song' };
    const tasks = fixtures.map((f) => {
      const code = f.name.split('_')[1];
      return {
        name: f.name, product: PRODUCTS[code] || code, angle: 'Evergreen (sample)', medium: f.formatId === 'ai-drama' ? 'Expanded' : 'Midform',
        adType: STYLE[f.formatId] || 'Editing', formatId: f.formatId, awareness: null,
        columns: { 'Task name': f.name, Product: PRODUCTS[code] || code, 'Ad style': STYLE[f.formatId] || 'Editing', Medium: f.formatId === 'ai-drama' ? 'Expanded' : 'Midform', Angle: 'Evergreen (sample)', Promo: '' },
      };
    });
    fs.writeFileSync(path.join(cwd, 'TASKS.json'), JSON.stringify({ tasks }, null, 2));
    return JSON.stringify({ tasks });
  },
};

const SAMPLE_LINES = {
  reference: (t) => `Transcribing and dissecting the reference for ${t.name} (sample).`,
  planning: () => 'Two plans written; decision sheet locked (sample).',
  writing: () => 'Builder written; check.py clean (sample).',
  reviewing: () => 'Three readers and the audit done; fixes applied (sample).',
};

function deliver(cwd, task, fx, put) {
  if (!fx) { put({ task: task.name, stage: 'failed', line: 'No sample brief to deliver.' }); return { task: task.name, status: 'failed' }; }
  const pipe = path.join(cwd, '.pipeline');
  for (const d of ['content', 'briefs', 'render']) fs.mkdirSync(path.join(pipe, d), { recursive: true });
  const content = path.join(pipe, 'content', `content-${fx.name}.json`);
  const doc = path.join(pipe, 'briefs', `${fx.name}.json`);
  fs.copyFileSync(fx.content, content); fs.copyFileSync(fx.doc, doc);
  const week = path.join(pipe, 'week.json');
  if (!fs.existsSync(week)) {
    if (fx.week) fs.copyFileSync(fx.week, week);
    else fs.writeFileSync(week, JSON.stringify({ briefs: { [fx.name]: { product: fx.name.split('_')[1], style: 'Editing', campaign: 'Evergreen' } } }, null, 2));
  }
  const rel = (p) => path.relative(cwd, p);
  const entry = { task: task.name, status: 'delivered', content: rel(content), doc: rel(doc), week: rel(week) };
  put({ ...entry, stage: 'delivered', line: `Delivered (sample brief ${fx.name}).` });
  return entry;
}

function mergeDone(cwd, done) {
  let prev = [];
  try { prev = JSON.parse(fs.readFileSync(path.join(cwd, 'DONE.json'), 'utf8')).tasks || []; } catch { /* first */ }
  const m = new Map(prev.map((t) => [t.task, t]));
  for (const t of done) m.set(t.task, t);
  return [...m.values()];
}

function madeUpReview(hint) {
  const rows = (hint.rows || []).filter((r) => r.line && r.line.split(/\s+/).length >= 4);
  const pick = (i) => rows[Math.min(rows.length - 1, i)];
  const firstWords = (s, n) => s.split(/\s+/).slice(0, n).join(' ');
  const sug = [];
  if (rows.length) {
    const a = pick(0);
    sug.push({ id: 's1', group: 'f1', rank: 2, source: 'new', kind: 'change-line', row: a.label, field: 'line', current: firstWords(a.line, 5), proposed: `${firstWords(a.line, 5)} (sample fix)`, title: 'Sample: the opening words could land harder', why: 'A made-up finding from the fake engine, to try Accept.' });
    const b = pick(2);
    sug.push({ id: 's2', group: 'f2', rank: 3, source: 'new', kind: 'instruction', row: b.label, field: 'line', current: firstWords(b.line, 4), instruction: 'Say the feature in plain words (sample).', title: 'Sample: plain words', why: 'A made-up instruction with no ready text, to try Accept with a note.' });
    const c = pick(3);
    sug.push({ id: 's3', group: 'f3', rank: 3, source: 'new', kind: 'change-visual', row: c.label, field: 'shot', current: firstWords(c.shot || c.label, 3), proposed: `${firstWords(c.shot || c.label, 3)} (sample picture fix)`, title: 'Sample: the picture', why: 'A made-up visual finding.' });
    sug.push({ id: 's4', group: 'f4', rank: 3, source: 'new', kind: 'add-row', row: pick(1).label, afterRow: pick(1).label, field: 'line', current: '', proposed: 'A sample added line that answers the reader.', instruction: 'Picture: a sample picture for the added line.', title: 'Sample: one line is missing', why: 'A made-up add-row finding.' });
  }
  return {
    brief: (hint.titles || [])[0] || 'brief', format: '', product: '', depth: hint.depth || 'default',
    verdict: 'Ready after the fixes below', verdictWhy: 'Sample review from the fake engine; the concept holds.',
    counts: { rank1: 0, rank2: 1, polish: sug.length - 1, toRule: 0, keptByRule: 0 },
    confirmBeforeBuild: [], suggestions: sug, toRule: [], keptByRule: [], holdsUp: ['The structure follows its reference (sample).'],
  };
}
