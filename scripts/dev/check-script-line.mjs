#!/usr/bin/env node
/**
 * Checks two pure editor helpers:
 * - joinScriptLine (src/next/editor/scriptLine.ts): what a box on the written
 *   script saves. A drama's box holds only the words; the row's speaker must
 *   stay in front of them.
 * - the review's sets (src/next/editor/reviewView.ts): which suggestions form
 *   a set, how it is named on a card, and the order "Accept the set" applies
 *   them in (word changes first, then rows added and removed from the bottom
 *   up, found by row id).
 * No test runner: it bundles those files with the esbuild that Vite already
 * installs, imports the bundle and asserts. Exits 1 on the first failure.
 *
 *   PATH="$HOME/local/node/bin:$PATH" node scripts/dev/check-script-line.mjs
 */

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = mkdtempSync(join(tmpdir(), 'script-line-check-'));
const out = join(dir, 'bundle.mjs');
let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok  ${name}`);
};

try {
  await build({
    stdin: {
      contents: ["export * from './src/next/editor/scriptLine.ts';", "export * from './src/next/editor/reviewView.ts';"].join('\n'),
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'error',
  });
  const m = await import(pathToFileURL(out).href);
  const { joinScriptLine, scriptBoxText, placeSuggestions, setApplyOrder } = m;

  // ─── joinScriptLine ───────────────────────────────────────────────────────
  const LENA = 'LENA: Oh my goodness!';
  check('the box holds only the words', () => assert.equal(scriptBoxText(LENA), 'Oh my goodness!'));
  check('plain words keep the speaker (the live fault)', () =>
    assert.equal(joinScriptLine(LENA, 'Oh my goodness, up front!'), 'LENA: Oh my goodness, up front!'));
  check('a colon inside a sentence is words, not a speaker', () =>
    assert.equal(joinScriptLine(LENA, "Listen: it's my socks."), "LENA: Listen: it's my socks."));
  check('a colon later in a sentence that starts in capitals', () =>
    assert.equal(joinScriptLine(LENA, 'I said one thing: no.'), 'LENA: I said one thing: no.'));
  check('her own NAME: in capitals replaces the speaker', () =>
    assert.equal(joinScriptLine(LENA, 'DIANE: Oh my goodness!'), 'DIANE: Oh my goodness!'));
  check('a two-word name with a direction replaces the speaker', () =>
    assert.equal(joinScriptLine(LENA, 'MRS. HALE (V.O.): Here.'), 'MRS. HALE (V.O.): Here.'));
  check('a name in small letters is words', () =>
    assert.equal(joinScriptLine(LENA, 'diane: hi'), 'LENA: diane: hi'));
  check('an empty box makes the row silent', () => assert.equal(joinScriptLine(LENA, ''), ''));
  check('a box of spaces makes the row silent', () => assert.equal(joinScriptLine(LENA, '   \n '), ''));
  check('leading and trailing spaces are dropped', () =>
    assert.equal(joinScriptLine(LENA, '   Oh my goodness!  \n'), 'LENA: Oh my goodness!'));
  check('a new line inside the words stays', () =>
    assert.equal(joinScriptLine(LENA, 'Oh.\nMy goodness!'), 'LENA: Oh.\nMy goodness!'));
  check('a speaker with a bracketed direction is kept', () => {
    const line = 'LENA (whispering): Oh my goodness!';
    assert.equal(scriptBoxText(line), 'Oh my goodness!');
    assert.equal(joinScriptLine(line, 'Not so loud.'), 'LENA (whispering): Not so loud.');
  });
  check('a bracketed direction inside the words stays where she typed it', () =>
    assert.equal(joinScriptLine(LENA, '(laughing) Oh my goodness!'), 'LENA: (laughing) Oh my goodness!'));
  check('a row with no speaker saves the words as typed', () =>
    assert.equal(joinScriptLine('Oh my goodness!', ' Oh, wow. '), 'Oh, wow.'));
  check('a silent row typed into gets the words alone', () => assert.equal(joinScriptLine('', 'Hello.'), 'Hello.'));
  check('a bare typed name is hers, not words', () => assert.equal(joinScriptLine(LENA, 'JUNE:'), 'JUNE:'));
  check('unchanged words give back the same line', () => assert.equal(joinScriptLine(LENA, scriptBoxText(LENA)), LENA));

  // ─── Sets ─────────────────────────────────────────────────────────────────
  const row = (id, label, line = '') => ({ id, label, kind: 'beat', shot: 'AI wide', line, overlay: '' });
  const brief = {
    id: 'b',
    name: 'b',
    formatId: 'ai-drama',
    product: '',
    rows: [
      row('r30', 'S02 · 30', 'JUNE: One.'),
      row('r31', 'S02 · 31', 'JUNE: Two.'),
      row('r32', 'S02 · 32', 'JUNE: Three.'),
      row('r35', 'S02 · 35', 'JUNE: Four.'),
      row('r36', 'S02 · 36', 'JUNE: Five.'),
    ],
    script: [],
    facts: { words: 0, runtime: 0 },
    warnings: [],
    canUndo: false,
  };
  const sug = (id, group, kind, rowId, extra = {}) => ({
    id,
    group,
    rank: 1,
    source: 'new',
    kind,
    rowId: kind === 'add-row' ? null : rowId,
    afterRowId: kind === 'add-row' ? rowId : null,
    current: '',
    why: '',
    state: 'open',
    applicable: true,
    ...extra,
  });
  const list = [
    sug('a', 'f1', 'remove-row', 'r36'),
    sug('b', 'f1', 'change-line', 'r31', { current: 'Two.', proposed: 'JUNE: Two, and Five.' }),
    sug('c', 'f1', 'remove-row', 'r32'),
    // An added row goes in as written only as a whole row, with its picture (cells.shot).
    sug('d', 'f1', 'add-row', 'r32', { proposed: 'JUNE: New.', cells: { shot: 'AI close', line: 'JUNE: New.', overlay: '' } }),
    sug('e', 'f2', 'change-line', 'r30', { current: 'One.', proposed: 'JUNE: Uno.' }),
    sug('f', '', 'change-line', 'r35', { current: 'Four.', proposed: 'JUNE: Cuatro.' }),
  ];
  const placed = placeSuggestions(brief, list, { rank: 'all', openOnly: false });
  check('only groups of two or more are sets', () => assert.equal(placed.sets.size, 1));
  const set = [...placed.sets.values()][0];
  check('a set is named in table order', () =>
    assert.deepEqual(set.names, ['S02 · 31', 'S02 · 32', 'new after S02 · 32', 'S02 · 36']));
  check('the first card of the set carries the button', () => assert.equal(set.firstShownId, 'b'));
  check('every member can be accepted as written', () => assert.equal(set.acceptable, 4));
  check('word changes first, then rows added and removed from the bottom up', () =>
    assert.deepEqual(
      setApplyOrder(brief, set.members).map((s) => s.id),
      ['b', 'a', 'd', 'c'],
    ));
  check('an accepted first member moves the button to the next open card', () => {
    const p = placeSuggestions(brief, list.map((s) => (s.id === 'b' ? { ...s, state: 'accepted' } : s)), { rank: 'all', openOnly: false });
    const s2 = [...p.sets.values()][0];
    assert.equal(s2.firstShownId, 'c');
    assert.equal(s2.acceptable, 3);
  });
  check('one row named twice in a set says which cell', () => {
    const two = [
      sug('x', 'f9', 'change-line', 'r30', { current: 'One.', proposed: 'JUNE: Uno.' }),
      sug('y', 'f9', 'change-visual', 'r30', { current: '', proposed: 'AI close' }),
      sug('z', 'f9', 'change-line', 'r31', { current: 'Two.', proposed: 'JUNE: Dos.' }),
    ];
    const p = placeSuggestions(brief, two, { rank: 'all', openOnly: false });
    assert.deepEqual([...p.sets.values()][0].names, ['S02 · 30 script line', 'S02 · 30 visual', 'S02 · 31']);
  });
  check('an added row with words only (no picture) is not counted', () => {
    const p = placeSuggestions(brief, list.map((s) => (s.id === 'd' ? { ...s, cells: undefined } : s)), { rank: 'all', openOnly: false });
    assert.equal([...p.sets.values()][0].acceptable, 3);
  });
  check('a member whose words are gone is not counted', () => {
    const p = placeSuggestions(brief, list.map((s) => (s.id === 'b' ? { ...s, current: 'Gone.' } : s)), { rank: 'all', openOnly: false });
    assert.equal([...p.sets.values()][0].acceptable, 3);
  });

  console.log(`\nAll ${passed} checks passed.`);
} catch (err) {
  console.error(`\nFAILED after ${passed} checks:`, err?.message ?? err);
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
