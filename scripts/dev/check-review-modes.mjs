#!/usr/bin/env node
/**
 * Checks what she can do with each review suggestion and how the review's
 * new marks read (src/next/editor/editorFormat.ts, reviewView.ts), plus the
 * sample stand-in engine (src/next/editor/sampleBrief.ts) that the dev page
 * uses with ?sample=1:
 * - suggestionMode for the new kinds: an added row goes in as written only
 *   with its picture (cells.shot); a change to a place outside the table
 *   (change-place) can be accepted with no row; a suggestion whose check
 *   found it would add a problem (check.ok false) is advice, with
 *   "Apply anyway" when it could otherwise go in as written;
 * - where change-place cards sit (with the header) and the order a set
 *   applies them in;
 * - the supervisor's stamps: the words, the fold of "not recommended", the
 *   filter that hides them;
 * - the check line and the stops line in plain words (never "regress");
 * - the stand-in: one card of each new kind and state; an accept the engine
 *   refuses (would_regress, with the list) and the same accept with
 *   override; a set accepted in one undo step; the supervisor's record;
 * - Part 6 (2026-12-15): every suggestion kind, in every state and mode,
 *   offers an action that carries it out (cardActions: never Dismiss alone
 *   on an open card); cards outside the table "Apply it" through the engine,
 *   one that finds nothing to change keeps its sentence with Mark as done;
 *   "Accept the set" carries out the outside members after the ready ones.
 * No test runner: it bundles those files with the esbuild that Vite already
 * installs, imports the bundle and asserts. Exits 1 on the first failure.
 *
 *   PATH="$HOME/local/node/bin:$PATH" node scripts/dev/check-review-modes.mjs
 */

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = mkdtempSync(join(tmpdir(), 'review-modes-check-'));
const out = join(dir, 'bundle.mjs');
let passed = 0;
const check = async (name, fn) => {
  await fn();
  passed += 1;
  console.log(`ok  ${name}`);
};

try {
  await build({
    stdin: {
      contents: [
        "export * from './src/next/editor/editorFormat.ts';",
        "export * from './src/next/editor/reviewView.ts';",
        "export * from './src/next/editor/sampleBrief.ts';",
        "export * from './src/next/engine/engineErrors.ts';",
        "export { setEditorStandIn } from './src/next/editor/editorClient.ts';",
        "export { loadBrief } from './src/next/editor/briefStore.ts';",
        "export { loadReview, getReviewState, acceptSet as storeAcceptSet } from './src/next/editor/reviewStore.ts';",
      ].join('\n'),
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    define: { 'import.meta.env.DEV': 'false' },
    outfile: out,
    logLevel: 'error',
  });
  const m = await import(pathToFileURL(out).href);

  // ─── A small brief ────────────────────────────────────────────────────────
  const row = (id, label, line = '') => ({ id, label, kind: 'beat', shot: 'AI wide', line, overlay: '' });
  const brief = {
    id: 'b',
    name: 'b',
    formatId: 'ai-drama',
    product: '',
    rows: [row('r1', 'S01 · 01', 'MAY: One.'), row('r2', 'S01 · 02', 'MAY: Two.'), row('r3', 'S01 · 03', 'MAY: Three.')],
    script: [],
    facts: { words: 0, runtime: 0 },
    warnings: [],
    canUndo: false,
  };
  const rows = new Map(brief.rows.map((r) => [r.id, r]));
  const sug = (id, kind, extra = {}) => ({
    id,
    group: '',
    rank: 2,
    source: 'new',
    kind,
    rowId: null,
    current: '',
    why: '',
    state: 'open',
    applicable: true,
    ...extra,
  });
  const mode = (s) => m.suggestionMode(s, rows);
  const BAD = { ok: false, warnings: ['S01 · 02: the line is longer than its picture holds.'] };

  // ─── Added rows ───────────────────────────────────────────────────────────
  await check('an added row with its picture goes in as written', () =>
    assert.equal(mode(sug('a', 'add-row', { afterRowId: 'r1', proposed: 'MAY: New.', cells: { shot: 'AI close', line: 'MAY: New.', overlay: '' } })), 'accept'));
  await check('an added row with words only is written by the engine', () =>
    assert.equal(mode(sug('a', 'add-row', { afterRowId: 'r1', proposed: 'MAY: New.' })), 'write'));
  await check('an added row whose picture is blank is written by the engine', () =>
    assert.equal(mode(sug('a', 'add-row', { afterRowId: 'r1', proposed: 'MAY: New.', cells: { shot: '  ', line: 'MAY: New.', overlay: '' } })), 'write'));
  await check('an added row the engine could not place is written, not accepted', () =>
    assert.equal(mode(sug('a', 'add-row', { afterRowId: 'r1', applicable: false, cells: { shot: 'AI close', line: 'x', overlay: '' } })), 'write'));
  await check('an added row that would add a problem is advice', () =>
    assert.equal(mode(sug('a', 'add-row', { afterRowId: 'r1', cells: { shot: 'AI close', line: 'x', overlay: '' }, check: BAD })), 'advice'));
  await check('addRowCells gives the whole row only with a picture', () => {
    assert.deepEqual(m.addRowCells(sug('a', 'add-row', { cells: { shot: 'AI close', line: 'x' } })), { shot: 'AI close', line: 'x', overlay: '' });
    assert.equal(m.addRowCells(sug('a', 'add-row', { cells: { shot: '', line: 'x', overlay: '' } })), null);
    assert.equal(m.addRowCells(sug('a', 'change-line', { cells: { shot: 'AI', line: 'x', overlay: '' } })), null);
  });

  // ─── Places outside the table ─────────────────────────────────────────────
  const place = (extra = {}) => sug('p', 'change-place', { placeId: 'editor_note', row: 'Editor note', current: 'old words', proposed: 'new words', ...extra });
  await check('a change to a named place is accepted with no row', () => {
    assert.equal(m.suggestionAnchor(place()), null);
    assert.equal(mode(place()), 'accept');
  });
  await check('a change-place with no place id is outside', () => assert.equal(mode(place({ placeId: undefined })), 'outside'));
  await check('a change-place the engine could not find is advice', () => assert.equal(mode(place({ applicable: false })), 'advice'));
  await check('a change-place with no words is written by the engine', () => assert.equal(mode(place({ proposed: null })), 'write'));
  await check('a change-place that would add a problem is advice', () => assert.equal(mode(place({ check: BAD })), 'advice'));
  await check('a change-place keeps its row anchor out even if one is sent', () => assert.equal(m.suggestionAnchor(place({ rowId: 'r1' })), null));

  // ─── The check ────────────────────────────────────────────────────────────
  const line = (extra = {}) => sug('l', 'change-line', { rowId: 'r2', current: 'Two.', proposed: 'MAY: Two, longer.', ...extra });
  await check('a change the check holds back is advice, with Apply anyway', () => {
    assert.equal(mode(line({ check: BAD })), 'advice');
    assert.equal(m.wouldAddProblem(line({ check: BAD })), true);
    assert.equal(m.canApplyAnyway(line({ check: BAD }), rows), true);
  });
  await check('a check that passed changes nothing', () => {
    assert.equal(mode(line({ check: { ok: true, warnings: [] } })), 'accept');
    assert.equal(m.canApplyAnyway(line({ check: { ok: true, warnings: [] } }), rows), false);
  });
  await check('no Apply anyway when the words are gone as well', () =>
    assert.equal(m.canApplyAnyway(line({ current: 'Gone.', check: BAD }), rows), false));
  await check('no Apply anyway on a card already decided', () =>
    assert.equal(m.canApplyAnyway(line({ check: BAD, state: 'dismissed' }), rows), false));
  await check('a removal the check holds back is advice', () =>
    assert.equal(mode(sug('r', 'remove-row', { rowId: 'r3', check: BAD })), 'advice'));

  // ─── Where they sit, sets, the fold ───────────────────────────────────────
  const list = [
    line({ id: 'l1', group: 'g1' }),
    place({ id: 'p1', group: 'g1' }),
    place({ id: 'p2', group: 'g2', placeId: 'bullets[0]', row: 'Before you export', supervisor: { stamp: 'not-recommended', reason: 'Said twice.' } }),
    sug('n', 'change-line', { rowId: 'r3', current: 'Three.', proposed: 'MAY: Tres.', supervisor: { stamp: 'endorsed', reason: '' } }),
  ];
  const all = { rank: 'all', openOnly: false };
  const placed = m.placeSuggestions(brief, list, all);
  await check('change-place cards sit with the header', () =>
    assert.deepEqual(placed.outside.map((p) => p.s.id), ['p1', 'p2']));
  await check('a set names a place by its own name', () =>
    assert.deepEqual(placed.sets.get('g:g1').names, ['Editor note', 'S01 · 02']));
  await check('a set with a place counts both as acceptable', () => assert.equal(placed.sets.get('g:g1').acceptable, 2));
  await check('a set applies a place change with the word changes, first', () =>
    assert.deepEqual(m.setApplyOrder(brief, placed.sets.get('g:g1').members).map((s) => s.id), ['p1', 'l1']));
  await check('open suggestions the supervisor does not recommend are counted', () => assert.equal(placed.notRecommended, 1));
  await check('they fold by default; decided ones do not count', () => {
    assert.equal(m.foldedByDefault(list[2]), true);
    assert.equal(m.foldedByDefault(list[3]), false);
    assert.equal(m.foldedByDefault({ ...list[2], state: 'dismissed' }), false);
  });
  await check('the filter can hide them', () => {
    const p = m.placeSuggestions(brief, list, { ...all, hideNotRecommended: true });
    assert.deepEqual(p.outside.map((x) => x.s.id), ['p1']);
    assert.equal(p.shown, 3);
    assert.equal(p.notRecommended, 1, 'still counted, so the switch stays on screen');
  });

  // ─── Words on screen ──────────────────────────────────────────────────────
  await check('the new kind and the supervisor have plain labels', () => {
    assert.ok(m.KIND_WORDS['change-place']);
    assert.equal(m.sourceWords('supervisor'), 'From the supervisor');
    assert.deepEqual(Object.keys(m.STAMP_WORDS).sort(), ['corrected', 'endorsed', 'not-recommended']);
  });
  await check('the check line in plain words', () => {
    // The trial applies every open suggestion (not only the recommended ones): the words say "every suggestion".
    assert.equal(m.checkWords({ checked: true, newCount: 0, fixedCount: 0, rounds: 0 }), 'Accepting every suggestion adds nothing new.');
    assert.equal(
      m.checkWords({ checked: true, newCount: 0, fixedCount: 3, rounds: 1 }),
      'Accepting every suggestion adds nothing new and fixes 3 problems. The review corrected its own suggestions first (1 round).',
    );
    assert.match(m.checkWords({ checked: true, newCount: 2, fixedCount: 0, rounds: 2 }), /would add 2 problems/, 'an older review: every new finding is a problem');
    // Only things to look at: never told as problems (no card would show them as problems).
    assert.equal(
      m.checkWords({ checked: true, newCount: 2, hardCount: 0, softCount: 2, fixedCount: 0, rounds: 0 }),
      'Accepting every suggestion adds no new problem; 2 things are worth a look on the cards.',
    );
    assert.equal(
      m.checkWords({ checked: true, newCount: 3, hardCount: 1, softCount: 2, fixedCount: 0, rounds: 0 }),
      'Accepting every suggestion would add 1 problem and 2 things to look at; the cards concerned say which.',
    );
    assert.doesNotMatch(m.checkWords({ checked: true, newCount: 1, fixedCount: 0, rounds: 0 }), /recommended/);
    assert.match(m.checkWords({ checked: false, newCount: 0, fixedCount: 0, rounds: 0 }), /could not check/, 'a check that could not run is never a pass');
  });
  await check('the stops line only when a stop was skipped or not obeyed', () => {
    const ok = (gate) => ({ gate, present: true, obeyed: true, note: '' });
    assert.equal(m.gateWords([ok('A'), ok('B'), ok('C1'), ok('C2')]), null);
    assert.equal(m.gateWords([]), null);
    assert.equal(
      m.gateWords([ok('A'), { gate: 'C1', present: false, obeyed: false, note: '' }, { gate: 'B', present: true, obeyed: false, note: '' }]),
      "The writing run did not stop for the supervisor after the readers, and did not follow the supervisor's ruling after the plans.",
    );
  });
  await check('no screen word says "regress", and no dash is used as punctuation in the new words', () => {
    const words = [
      ...Object.values(m.KIND_WORDS),
      ...Object.values(m.STAMP_WORDS),
      m.DEFAULT_MESSAGES.would_regress,
      m.checkWords({ checked: true, newCount: 2, fixedCount: 1, rounds: 1 }),
      m.gateWords([{ gate: 'A', present: false, obeyed: false, note: '' }]),
    ];
    for (const w of words) {
      assert.doesNotMatch(w, /regress/i, w);
      assert.doesNotMatch(w, / [—–-] /, w);
    }
    for (const f of ['src/next/editor/ui/SuggestionCard.tsx', 'src/next/editor/ui/ReviewHeader.tsx', 'src/next/editor/BriefEditor.tsx']) {
      assert.doesNotMatch(readFileSync(join(root, f), 'utf8'), /regress/i, f);
    }
  });

  // ─── The sample stand-in ──────────────────────────────────────────────────
  const client = m.createSampleClient();
  const review = await client.getReview(m.SAMPLE_REVIEW_ID);
  const sb = await client.getBrief(m.SAMPLE_BRIEF_ID);
  const srows = new Map(sb.rows.map((r) => [r.id, r]));
  const byId = (id) => review.suggestions.find((s) => s.id === id);
  await check('the sample brief names its supervision record', () => assert.equal(sb.supervisionId, m.SAMPLE_SUPERVISION_ID));
  await check('the sample has one card of each new kind and state', () => {
    const ss = review.suggestions;
    assert.ok(ss.some((s) => s.kind === 'add-row' && m.suggestionMode(s, srows) === 'accept' && s.cells?.shot), 'a whole added row');
    assert.ok(ss.some((s) => s.kind === 'change-place' && m.suggestionMode(s, srows) === 'accept'), 'a change-place');
    assert.ok(ss.some((s) => m.wouldAddProblem(s) && m.canApplyAnyway(s, srows)), 'one the check holds back');
    for (const stamp of ['endorsed', 'corrected', 'not-recommended']) assert.ok(ss.some((s) => s.supervisor?.stamp === stamp), stamp);
    assert.ok(ss.some((s) => s.supervisor?.stamp === 'corrected' && s.reviewProposed), 'a corrected one keeps the review words');
    assert.ok(ss.some((s) => s.herWords), 'her words');
    assert.ok(ss.some((s) => s.source === 'supervisor' && s.rule), "the supervisor's own");
    const p = m.placeSuggestions(sb, ss, all);
    assert.ok([...p.sets.values()].some((x) => x.acceptable >= 2), 'a set to accept');
    assert.equal(review.by, 'review');
    assert.equal(review.check.checked, true);
    assert.ok(review.supervisor.verdict);
  });
  await check('the supervision record is review-shaped, by the supervisor, with its changes and a skipped stop', async () => {
    const sv = await client.getReview(m.SAMPLE_SUPERVISION_ID);
    assert.equal(sv.by, 'supervisor');
    assert.ok(sv.changedBeforeDelivery.length > 0);
    assert.ok(m.gateWords(sv.supervisor.gates));
  });
  await check('an accept that would add a problem is refused with the list, and the brief does not move', async () => {
    const before = (await client.getBrief(m.SAMPLE_BRIEF_ID)).version;
    let err = null;
    try {
      await client.resolveSuggestion(m.SAMPLE_REVIEW_ID, 's9', { action: 'accept' });
    } catch (e) {
      err = e;
    }
    assert.ok(err, 'refused');
    assert.equal(err.code, 'would_regress');
    assert.equal(err.status, 409);
    assert.ok(m.regressProblems(err).length > 0);
    assert.equal((await client.getBrief(m.SAMPLE_BRIEF_ID)).version, before);
  });
  await check('Apply anyway sends override and the change goes in', async () => {
    const out = await client.resolveSuggestion(m.SAMPLE_REVIEW_ID, 's9', { action: 'accept', override: true });
    assert.equal(out.suggestion.state, 'accepted');
    assert.match(out.brief.rows.find((r) => r.id === 'r14').line, /Saturday market/);
  });
  await check('one the check held back is refused too, until override', async () => {
    await assert.rejects(client.resolveSuggestion(m.SAMPLE_REVIEW_ID, 's8', { action: 'accept' }), (e) => e.code === 'would_regress');
    const out = await client.resolveSuggestion(m.SAMPLE_REVIEW_ID, 's8', { action: 'accept', override: true });
    assert.equal(out.suggestion.state, 'accepted');
  });
  await check('a whole added row goes in with its three cells', async () => {
    const out = await client.resolveSuggestion(m.SAMPLE_REVIEW_ID, 's4', { action: 'accept' });
    const added = out.brief.rows.find((r) => r.id === out.changed[0]);
    assert.equal(added.shot, byId('s4').cells.shot);
    assert.equal(added.line, byId('s4').cells.line);
  });
  await check('a set is accepted in one call and one undo step', async () => {
    const before = (await client.getBrief(m.SAMPLE_BRIEF_ID)).version;
    const out = await client.acceptSuggestionSet(m.SAMPLE_REVIEW_ID, 'f7', { action: 'accept' });
    assert.deepEqual(out.suggestions.map((s) => [s.id, s.state]).sort(), [['s10', 'accepted'], ['s7', 'accepted']]);
    assert.equal(out.brief.version, before + 1);
    const again = await client.getReview(m.SAMPLE_REVIEW_ID);
    assert.ok(again.suggestions.filter((s) => s.group === 'f7').every((s) => s.state === 'accepted'));
    // Undo takes the whole set back in one step; the words outside the table come back.
    const undone = await client.applyOp(m.SAMPLE_BRIEF_ID, { op: 'undo' });
    assert.equal(undone.version, before + 2);
    // The cards that step applied are open again, as in the engine.
    const reopened = await client.getReview(m.SAMPLE_REVIEW_ID);
    assert.ok(reopened.suggestions.filter((s) => s.group === 'f7').every((s) => s.state === 'open'));
  });
  await check('"Accept the set" on an engine older than the page (no set call) falls back to one by one', async () => {
    const fresh = m.createSampleClient();
    const one = [];
    m.setEditorStandIn({
      ...fresh,
      acceptSuggestionSet: async () => {
        throw new m.EngineError('not_found', 'No such call.', 404);
      },
      resolveSuggestion: (rid, sid, body, signal) => {
        one.push([sid, body.action]);
        return fresh.resolveSuggestion(rid, sid, body, signal);
      },
    });
    await m.loadBrief(m.SAMPLE_BRIEF_ID, true);
    await m.loadReview(m.SAMPLE_REVIEW_ID, true);
    const s7 = m.getReviewState(m.SAMPLE_REVIEW_ID).review.suggestions.find((s) => s.id === 's7');
    const r = await m.storeAcceptSet(m.SAMPLE_REVIEW_ID, s7);
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(one.map((x) => x[0]).sort(), ['s10', 's7']);
    assert.ok(one.every((x) => x[1] === 'accept'));
    m.setEditorStandIn(null);
  });

  // ─── Part 6: no open card is left with Dismiss alone ──────────────────────
  await check('every kind, in every state and mode, has an action that carries it out (never Dismiss alone)', () => {
    const kinds = ['change-line', 'change-visual', 'change-overlay', 'add-row', 'remove-row', 'change-place', 'instruction'];
    const states = ['open', 'accepted', 'dismissed', 'done'];
    const variants = [
      {},
      { rowId: 'r2', afterRowId: 'r2', placeId: 'editor_note', current: 'Two.', proposed: 'MAY: Two, again.' },
      { rowId: 'r2', current: 'Gone.', proposed: 'x' },
      { rowId: 'gone', afterRowId: 'gone', current: 'x', proposed: 'y' },
      { rowId: null, afterRowId: null, placeId: undefined, row: 'Sets', applicable: false, instruction: 'Add a set.' },
      { rowId: 'r2', afterRowId: 'r1', placeId: 'editor_note', current: 'Two.', proposed: null, cells: { shot: 'AI close', line: 'x', overlay: '' } },
      { rowId: 'r2', afterRowId: 'r1', placeId: 'editor_note', current: 'Two.', proposed: 'MAY: Two, again.', cells: { shot: 'AI close', line: 'x', overlay: '' }, check: BAD },
      { rowId: 'r2', current: 'Two.', proposed: 'x', applicable: false },
      { rowId: null, row: 'Socks', nothingToChange: true, todo: 'Choose the pattern yourself.' },
      { rowId: 'r2', current: 'Two.', proposed: 'x', herWords: true, supervisor: { stamp: 'not-recommended', reason: 'r' } },
    ];
    let n = 0;
    for (const kind of kinds) for (const state of states) for (const v of variants) for (const refused of [false, true]) {
      const s = sug('x', kind, { ...v, state });
      const md = mode(s);
      const acts = m.cardActions(s, md, { refused, anyway: refused || m.canApplyAnyway(s, rows) });
      const where = `${kind} ${state} ${md} ${JSON.stringify(v).slice(0, 80)} refused=${refused}: ${acts.join(', ')}`;
      if (state === 'open') {
        assert.ok(acts.some((a) => a !== 'dismiss'), `only Dismiss: ${where}`);
        assert.ok(acts.includes('dismiss'), `no Dismiss: ${where}`);
        if (md === 'outside' && !v.nothingToChange) assert.ok(acts.includes('apply') || acts.includes('apply-anyway'), `an outside card without Apply it: ${where}`);
        // nothing to change: Mark as done, and her note can still tell the engine what to change (never stuck)
        if (v.nothingToChange) assert.deepEqual(acts, ['mark-done', 'apply-note', 'dismiss'], where);
      } else if (state === 'accepted') assert.deepEqual(acts, [], where);
      else assert.deepEqual(acts, ['reopen'], where);
      n += 1;
    }
    return n;
  });
  await check('an instruction with no row is outside, and Apply it carries it out', () => {
    const s = sug('i', 'instruction', { row: 'Cast', instruction: 'Add a cast member.', applicable: false });
    assert.equal(mode(s), 'outside');
    assert.deepEqual(m.cardActions(s, 'outside'), ['apply', 'apply-note', 'dismiss']);
    assert.ok(m.DEFAULT_MESSAGES.nothing_to_change);
  });
  await check('the sample: a set with a ready row and an outside card counts both', async () => {
    const c = m.createSampleClient();
    const rv = await c.getReview(m.SAMPLE_REVIEW_ID);
    const b = await c.getBrief(m.SAMPLE_BRIEF_ID);
    const set = m.placeSuggestions(b, rv.suggestions, all).sets.get('g:f4');
    assert.equal(set.acceptable, 1);
    assert.equal(set.engine, 1);
    const p = m.placeSuggestions(b, rv.suggestions, all);
    for (const id of ['s11', 's12', 's13']) assert.ok(p.outside.some((x) => x.s.id === id && x.mode === 'outside'), `${id} is not outside`);
  });
  await check('the sample: Apply it on outside cards (a new cast entry, words in a set); nothing to change keeps its sentence; Mark as done and Bring it back', async () => {
    const c = m.createSampleClient();
    const v0 = (await c.getBrief(m.SAMPLE_BRIEF_ID)).version;
    const a = await c.resolveSuggestion(m.SAMPLE_REVIEW_ID, 's13', { action: 'accept' });
    assert.equal(a.suggestion.state, 'accepted');
    assert.equal(a.brief.version, v0 + 1, 'one undo step');
    const cast = await c.resolveSuggestion(m.SAMPLE_REVIEW_ID, 's11', { action: 'accept' });
    assert.equal(cast.suggestion.state, 'accepted');
    assert.equal(cast.brief.version, v0 + 2, 'one undo step');
    const undone = await c.applyOp(m.SAMPLE_BRIEF_ID, { op: 'undo' });
    assert.equal((await c.getReview(m.SAMPLE_REVIEW_ID)).suggestions.find((s) => s.id === 's11').state, 'open', 'the undo did not reopen it');
    assert.ok(undone.version > cast.brief.version);
    await assert.rejects(c.resolveSuggestion(m.SAMPLE_REVIEW_ID, 's12', { action: 'accept' }), (e) => e.code === 'nothing_to_change' && e.status === 409 && /pattern/.test(e.message));
    const s12 = (await c.getReview(m.SAMPLE_REVIEW_ID)).suggestions.find((s) => s.id === 's12');
    assert.equal(s12.state, 'open');
    assert.ok(s12.nothingToChange && s12.todo);
    assert.deepEqual(m.cardActions(s12, 'outside'), ['mark-done', 'apply-note', 'dismiss']);
    const vNow = (await c.getBrief(m.SAMPLE_BRIEF_ID)).version;
    await assert.rejects(c.resolveSuggestion(m.SAMPLE_REVIEW_ID, 's12', { action: 'accept' }), (e) => e.code === 'nothing_to_change');
    assert.equal((await c.getBrief(m.SAMPLE_BRIEF_ID)).version, vNow, 'nothing to change moved the brief');
    const d = await c.resolveSuggestion(m.SAMPLE_REVIEW_ID, 's12', { action: 'done' });
    assert.equal(d.suggestion.state, 'done');
    assert.deepEqual(m.cardActions(d.suggestion, 'outside'), ['reopen']);
    const placed = m.placeSuggestions(await c.getBrief(m.SAMPLE_BRIEF_ID), (await c.getReview(m.SAMPLE_REVIEW_ID)).suggestions, all);
    const open0 = placed.open;
    const back = await c.resolveSuggestion(m.SAMPLE_REVIEW_ID, 's12', { action: 'reopen' });
    assert.equal(back.suggestion.state, 'open');
    const placed2 = m.placeSuggestions(await c.getBrief(m.SAMPLE_BRIEF_ID), (await c.getReview(m.SAMPLE_REVIEW_ID)).suggestions, all);
    assert.equal(placed2.open, open0 + 1, 'done is counted as handled');
  });
  await check('"Accept the set" carries out the ready member in one step, then the outside one with Apply it', async () => {
    const fresh = m.createSampleClient();
    const calls = [];
    m.setEditorStandIn({
      ...fresh,
      acceptSuggestionSet: (rid, group, body, signal) => {
        calls.push(['set', group]);
        return fresh.acceptSuggestionSet(rid, group, body, signal);
      },
      resolveSuggestion: (rid, sid, body, signal) => {
        calls.push([sid, body.action]);
        return fresh.resolveSuggestion(rid, sid, body, signal);
      },
    });
    await m.loadBrief(m.SAMPLE_BRIEF_ID, true);
    await m.loadReview(m.SAMPLE_REVIEW_ID, true);
    const s4 = m.getReviewState(m.SAMPLE_REVIEW_ID).review.suggestions.find((s) => s.id === 's4');
    const r = await m.storeAcceptSet(m.SAMPLE_REVIEW_ID, s4);
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(calls, [['set', 'f4'], ['s11', 'accept']]);
    const after = await fresh.getReview(m.SAMPLE_REVIEW_ID);
    assert.ok(after.suggestions.filter((s) => s.group === 'f4').every((s) => s.state === 'accepted'));
    m.setEditorStandIn(null);
  });

  console.log(`\nAll ${passed} checks passed.`);
} catch (err) {
  console.error(`\nFAILED after ${passed} checks:`, err?.message ?? err);
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
