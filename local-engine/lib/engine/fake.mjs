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

  // hint: {suggestion, current:{shot,line,overlay}, instruction, warnings}. An added row answers the whole row
  // (the note goes in its on-screen text); a place outside the table answers the replacement words.
  async accept(cfg, opts, hint, signal) {
    await sleep(2000, signal);
    const s = hint.suggestion || {};
    const tag = ` (sample rewrite: ${hint.instruction})`;
    if (s.kind === 'add-row') {
      const c = s.cells && typeof s.cells === 'object' ? s.cells : {};
      const shot = c.shot || (hint.current || {}).shot || 'Sample picture for the added row.';
      return JSON.stringify({ row: { shot, line: c.line || '', overlay: `${c.overlay || ''}${tag}`.trim() } });
    }
    if (s.kind === 'change-place') return JSON.stringify({ text: `${s.proposed ?? s.current ?? ''}${tag}` });
    const field = s.field || 'line';
    const base = s.proposed || (hint.current || {})[field] || '';
    return JSON.stringify({ field, text: base + tag });
  },

  // "Apply it" on a card outside the table. hint: {suggestion, places:[{placeId, name, text}], rows, instruction,
  // warnings}. The sample: an instruction that starts "Add" adds an entry after the last entry of the list its
  // row names (Sets, Cast, …); quoted words found once in one place are replaced (by the proposed words, or with
  // " (sample fix)" added); anything else changes nothing and leaves a sentence for her. A note holding
  // "BAD-ANSWER" answers a place that is not in the brief (the helper must refuse it).
  async 'accept-place'(cfg, opts, hint, signal) {
    await sleep(600, signal);
    const s = hint.suggestion || {};
    const places = Array.isArray(hint.places) ? hint.places : [];
    const note = String(hint.instruction || '');
    if (note.includes('BAD-ANSWER')) return JSON.stringify({ changes: [{ placeId: 'nowhere[9]', current: 'x', value: 'y' }], adds: [], todo: '' });
    const ask = String(s.instruction || '');
    const head = String(s.row || '').split(/[,·]/)[0].trim().toLowerCase();
    const list = places.filter((p) => /\[\d+\]$/.test(p.placeId) && !p.placeId.startsWith('strategy') && p.name.toLowerCase().startsWith(head));
    if (/^add\b/i.test(ask) && list.length) {
      const value = ask.replace(/^add( to [^:]+)?:\s*/i, '').trim() || 'SAMPLE: an added entry.';
      return JSON.stringify({ changes: [], adds: [{ afterPlace: list[list.length - 1].placeId, value }], todo: '' });
    }
    const cur = String(s.current || '');
    const holding = cur ? places.filter((p) => p.text.split(cur).length === 2) : [];
    if (holding.length === 1) {
      const changes = [{ placeId: holding[0].placeId, current: cur, value: s.proposed || `${cur} (sample fix)` }];
      return JSON.stringify({ changes, adds: [], todo: /pattern|size/i.test(ask) ? 'Choose the pattern yourself (sample).' : '' });
    }
    return JSON.stringify({ changes: [], adds: [], todo: 'Nothing in the brief can say this yet: check it yourself (sample).' });
  },

  // A repair round, resumed in the review's session. hint: {round, problems:[{text, soft, suggestions}], sids}.
  // The sample can fix one thing only: a picture over the checker's word cap is cut back under it (a trailing
  // "(silent, N s)" kept). Any other problem is left as it was (as a run that could not fix it would).
  async 'review-repair'(cfg, { cwd }, hint, signal, onEvent) {
    const prog = path.join(cwd, 'PROGRESS.jsonl');
    fs.appendFileSync(prog, JSON.stringify({ stage: 'review', line: `Rewriting the suggestions the check flagged (sample, round ${hint.round}).` }) + '\n');
    onEvent({ type: 'progress', text: 'Rewriting flagged suggestions' });
    await sleep(800, signal);
    const rj = path.join(cwd, 'REVIEW.json');
    const review = JSON.parse(fs.readFileSync(rj, 'utf8'));
    const bySid = new Map();
    for (const p of hint.problems || []) for (const sid of p.suggestions || []) { if (!bySid.has(sid)) bySid.set(sid, []); bySid.get(sid).push(p); }
    let fixed = 0;
    for (const x of review.suggestions || []) {
      const probs = (bySid.get(x.id) || []).filter((p) => !p.soft);
      if (!probs.length) continue;
      const caps = probs.map((p) => (String(p.text).match(/picture over (\d+) words/) || [])[1]);
      if (caps.some((c) => !c)) continue; // a problem the sample cannot fix
      const cap = Math.min(...caps.map(Number));
      const cut = (shot) => {
        const tail = (String(shot).match(/\s*\(silent, [\d.]+ s\)\s*$/) || [''])[0];
        const words = String(shot).slice(0, String(shot).length - tail.length).split(/\s+/).filter(Boolean);
        return [...words.slice(0, Math.max(1, cap - 6 - tail.trim().split(/\s+/).filter(Boolean).length)), tail.trim()].filter(Boolean).join(' ');
      };
      if (x.cells && typeof x.cells.shot === 'string') { x.cells.shot = cut(x.cells.shot); if (x.field === 'shot') x.proposed = x.cells.shot; }
      else if (x.field === 'shot' && typeof x.proposed === 'string') x.proposed = cut(x.proposed);
      fixed++;
    }
    fs.writeFileSync(rj, JSON.stringify(review, null, 2));
    fs.appendFileSync(path.join(cwd, 'REVIEW.md'), `\n(sample repair round ${hint.round}: ${fixed} suggestion(s) rewritten)\n`);
    fs.appendFileSync(prog, JSON.stringify({ stage: 'review', line: `Rewrote ${fixed} suggestion(s) (sample).` }) + '\n');
    return `Rewrote ${fixed}, added 0, withdrew 0 (sample).`;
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
      const made = madeUpReview(hint, readPlaces(cwd));
      fs.writeFileSync(path.join(cwd, 'REVIEW.json'), JSON.stringify(made, null, 2));
      fs.writeFileSync(path.join(cwd, 'REVIEW.md'), `# Review of ${made.brief} (sample)\n\n**Verdict:** ${made.verdict}. ${made.verdictWhy}\n\nThis is a made-up review from the fake engine.\n`);
    }
    fs.writeFileSync(path.join(cwd, 'REVIEW-notes.md'), '# Notes (sample)\n\nNothing was cut in this sample review.\n');
    return 'Sample review written.';
  },

  // The supervisor after a writing run delivered. hint: {titles, rows, formatId, task}. Writes SUPERVISION.json
  // (invented sample text): one change marked apply (the engine applies it), one left as a card, the gates,
  // one thing the run missed and an entry for the record.
  async 'supervise-batch'(cfg, { cwd }, hint, signal, onEvent) {
    await superviseSteps(cwd, ['Reading the delivered brief and the run\'s files', 'Checking the four stops', 'The audit'], signal, onEvent);
    const pick = sampleRows(hint, readPlaces(cwd));
    const sug = [];
    const a = pick(0); const b = pick(2);
    if (a) sug.push({ id: 'sv1', group: 'sv-g1', rank: 2, source: 'supervisor', kind: 'change-line', row: a.label, field: 'line', current: a.line, proposed: `${a.line} (supervisor sample)`, title: 'Sample: a line the supervisor fixed', why: 'A made-up finding from the fake supervisor.', apply: true, rule: 'sample rule (made up)' });
    if (b && b.shot) sug.push({ id: 'sv2', group: 'sv-g2', rank: 3, source: 'supervisor', kind: 'change-visual', row: b.label, field: 'shot', current: b.shot, proposed: `${firstWords(b.shot, 3)} (supervisor sample picture)${b.shot.slice(b.shot.indexOf(firstWords(b.shot, 3)) + firstWords(b.shot, 3).length)}`, title: 'Sample: a picture for her to decide', why: 'A made-up judgment call: left for the strategist.', apply: false, rule: 'sample rule (made up)' });
    const sv = {
      verdict: 'Ready after the fixes below', verdictWhy: 'A sample supervision from the fake engine.',
      gates: ['A', 'B', 'C1', 'C2'].map((g) => ({ gate: g, present: g !== 'C2', obeyed: g !== 'C2', note: g === 'C2' ? 'Sample: this stop left no file.' : '' })),
      suggestions: sug, toRule: [], missed: [{ class: 'sample class', where: a ? a.label : 'the brief', stage: 'C2' }],
      recordEntry: { brief: (hint.titles || [])[0] || 'brief', date: '2026-01-01', batch: 'sample', format: hint.formatId || '', product: '' },
      notChecked: ['Sample: the fake supervisor reads nothing.'],
    };
    fs.writeFileSync(path.join(cwd, 'SUPERVISION.json'), JSON.stringify(sv, null, 2));
    fs.writeFileSync(path.join(cwd, 'SUPERVISION.md'), '# Supervision (sample)\n\nA made-up report from the fake engine.\n');
    return `${sv.verdict}: 1 change to apply, ${sug.length - 1} left (sample).`;
  },

  // The supervisor after a review. hint: {titles, rows, formatId}. Stamps every suggestion of REVIEW.json: the
  // first endorsed, the first other line change corrected, the next not recommended, the rest endorsed; and
  // adds one suggestion of its own.
  async 'supervise-review'(cfg, { cwd }, hint, signal, onEvent) {
    await superviseSteps(cwd, ['Reading the review and the check', 'Stamping each suggestion'], signal, onEvent);
    const review = JSON.parse(fs.readFileSync(path.join(cwd, 'REVIEW.json'), 'utf8'));
    const list = Array.isArray(review.suggestions) ? review.suggestions : [];
    const first = list[0];
    const fixable = list.find((x) => x !== first && x.kind === 'change-line' && typeof x.proposed === 'string' && x.proposed.includes('(sample fix)'));
    const notRec = list.find((x) => x !== first && x !== fixable);
    const stamps = list.map((x) => {
      if (x === fixable) return { id: x.id, stamp: 'corrected', proposed: x.proposed.replace('(sample fix)', '(supervisor wording)'), reason: 'Sample: better words for the same fix.' };
      if (x === notRec) return { id: x.id, stamp: 'not-recommended', reason: 'Sample: the supervisor does not recommend this one.' };
      return { id: x.id, stamp: 'endorsed', reason: 'Sample: the supervisor agrees.' };
    });
    const pick = sampleRows(hint, readPlaces(cwd));
    const taken = new Set(list.map((x) => x.row));
    let own = null;
    for (let i = 0; i < 8 && !own; i++) { const r = pick(6 + i); if (r && !taken.has(r.label)) own = r; }
    const suggestions = own ? [{ id: 'sv1', group: 'sv-g1', rank: 3, source: 'supervisor', kind: 'change-line', row: own.label, field: 'line', current: firstWords(own.line, 5), proposed: `${firstWords(own.line, 5)} (supervisor sample)`, title: 'Sample: what the review missed', why: 'A made-up finding from the fake supervisor.', rule: 'sample rule (made up)' }] : [];
    const sv = { verdict: 'The review holds, with one correction', verdictWhy: 'A sample supervision of the review from the fake engine.', gates: [], stamps, suggestions, toRule: [], missed: own ? [{ class: 'sample class', where: own.label, stage: 'the review' }] : [], notChecked: [] };
    fs.writeFileSync(path.join(cwd, 'SUPERVISION.json'), JSON.stringify(sv, null, 2));
    fs.writeFileSync(path.join(cwd, 'SUPERVISION.md'), '# Supervision of the review (sample)\n\nA made-up report from the fake engine.\n');
    return `${sv.verdict}: ${stamps.length} stamps (sample).`;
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

function readPlaces(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'PLACES.json'), 'utf8')).places || []; } catch { return []; }
}

async function superviseSteps(cwd, steps, signal, onEvent) {
  for (const st of steps) {
    fs.appendFileSync(path.join(cwd, 'PROGRESS.jsonl'), JSON.stringify({ stage: 'supervise', line: `${st} (sample).` }) + '\n');
    onEvent({ type: 'progress', text: st });
    await sleep(500, signal);
  }
}

const firstWords = (s, n) => String(s || '').split(/\s+/).slice(0, n).join(' ');

// Rows a sample may change safely: a spoken line of 4 to 15 words that no note quotes, with a short picture.
function sampleRows(hint, places = []) {
  const placeText = places.map((p) => p.text).join('\n');
  const wc = (s) => String(s || '').split(/\s+/).filter(Boolean).length;
  const all = (hint.rows || []).filter((r) => r.line && wc(r.line) >= 4);
  const calm = all.filter((r) => wc(r.line) <= 15 && wc(r.shot) <= 28 && !placeText.includes(firstWords(r.line.replace(/^[A-Z][A-Z .'-]*:\s*/, ''), 4)));
  const rows = calm.length >= 5 ? calm : all;
  return (i) => (rows.length ? rows[Math.min(rows.length - 1, i)] : null);
}

const DRAMA_LABEL = /^S\d+\s*·\s*\d+/;
const FILLER = (n) => Array.from({ length: n }, () => 'sample').join(' ');

// A made-up review on any brief (the fake's own sample text). For a drama brief it plays the case the repair
// round is for: an added row whose picture runs over the checker's cap (the repair cuts it back) and a change
// to a place outside the table. Two line changes share group f1 (a set). A deep review adds s6, a picture the
// sample repair cannot make safe: it stays marked after the last round.
function madeUpReview(hint, places = []) {
  const placeText = places.map((p) => p.text).join('\n');
  const firstWords = (s, n) => s.split(/\s+/).slice(0, n).join(' ');
  const wc = (s) => String(s || '').split(/\s+/).filter(Boolean).length;
  const all = (hint.rows || []).filter((r) => r.line && wc(r.line) >= 4);
  // Lines that no note quotes, short enough to take two more words, with a short picture.
  const calm = all.filter((r) => wc(r.line) <= 15 && wc(r.shot) <= 28 && !placeText.includes(firstWords(r.line.replace(/^[A-Z][A-Z .'-]*:\s*/, ''), 4)));
  const rows = calm.length >= 5 ? calm : all;
  const pick = (i) => rows[Math.min(rows.length - 1, i)];
  const drama = (hint.rows || []).some((r) => DRAMA_LABEL.test(r.label || ''));
  const sug = [];
  if (rows.length) {
    const why = 'A made-up finding from the fake engine.';
    const a = pick(0); const a2 = pick(4);
    sug.push({ id: 's1', group: 'f1', rank: 2, source: 'new', kind: 'change-line', row: a.label, field: 'line', current: firstWords(a.line, 5), proposed: `${firstWords(a.line, 5)} (sample fix)`, title: 'Sample: the opening words could land harder', why: `${why} To try Accept.` });
    if (a2 !== a) sug.push({ id: 's1b', group: 'f1', rank: 2, source: 'new', kind: 'change-line', row: a2.label, field: 'line', current: firstWords(a2.line, 5), proposed: `${firstWords(a2.line, 5)} (sample fix)`, title: 'Sample: the opening words could land harder', why: `${why} The second of a set.` });
    const b = pick(2);
    sug.push({ id: 's2', group: 'f2', rank: 3, source: 'new', kind: 'instruction', row: b.label, field: 'line', current: firstWords(b.line, 4), instruction: 'Say the feature in plain words (sample).', title: 'Sample: plain words', why: `${why} No ready text: Accept with a note.` });
    const c = pick(3);
    const cs = c.shot || c.label; const head3 = firstWords(cs, 3);
    sug.push({ id: 's3', group: 'f3', rank: 3, source: 'new', kind: 'change-visual', row: c.label, field: 'shot', current: cs, proposed: `${head3} (sample picture fix)${cs.slice(cs.indexOf(head3) + head3.length)}`, title: 'Sample: the picture', why });
    const d = pick(1);
    const shot = drama ? `AI sample picture of the same room, held still, ${FILLER(40)} (silent, 2 s)` : (d.shot || 'Sample picture for the added row.');
    sug.push({ id: 's4', group: 'f4', rank: 3, source: 'new', kind: 'add-row', row: d.label, afterRow: d.label, field: 'shot', current: '', proposed: shot, cells: { shot, line: '', overlay: '' }, title: 'Sample: one beat is missing', why: `${why} A whole new row.` });
    const quiet = places.filter((p) => wc(p.text) >= 4 && !/["“”‘’]/.test(p.text));
    const pl = (quiet.length ? quiet : places.filter((p) => wc(p.text) >= 4)).find((p) => p.text.split(firstWords(p.text, 3)).length === 2);
    if (pl) {
      const cur = firstWords(pl.text, 3);
      sug.push({ id: 's5', group: 'f5', rank: 3, source: 'new', kind: 'change-place', place: pl.placeId, row: pl.name, current: cur, proposed: `${cur} (sample)`, title: 'Sample: a note outside the table', why: `${why} A place outside the script table.` });
    }
    if (hint.depth === 'deep') {
      const e = pick(5);
      sug.push({ id: 's6', group: 'f6', rank: 3, source: 'new', kind: 'change-visual', row: e.label, field: 'shot', current: e.shot, proposed: `Sample picture with no tag, ${FILLER(40)}`, title: 'Sample: a picture the check holds back', why: `${why} The sample repair cannot make it safe.` });
    }
  }
  return {
    brief: (hint.titles || [])[0] || 'brief', format: '', product: '', depth: hint.depth || 'default',
    verdict: 'Ready after the fixes below', verdictWhy: 'Sample review from the fake engine; the concept holds.',
    counts: { rank1: 0, rank2: sug.filter((x) => x.rank === 2).length, polish: sug.filter((x) => x.rank === 3).length, toRule: 0, keptByRule: 0 },
    confirmBeforeBuild: [], suggestions: sug, toRule: [], keptByRule: [], holdsUp: ['The structure follows its reference (sample).'],
    gate: { checkerRun: true, problemsBefore: 0, problemsAfter: 0, groupsComplete: true, withdrawn: [] },
  };
}
