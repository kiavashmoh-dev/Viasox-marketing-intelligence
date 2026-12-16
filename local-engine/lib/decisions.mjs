// The decisions record (contract 2026-12-15, Part 5): one JSON line per thing the strategist does with a
// suggestion (accept, accept with a note, dismiss, reopen, override, done: handled by her, nothing changed in
// the brief), appended by the helper itself to
// <lessonsDir>/decisions.jsonl. The folder is outside this repository; runs may not write there, so only the
// helper does. A record that cannot be written never stops the action: it is logged and skipped.
import fs from 'node:fs';
import path from 'node:path';
import { nowIso } from './store.mjs';

export const DECISIONS_FILE = 'decisions.jsonl';
const ACTIONS = new Set(['accept', 'accept-with-note', 'dismiss', 'reopen', 'override', 'done']);
const clip = (v, n = 4000) => (typeof v === 'string' ? v.slice(0, n) : v ?? null);

// The line for one decision, from the suggestion as the review shows it and what was done with it.
// extra: {action, note?, written?, todo?, via?, reviewId, briefId, meta}
export function decisionEntry(sug, extra) {
  const meta = extra.meta || {};
  return {
    time: nowIso(),
    action: extra.action,
    ...(extra.via ? { via: extra.via } : {}),
    briefId: extra.briefId, briefName: meta.name ?? null, formatId: meta.formatId ?? null,
    reviewId: extra.reviewId, suggestionId: sug.id ?? null,
    group: sug.group ?? null, rank: sug.rank ?? null, source: sug.source ?? null, kind: sug.kind ?? null,
    row: sug.row ?? null, rowId: sug.rowId ?? sug.afterRowId ?? null, place: sug.placeId ?? null, field: sug.field ?? null,
    current: clip(sug.current), proposed: clip(sug.proposed), ...(sug.cells ? { cells: sug.cells } : {}),
    stamp: sug.supervisor?.stamp ?? null, check: sug.check ?? null, herWords: sug.herWords === true,
    ...(extra.note != null ? { note: typeof extra.note === 'string' ? extra.note : String(extra.note) } : {}), // her note verbatim, never cut
    ...(extra.written != null ? { written: typeof extra.written === 'string' ? clip(extra.written) : extra.written } : {}),
    ...(typeof extra.todo === 'string' && extra.todo ? { todo: clip(extra.todo, 1000) } : {}), // what is still hers to do
  };
}

// Appends one line. -> true when written.
export function record(ctx, entry) {
  const dir = ctx.cfg.lessonsDir;
  if (!dir || !ACTIONS.has(entry?.action)) return false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, DECISIONS_FILE), JSON.stringify(entry) + '\n');
    return true;
  } catch (e) {
    console.error(`[decisions] could not write to ${dir}: ${e.message}`);
    return false;
  }
}
