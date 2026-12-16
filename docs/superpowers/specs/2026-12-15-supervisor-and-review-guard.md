# The supervisor, and a review that can never make a brief worse

Date: 2026-12-15. Status: approved by the strategist in chat; being built. This file is the contract between the helper (`local-engine/`), the brief programs (`local-engine/py/`), the browser (`src/next/`) and the two skills (review, supervisor). It describes mechanisms only: rules, feedback, rulings and briefs live in the skills folder on her Mac and never in this repository.

## Why

The first full run on the live site showed two gaps.

1. Accepting a review's suggestions as written left the brief worse as a document: rows added with a spoken line and no picture, a title changed in the table and not in the export list, a replaced term left in the notes, a stated timing gone stale, and two proposed lines weaker than the ones they replaced. Her ruling: after an edit applies, nothing may go down; a brief only gets better or stays as it is. A longer film after review edits is fine and is not a fault.
2. Nobody independent supervised the run. The writing run judged its own plans, declined a reader's finding on taste, checked its own fixes and skipped the standing audit. In chat weeks a supervising model does this work. She asked for the same supervision inside the app, on Fable 5.2, policing every stage and every other skill, never changing her words or the head of marketing's.

## Part 1. The suggestions file (REVIEW.json and SUPERVISION.json share it)

Additions to the form in `prompts/review-json-form.md`. Old files still load.

- `add-row` carries the whole row: `"cells": {"shot": "", "line": "", "overlay": ""}`. `shot` is never empty. `proposed` repeats the cell that `field` names, for older readers. An `add-row` without `cells.shot` resolves as advice ("The new row has no picture").
- New kind `change-place`: a named place outside the script table. `"place"` is a place id from `PLACES.json` (below), `"row"` its readable name, `"current"` the exact words there (found exactly once in that place), `"proposed"` their replacement.
- `instruction` is only for a fix that truly has no text (a fact to confirm, a library check).
- A finding that changes a word, name, title, term, count or timing has one suggestion for every place in the brief that states it, all in one `group`.
- Top level: `"gate": {"checkerRun": true, "problemsBefore": 0, "problemsAfter": 0, "groupsComplete": true, "withdrawn": []}` (what the review's own close found; the engine's check below is the proof).
- The form at the end of the engine's prompt is the one to write. Where the installed skill's own section differs, the prompt's form wins.

### Places

`brief_ops.py places --brief <dir>` → `{"ok": true, "places": [{"placeId", "name", "text"}]}`: every string of the brief outside the script-table cells, with a stable path id (from a run: `duration`, `format`, `script_note`, `editor_note`, `bullets[1]`, `cast[0]`, `sets[1]`, `spec[2]`, `strategy[0].fields[3]`; from an uploaded document: `tab[i].block[j]…`). Built on the same walk as `Brief.text_slots()`. The engine writes it as `PLACES.json` into a review or supervision folder before the run starts.

New op, only reachable through a suggestion: `{"op": "replace-text", "place": "<placeId>", "current": "…", "value": "…"}`: one exact replacement in that place; refused (`not_applicable`) unless `current` is there exactly once. Undo needs nothing new.

## Part 2. The no-regression check

`brief_ops.py trial-suggestions --brief <dir> --review <resolved.json> [--only <ids>]` (`py/trial.py`). It never writes into the brief folder.

1. Copy the brief's three files to a temporary folder. Baseline = the format checker (`run_check`) plus the engine's own checks (below) on the copy.
2. Apply every open, applicable suggestion in a safe order (word changes and `change-place` first, added rows, then removals from the bottom up), without saving into the real brief.
3. After = the same checks, plus the statement warnings collected over all steps.
4. Compare by `(rowId, text with the row's own label replaced by "<row>" and digits by "#")`. Row ids survive renumbering; labels do not.
5. Left out of both sides, by her ruling that a longer film after review edits is fine in every format: the line `runtime … is outside 15% of the reference …`, and the line `runtime N s is outside the window lo-hi s` when N is above the window (a runtime below its window still counts; the drama's 3:00-15:00 bounds still count). Nothing else is left out. A checker that cannot run gives `checked: false`, never a pass. (Amended 2026-12-15 after code review.)
6. Attribute each new warning: by the row a suggestion touched; otherwise by applying each group alone to a fresh copy; otherwise `how: "combination"`.

Output: `{"ok": true, "checked", "applied": [sid], "failed": [{"sid", "reason"}], "new": [{"text", "level", "rowId", "sids", "groups", "how", "soft"}], "fixed": […], "excluded": […]}`.

The engine's own checks (level `judge`, `soft: true`: shown and sent for repair, they do not block an accept by themselves):
- **Old words left elsewhere.** For each applied word change, the longest removed phrase (two words or more, or one distinctive word of five letters or more) still present in another place or row.
- **A hook or title stated twice differently.** A row's on-screen title text that the export list also quotes, where the two no longer match.

Hard regressions (block an accept): any new line of the format checker at either level, and any stale-figure statement warning whose statement was in date before the change. A statement that already stated another figure before the change (`staleBefore` on the warning) is never new, and statement warnings are compared with their digits as `#`.

### After a review writes REVIEW.json (`lib/reviews.mjs run()`)

Resolve → trial → write `CHECK.json`. If `new` is not empty and fewer than `review.repairRounds` (default 2) rounds have run, resume the review's own session (its session id is now kept in `state.json`) with `prompts/review-repair.md`: the new warnings and the suggestions that caused them; it rewrites only those suggestions (and their report lines) and leaves the rest. Resolve and trial again. After the last round a suggestion that still causes a hard regression gets `check: {"ok": false, "warnings": […]}` in `resolved.json` and is shown as advice (no "Accept as written"). The review's status stays `running` until all of this, and the supervisor's pass (Part 4), is done.

### When she accepts (`actOnSuggestion`)

`apply-suggestion --guard` (and `apply-suggestions --suggestions <json list>` for a set, one undo step): baseline on the brief as it is now, apply without saving, compare as above; nothing hard and new → save; otherwise `{"ok": false, "error": {"code": "would_regress"}, "new": […]}` and the brief does not move. The helper answers 409 `would_regress` with the list. `{"action": "accept", "override": true}` ("Apply anyway") skips the guard and is written to the decisions record. "Accept with my note" on a regress tries one more rewrite with the warnings in the prompt, then refuses with the list. New route `POST /reviews/:id/sets/:group {"action": "accept"}`: the whole set, in the safe order, one guard, one undo step.

## Part 3. Her own words

Typing in the editor reaches the engine only through `POST /briefs/:id/ops`. Those ops are applied with `--by strategist`, and `apply_ops` records `editor.authored[rowId][field] = value` (dropped with the row, restored by undo). A suggestion whose cell still holds her recorded text resolves with `herWords: true`; review and supervisor runs get `AUTHORED.json`. A cell marked hers is never replaced by a supervisor: it can only be raised for her to rule. An uploaded document cannot tell her words from a writer's; the card says so.

## Part 4. The supervisor

A separate skill (`supervisor`, installed beside the others) holds the handbook. The engine only starts it and enforces its place in the flow.

- Run kind `supervise` (purposes `supervise-batch`, `supervise-review`). The model is the constant `claude-fable-5-2` in `lib/engine/claude.mjs`; a config file cannot change it, and a run whose stream reports another model fails. It waits for its helper agents like batch and review runs. Tools: read, write and edit inside its own folder, the skill, helper agents, python; no web fetch.
- Prompts `prompts/supervise-brief.md` and `prompts/supervise-review.md` hold mechanics only and point to the installed skill.

### Inside a writing run (`prompts/batch.md`)

The run is told, as the strategist's standing instruction: at four points it stops, starts an independent supervisor agent on Fable 5.2 with the named files, waits for the ruling in `.pipeline/SUPERVISOR/`, and obeys it; it never writes a file in that folder itself, never judges its own plans, never declines a reader's "must" without a rule the supervisor upheld, and saves the checker's output to a file. The points: A after the assignment files (the supervisor also hands back the "used before" list from the record of past briefs), B after the plans and before the decision sheet, C1 after the readers and before any fix, C2 after the fixes (every changed row: the fault is gone, the picture matches the line, every place quoting the line changed, nothing contradicts a neighbour).

### After a writing run delivers (`lib/batches.mjs`)

The brief is imported, the task stays in `reviewing` ("The supervisor is checking the brief."), and a `supervise-batch` run starts in `briefs/<briefId>/supervision/<sv_id>/` with the brief's export, `PLACES.json`, and the paths of the run's `.pipeline/`, `request.json` and logs. It writes `SUPERVISION.json`:

```json
{"verdict": "", "verdictWhy": "", "gates": [{"gate": "A|B|C1|C2", "present": true, "obeyed": true, "note": ""}],
 "suggestions": [ …the suggestions form, "source": "supervisor", plus "apply": true|false, "rule": "" … ],
 "toRule": [], "missed": [{"class": "", "where": "", "stage": ""}], "recordEntry": { … }, "notChecked": []}
```

The engine resolves it, runs the trial on the suggestions marked `apply: true`, applies those that cause no regression (each recorded with its before and after), stores the whole as a review record with `by: "supervisor"`, appends `recordEntry` and `missed` to the lessons folder, and only then marks the task `delivered`. A helper that closes meanwhile leaves the task `delivered` with "Not supervised", never `failed`. `supervisor.autoApply: false` turns every supervisor change into a card.

### After a review (`lib/reviews.mjs`)

After the trial and repair rounds, a `supervise-review` run reads the report, the suggestions, `CHECK.json`, `PLACES.json`, `AUTHORED.json` and the brief, and writes `SUPERVISION.json` with `stamps: [{"id", "stamp": "endorsed|corrected|not-recommended", "proposed", "cells", "reason"}]`, its own `suggestions`, and `missed`. The engine merges: each suggestion gets `supervisor: {stamp, reason}`; a corrected one keeps the review's words as `reviewProposed` and takes the supervisor's as `proposed`; supervisor suggestions are resolved and appended; the trial runs again on the merged set. Then the review is `done`.

### In the editor

No new screen. A suggestion card shows one line for the supervisor ("endorsed", "corrected", or "not recommended" with the reason; a corrected card shows the review's own words folded). Cards with `source: "supervisor"` look like any other. The header shows the supervisor's verdict, what it changed before delivery (before and after, with the rule), and the check line ("Accepting every recommended suggestion adds nothing new"). `change-place` cards have Accept, Accept with my note and Dismiss like row cards; added rows show their three cells. A card that would regress shows the warnings and "Apply anyway". A brief with a supervision record shows one line in the editor's top bar that opens it.

### Shapes the browser reads (fixed names)

- A suggestion (`ReviewSuggestion`) may carry: `cells?: {shot, line, overlay}`; `placeId?: string` (for `change-place`; then `rowId` is null); `herWords?: boolean`; `check?: {ok: boolean, warnings: string[]}`; `supervisor?: {stamp: 'endorsed'|'corrected'|'not-recommended', reason: string}`; `reviewProposed?: string` and `reviewCells?` (the review's own words when the supervisor corrected them); `source: 'supervisor'` for the supervisor's own.
- `GET /reviews/:id` → the review also carries `by: 'review'|'supervisor'`; `check?: {checked: boolean, newCount: number, fixedCount: number, rounds: number}`; `supervisor?: {verdict, verdictWhy, missed: [{class, where, stage}], gates: [{gate, present, obeyed, note}], notChecked: string[]}`; `changedBeforeDelivery?: [{id, title, rule, kind, row, before, after}]` (a supervision after a writing run).
- `GET /briefs/:id` → the brief also carries `supervisionId?: string` (the review-shaped record of its delivery supervision).
- `POST /reviews/:id/suggestions/:sid` body `{action: 'accept', instruction?, override?: true}`; answer 409 `{error: {code: 'would_regress', message, new: [{text, level, rowId}]}}`.
- `POST /reviews/:id/sets/:group` body `{action: 'accept', override?: true}` → `{brief, suggestions: [...], changed}` or the same 409.
- Progress lines of a review now include the check, each repair round and the supervisor's pass; no new status value exists anywhere (`running` until everything is done; a writing task stays `reviewing` while it is supervised).

## Part 5. The decisions record

`lib/decisions.mjs` appends one line per accept, accept with a note (her note verbatim), dismiss, reopen and override to `<lessonsDir>/decisions.jsonl`, written by the helper itself (runs may not write outside their folders). `lessonsDir` is a folder outside this repository; `record-additions.jsonl` and `missed.jsonl` sit beside it.

## Config (`config.default.json`)

`skills.supervisor: "supervisor"`, `supervisor: {"enabled": true, "autoApply": true}`, `review.repairRounds: 2`, `lessonsDir`, `tools.supervise`, `timeoutsMinutes.supervise: 90`, `permissionModes.supervise`. With `supervisor.enabled: false`, or when the supervisor skill is not installed, everything behaves as before this change except Parts 1 to 3.

## Tests

Python (`py/test_brief_ops.py`): whole-row add; `places` ids stable across an edit; `change-place` apply and undo; the trial on the real review fixture reports the empty pictures, the over-long pictures, the title mismatch and the stale term and figure, and not the runtime line; a renumbering insert gives no false new warning; a crashing checker gives `checked: false`; the guard refuses and the version does not move; authored cells recorded and restored. Smoke (`test/smoke.mjs`, fake engine): a review with one bad added row goes through one repair round; accept refused with `would_regress`, then applied with `override`; a set accept is one undo step; a delivery with a supervision pass; a review with stamps merged; the decisions record written; the supervisor model is the constant. Browser checks (`scripts/dev/`): suggestion modes for the new kinds and the regress state.

## Rollback

`supervisor.enabled: false` in the user config stops every supervisor run at once. Reverting the commit and restarting the helper restores the earlier behaviour; older review folders keep working either way.

## Part 6. Every card outside the table gets an action (2026-12-15, the strategist's request)

Her words: "there are some suggestions that show up outside the table. When I open them, there's a button to dismiss it, but there's no other action button to either apply the recommendation and revision or not. ... Make sure to add a button that enforces the action for those ones as well."

What went wrong on her two briefs: fifteen suggestions (`kind: "instruction"`, no row: the export list, the cast, the sets, the spec) had only Dismiss, so title lines, cast and sets stayed stale while the table changed.

**6.1 The rule.** No open card is ever without an action that carries it out. Outside cards show: **Apply it** (primary) · **Apply with my note** · **Dismiss**. A `change-place` with its exact words keeps **Accept** (Part 1), which needs no engine call.

**6.2 The call.** `POST /reviews/:id/suggestions/:sid` `{action:"accept", instruction?}` on a suggestion with no row and no resolvable place (an `instruction` with no `rowId`, or a `change-place` without `placeId`, or one whose `current` is not found once any more; also an accept as written that the brief program refuses because a change-place's words moved on or the row is gone) no longer answers `advice_only`. The engine runs one rewrite call on the brief's session (new prompt `prompts/accept-place.md`, purpose `accept-place`, run kind `regen`): the suggestion as data, every place of the brief (`places`: id, name, text) as data, the script table as it stands as data, her note if any. The answer is one JSON object: `{"changes":[{"placeId":"","current":"","value":""}], "adds":[{"afterPlace":"","value":""}], "todo":""}`.
- `changes`: at most 12, `current` found exactly once in that place and as short as keeps it unique. They become `replace-text` ops.
- `adds`: at most 6. A new entry of a list place (a new set, a new cast member, a new export note) is not a replacement inside one place, so the brief program has a second op for it, `{"op":"add-text","afterPlace":"sets[5]","value":"…"}`: the value is inserted as a new string straight after that entry. `afterPlace` must be one string of a list of strings ending in `[n]` (Cast, Sets, the spec, the export notes, a value of the Format table; on a .docx brief a bullets item or a table value); never a Strategy field, a lone string or a paragraph. `add-text` is reachable only through `apply-suggestion --places` (the engine's checked answer): `apply` refuses it (`bad_op`) and the helper's `POST /briefs/:id/ops` refuses it (400 `bad_op`) like `replace-text`. Undo needs nothing new. Several adds in one list are applied last first, so each still names the entry it follows and two after one entry read in the order given.
- The answer is data. The helper (`briefs.checkPlaceAnswer`) checks it before anything is applied: every `placeId` and `afterPlace` is a place of the brief, each `current` is found exactly once in its place, no pair is given twice, the sizes are within limits (current 1000, value 4000, a new entry 2000, todo 600 characters). Anything else is refused with 502 `engine_answer` ("The engine's answer could not be used: … Nothing was changed. Try again.") and nothing changes. The brief program checks the same again (`suggestions.place_ops`) and applies the ops in memory first, so a change whose words the one before it removed refuses the whole answer.
- The changes and new entries go in as ONE guarded save and ONE undo step (guard and second try exactly as for an accept with a note; `would_regress` and "Apply anyway" work the same: "Apply anyway" applies the refused answer kept in `state.refused`, never a new one). Undo reopens the card.
- A quoted line or title written into a note is copied from the table as it stands now, never from the suggestion's older wording.
- `todo`: what only a person can do (book a pickup, read a size chart, choose a pattern), in one plain sentence. With `changes` empty the engine changes nothing and answers 409 `nothing_to_change` with `todo` as the message. With both, the changes go in and the card shows the `todo` after "Applied. Still yours to do:".
- The engine never invents a fact for a `todo` (no pattern name, no size, no source).

- Her decision is written to the decisions record (`accept`, `accept-with-note` with her note, or `override`) with `written: {changes, adds}` and the `todo`. The suggestion carries `todo` (and `nothingToChange: true` after `nothing_to_change`), kept in `state.json todos`.

**6.3 Mark as done.** `{action:"done"}` sets the state `done` (handled by her, nothing changed in the brief), `reopen` takes it back. After `nothing_to_change` the card shows the sentence and **Mark as done** · **Apply with my note** · **Dismiss** (her note can still tell the engine what to change, so one wrong "nothing to change" never leaves the card stuck). With no sentence from the engine the card keeps an empty `todo` and says only that nothing was found to change. `done` counts as handled in "N suggestions left", is written to the decisions record as `done`, and is not "accepted".

**6.4 The set.** "Accept the set" also carries out the set's outside members that need the engine: the ready ones go in as one step as today, then the others one after another with **Apply it**; the button says how many it will do; a member that answers `nothing_to_change` stays open with its sentence. If a ready part is refused, none of the rest runs.

**6.4a In the browser.** `editorFormat.cardActions(s, mode, {refused, anyway})` decides every card's buttons; `scripts/dev/check-review-modes.mjs` walks every kind, state and mode and fails if an open card has nothing but Dismiss. A card in mode `outside` shows Apply it · Apply with my note · Dismiss, one with `nothingToChange` its sentence and Mark as done · Apply with my note · Dismiss, a done card "Marked as done" and Bring it back, an accepted one with a `todo` "Applied. Still yours to do: …". `reviewView` counts a set's outside members (`engine`) and "Accept the set (N)" carries them out after the ready ones (`reviewStore.acceptSet`). Every accept now waits the long timeout (the engine may write it).

**6.5 Two faults found on her briefs, fixed here with a test each.**
- The reference's length is never rewritten. On one real brief the brief's own runtime passed through the reference's length (5:08) while she accepted edits, and from then on the Adaptation Note's "(5:08)" was changed with it, to 5:21. A runtime in a text about the reference (the Adaptation Note, "reference 5:08", "Follows the reference at …", and any figure equal to the week's `ref_s`) changes only where the words around it say it is this brief's runtime.
- A new row lands after the row the review meant, whatever was inserted before it. Her order: two new rows after `S06 · 13` (the first must come out first), then one new row after the row that was labelled `S06 · 17` when the review ran; accepted one at a time, the last one landed two rows early because the label had moved. With the review's own list (stable row ids) it must land after the row that HELD that label at review time; a repeated single accept after the same row keeps the review's order too.

**6.5, what was found (2026-12-15).**
- First fault, the cause: `brief_model.update_other_statements` rewrote any figure equal to the old runtime unless "reference" stood in the 24 characters before it. The Adaptation Note reads "Reference: <the film> (5:08)": the word is a whole clause back and the figure sits after a bracket, so once the brief's own runtime had become 5:08, the next change rewrote the reference's length with it, and every change after that followed. The fix (`_ref_length_kept`, used by `update_statements` and `update_other_statements`): a runtime figure that is the reference's length (in the Adaptation Note, in a sentence that speaks of the reference, just after "reference", or equal to the week's `ref_s`) is never rewritten and never warned about, unless the words just before it say it is this brief's runtime (about, around, runs, runtime, length, cut to) or it opens its text (the Duration). Test 27: an invented brief with `ref_s` 0:41 whose runtime goes 0:40 → 0:41 → 0:42 → 0:43; the Adaptation Note and "(reference 0:41)" stay, the Duration, the RUNTIME note and the Strategy Medium follow. The test fails on the old code at 0:42.
- Second fault: with the review's stored list (stable row ids), the row once labelled `S06 · 17` was already found by its id (since the review-guard build), and test 28 passes for it as it was. The two rows after one row did not keep the review's order when accepted one at a time: each went in straight after the anchor, so the second landed above the first. The fix: the helper keeps the rows each accepted add-row made (`state.json inserted[sid]`, from the brief program's new `added` answer field) and passes the rows of the same review's earlier adds after the same anchor as `apply-suggestion --after-rows`; the new row goes after the last of them. Reviews accepted before this build have no `inserted` record, so their earlier adds are not known. Tests: `test_brief_ops.py` 28, smoke "added rows accepted one at a time".

**6.6 Tests.** Python 27 (the reference's length), 28 (three rows one at a time), 29 (`--places`: two replacements and three new entries in one undo step, eleven bad answers refused both guarded and not with the brief unmoved, `add-text` refused by `apply`, a .docx export note added). Smoke (both modes): "Apply it" adds a list entry (one step, undone, reopened) and replaces words with her note; nothing to change keeps its sentence, done, reopen, done; a bad answer refused with nothing changed; a stale change-place goes to the engine; the decisions record has `done` and `written`; `add-text` refused from the browser; three added rows keep the review's order. Browser checks: the walk of every kind and state; the sample's outside cards, Mark as done, and a set with a ready member and an outside member.

**6.7 Fixes after review (2026-12-15).**
- A card whose row has been deleted since the review is an outside card on both sides: the helper (`reviews.isOutside`) decides on the brief as it is now, as the browser does (the stored `rowId` / `afterRowId` no longer in the brief; a change-place whose `current` is no longer found once in its place nor once in one other place), so **Apply it** and **Apply with my note** both go to the engine; "Accept the set" leaves such a member out (never placed again by its label) and the browser carries it out with Apply it.
- The reference's length by the `ref_s` figure alone: a figure equal to `ref_s` that is also the brief's runtime before the change, with no word of the reference around it, is the brief's own and follows the film (Python test 30). With a word of the reference (the Adaptation Note, "reference", a sentence about it) it is kept as before.
- The engine's answer is checked in order: each `current` must be found once both in the place as it is and as the answer's earlier changes leave it; changes that overlap are refused as the engine's answer (502 `engine_answer`, "… Nothing was changed. Try again."), in `briefs.checkPlaceAnswer` and again in `suggestions.place_ops`. Any refusal of the `--places` answer by the brief program reaches her the same way.
- A figure of the Duration or the RUNTIME note (any number in a statement place) is never changed by an answer: `place_ops` refuses it ("… the brief works out its runtime, word count and clips itself"), and `prompts/accept-place.md` says so. Words around those figures may change.
