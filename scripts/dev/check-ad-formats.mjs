#!/usr/bin/env node
/**
 * Checks the pure ad-format helpers: the presets and the suggestion
 * (src/next/core/adFormats.ts), the reference helpers and the selector
 * (src/next/research/referenceFormats.ts) and the Ad format filter
 * (src/next/research/ui/libraryFilter.ts). No test runner: it bundles those
 * files with the esbuild that Vite already installs, imports the bundle and
 * asserts. Exits 1 on the first failure.
 *
 *   PATH="$HOME/local/node/bin:$PATH" node scripts/dev/check-ad-formats.mjs
 */

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = mkdtempSync(join(tmpdir(), 'ad-formats-check-'));
const out = join(dir, 'bundle.mjs');

try {
  await build({
    stdin: {
      contents: [
        "export * from './src/next/core/adFormats.ts';",
        "export * from './src/next/research/referenceFormats.ts';",
        "export * from './src/next/research/ui/libraryFilter.ts';",
      ].join('\n'),
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'error',
  });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  const m = await import(pathToFileURL(out).href);

  // Presets
  assert.deepEqual(
    m.AD_FORMATS.map((f) => f.id),
    ['ai-drama', 'ai-animation', 'ai-song', 'ai-lifestyle', 'editing', 'ugc', 'gif', 'founder', 'agc'],
  );
  assert.equal(m.AD_FORMAT_LABELS['ai-song'], 'AI song');
  assert.equal(m.adFormatLabel('agc'), 'AGC');
  assert.equal(m.adFormatLabel('nope'), '');
  assert.equal(m.adFormatLabel(null), '');
  assert.equal(m.isAdFormatId('gif'), true);
  assert.equal(m.isAdFormatId('none'), false);

  // Suggestion
  const s = m.suggestAdFormat;
  const cases = [
    ['AIAnimation', 'ai-animation'],
    ['UGC testimonial', 'ugc'],
    ['SelfieUGC', 'ugc'],
    ['animated song', 'ai-song'],
    ['founder to camera', 'founder'],
    ['AIDrama', 'ai-drama'],
    ['AI short film with a twist', 'ai-drama'],
    ['AILifestyle', 'ai-lifestyle'],
    ['Lifestyle scenes made with AI', 'ai-lifestyle'],
    ['Animated GIF of the sock wall', 'gif'],
    ['AGC testimonial', 'agc'],
    ['Montage of b-roll with captions', 'editing'],
    ['Selfie UGC in scrubs, talking to camera in a break room.', 'ugc'],
    ['Talking head with large on-screen numbers.', null],
    ['Static image: a grandmother seated, sock half on, with a headline.', null],
    ['UGC founder story cut as a drama', null],
    ['', null],
    [null, null],
    [undefined, null],
  ];
  for (const [text, want] of cases) assert.equal(s(text), want, `suggestAdFormat(${JSON.stringify(text)})`);

  // Reference helpers
  assert.equal(m.adNameFormatCode('SOX-TBD_ES_Neuropathy_UnfeltBlister_DiabeticWomen_Timeline_AIAnimation_Mid_ProblemAware'), 'AIAnimation');
  assert.equal(m.adNameFormatCode('too_short'), null);
  assert.equal(m.adNameFormatCode('a_b_c_d_e_f_TBD_h'), null);
  const bd = (format, adName) => ({ format, adName });
  assert.equal(m.suggestReferenceFormat(bd('Talking head with numbers.', 'X_ES_M_A_P_F_AIAnimation_Mid')), 'ai-animation');
  assert.equal(m.suggestReferenceFormat(bd('Selfie UGC in a kitchen.', 'X_ES_M_A_P_F_SelfieUGC_Mid')), 'ugc');
  assert.equal(m.suggestReferenceFormat(bd('Selfie UGC in a kitchen.', 'X_ES_M_A_P_F_AIAnimation_Mid')), null, 'disagreement → null');
  assert.equal(m.suggestReferenceFormat(bd('Founder to camera.', '')), 'founder');
  assert.equal(m.entryAdFormat({ adFormat: 'gif' }), 'gif');
  assert.equal(m.entryAdFormat({ adFormat: 'bogus' }), null);
  assert.equal(m.entryAdFormat({}), null);

  // Selector and filter
  const entry = (key, savedAt, adFormat) => ({
    key,
    ad: null,
    breakdown: {
      adId: key, brand: `Brand ${key}`, label: `Label ${key}`, market: '', angle: '', angleEvidence: '', persona: '',
      framework: 'Listicle.', format: 'Talking head.', theirHypothesis: '', ourHypothesis: '', ourProduct: 'ES',
      changedParameter: 'none', adName: '', notes: '',
    },
    note: `note-${key}`,
    runId: 'r',
    savedAt,
    updatedAt: savedAt,
    ...(adFormat === undefined ? {} : { adFormat }),
  });
  const entries = [entry('a', 1, 'ugc'), entry('b', 3, 'ugc'), entry('c', 2, 'gif'), entry('d', 4), entry('e', 5, null)];
  const frozen = entries.slice();
  assert.deepEqual(m.referencesWithFormat(entries, 'ugc').map((e) => e.key), ['b', 'a'], 'newest first');
  assert.deepEqual(m.referencesWithFormat(entries, 'founder'), []);
  assert.deepEqual(entries, frozen, 'selector leaves the input alone');

  assert.deepEqual(m.adFormatFilterOptions(entries, ''), [
    { value: 'ugc', label: 'UGC', count: 2 },
    { value: 'gif', label: 'GIF', count: 1 },
    { value: 'none', label: 'No format yet', count: 2 },
  ]);
  assert.deepEqual(
    m.adFormatFilterOptions(entries, 'founder').map((o) => [o.value, o.count]),
    [['ugc', 2], ['gif', 1], ['founder', 0], ['none', 2]],
    'a selected option with no references stays listed',
  );
  const keys = (list) => list.map((e) => e.key).sort();
  assert.deepEqual(keys(m.filterEntries(entries, '', m.NO_FILTERS, 'ugc')), ['a', 'b']);
  assert.deepEqual(keys(m.filterEntries(entries, '', m.NO_FILTERS, 'none')), ['d', 'e']);
  assert.deepEqual(keys(m.filterEntries(entries, '', m.NO_FILTERS)), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(keys(m.filterEntries(entries, 'note-b', m.NO_FILTERS, 'ugc')), ['b'], 'works with the search');
  assert.deepEqual(keys(m.filterEntries(entries, 'gif', m.NO_FILTERS)), ['c'], 'the search finds the tag label');
  assert.deepEqual(
    keys(m.filterEntries(entries, '', { ...m.NO_FILTERS, format: 'Talking head.' }, 'gif')),
    ['c'],
    'works with the described-format filter',
  );
  assert.equal(m.hasActiveFilters('', m.NO_FILTERS, 'none'), true);
  assert.equal(m.hasActiveFilters('', m.NO_FILTERS), false);
  assert.equal(m.FILTER_FIELDS.find((f) => f.field === 'format').label, 'Format, as described');

  console.log('check-ad-formats: all checks passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
