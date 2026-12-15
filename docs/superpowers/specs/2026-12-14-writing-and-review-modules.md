# Script Writing module and Review module, with the installed skills as their engine

Date: 2026-12-14. Branch: `modules/writing-and-review`. Status: approved in conversation (engine location and export settled by the strategist); being built.

## 1. What she asked for

**Script Writing.** Upload the week's Asana screenshot; the tasks and their filled columns are mapped out; for each task pick a reference, seeing only references of the task's own ad format; a text box for the week's extra context; one button starts generation; an installed Claude skill is "the actual brains and the engine". When it finishes, each task has an editor page that shows only the written-out script and the table of script lines, visuals and editor notes. There she can regenerate any line or visual with an instruction, add a line between two lines with an instruction, delete a line, and type an edit. A change in the table changes the same line in the written script, and the reverse. A button downloads the full brief as a Word document named after the task.

**Review.** Upload a brief (.docx) or pick one finished in Script Writing; the `comprehensive-review` skill reviews it and changes nothing by itself; the same editor page shows its suggestions on the lines they concern (change, add, remove, hooks, visuals); she accepts a suggestion, or accepts it with her own instruction, and the line changes in place; then the full brief downloads as a Word document.

**Settled by her:** the engine runs on her Mac through Claude Code ("On my Mac"); "Download as Google Docs" means a Word document; saved references get a format tag from nine presets, set by her with a click (built separately: `src/next/core/adFormats.ts`, `LibraryEntry.adFormat`).

## 2. Approaches considered

| Approach | Skills unchanged | Cost | Verdict |
|---|---|---|---|
| A local helper on her Mac drives Claude Code headless (`claude -p`) | yes | her subscription, no per-brief charge | **chosen** |
| Anthropic Managed Agents (cloud) | mostly | per token on an API key (estimate $10 to $30 a drama brief) | later, for the team; the engine sits behind one interface so it can be added |
| Browser calls the Messages API, skill markdown as prompt, scripts rewritten in TypeScript | no | per token | rejected: a second copy of the engine that drifts, as the old Factory did |

## 3. Architecture

```
Browser (src/next/)                         Her Mac
┌──────────────────────────┐   HTTP + SSE   ┌─────────────────────────────────────────┐
│ writing/  review/        │ ─────────────► │ local-engine/  (Node, no dependencies)  │
│ editor/   engine/ client │ ◄───────────── │  server · jobs · briefs · references     │
└──────────────────────────┘  127.0.0.1     │  py/ brief_ops.py (uses the skill's own  │
                                            │      brieflib, doc_builder, check.py)    │
                                            │  engine adapter ──► `claude -p` (skills  │
                                            │      in ~/.claude/skills, unchanged)     │
                                            └─────────────────────────────────────────┘
```

- **`local-engine/`** is a new top-level folder (like `proxy/`). It never imports from `src/`. Node 18+, standard library only. It listens on `127.0.0.1:8791` only.
- **The engine adapter** has one interface, `run({cwd, prompt, resumeSessionId?, onEvent}) → {sessionId, resultText, ok}`, and two implementations: `claudeCode` (spawns `claude -p --output-format stream-json --verbose`, cwd set, a tool allowlist from config, never `--dangerously-skip-permissions`) and `fake` (replays fixtures, for development and for the browser checks). A cloud implementation can be added later without touching the modules.
- **The browser** talks only to the helper for these two modules. No Claude key is needed for them. The helper's state is the truth; the browser keeps none beyond the connection token and which screen is open.
- **Skills are never copied.** The helper reads `~/.claude/skills/<name>/` at run time and calls the skills' own scripts for building, checking and rendering.
- **A run opens in the same project as her chats.** The headless run's working directory is the project folder (`~/Desktop/VIASOX`, in config as `projectDir`), with the batch folder named in the prompt and added as a directory. Claude Code then loads the same skills, the same project memory and the same standing rules that a chat in that project loads, which is what makes a run in the app the same as a run in a chat. (This replaces "its working folder is the batch folder" below; the tool allowlist is what bounds a run.)
- **Install and sign-in** (official, checked 2026-12-14): `curl -fsSL https://claude.ai/install.sh | bash` puts the program at `~/.local/bin/claude`; she signs in by running `claude` once (or `claude auth login`); `claude auth status` exits 0 when signed in, which is what `/health` reports.

### Security

- Binds to loopback only. Every request carries `Authorization: Bearer <token>`; the token is made on first start, kept in `~/.viasox-engine/config.json` (mode 600) and shown once in the terminal for her to paste into the app (stored in `localStorage` as `vx_engine_token`).
- CORS allowlist: `https://kiavashmoh-dev.github.io`, `http://localhost:5173`, `http://127.0.0.1:5173`. Preflight answers include `Access-Control-Allow-Private-Network: true`.
- Reference transcripts, screenshots and uploaded briefs are untrusted text. Prompts wrap them as data, the headless run gets a tool allowlist (file tools, the skills' own script commands, sub-agents), and its working folder is the batch folder.
- File paths from the browser are never used as paths: briefs, batches and references are addressed by ids the helper issued.

## 4. Data

**Workspace** (default `~/Desktop/VIASOX/App Workspace/`, in config):

```
batches/<batchId>/            one week's batch: the skill's week folder
  request.json                tasks, references, the week's note, as confirmed in the app
  asana.png                   the screenshot
  refs/                       reference videos for this batch
  .pipeline/                  the skill's own pipeline folder (content/, briefs/, render/, …)
  PROGRESS.jsonl  QUESTIONS.json  DONE.json     written by the run
briefs/<briefId>/             one brief the editor works on
  content.json                the skill's content JSON (source), when the brief came from a run
  doc.json                    the three-tab document (the skill's briefs JSON)
  editor.json                 stable row ids, versions, origin (batch task or upload)
  versions/<n>.json           a snapshot before every change (undo)
  review/<reviewId>/          REVIEW.md, REVIEW-notes.md, REVIEW.json
references/<refId>/           video, and the skill's prep when it has been run
```

**A row** (what the editor shows): `{ id, label, kind, shot, line, overlay }`. `kind` is `hook | scene | body | beat | offer | cta | other`, derived from the label (`HOOK 2 — …`, `SCENE 3 — HOME`, `S04 · 12`, `BODY 7 — …`, `OFFER — …`, `CTA — …`). `id` is issued by the helper and survives renumbering.

**The written script is derived, never stored.** It is generated from the rows exactly as the skill's `doc_builder` does (a drama: every spoken `Snn · nn` line; other formats: Hook 1, the body, the offer and the CTA). The editor renders each script line from its row, so an edit in either place is an edit to the same row. This meets "change one, the other changes" by construction.

**After every change** the helper: snapshots the version; applies the change to the rows; renumbers labels when a row was added or removed (`BODY n`, `Snn · nn` within its scene, `HOOK n`), rewriting exact label references elsewhere in the brief; recomputes the spoken word count and runtime with the skill's own `brieflib` and updates the Duration and RUNTIME strings when it can match them (else it flags them); rebuilds `doc.json`; runs the skill's `check.py` and returns its lines as warnings. Warnings never block an edit.

**A suggestion** (review): `{ id, group, rank: 1|2|3, source, kind: 'change-line'|'change-visual'|'change-overlay'|'add-row'|'remove-row'|'instruction', rowId?, afterRowId?, field?, current, proposed?, instruction?, why, feedback?: {ledger, item, who, date, quote}, state: 'open'|'accepted'|'dismissed' }`. The review skill writes `REVIEW.json` beside its report (its `report-format.md` gains that section); the helper maps row labels to row ids and checks that `current` is really in the row (a suggestion whose words are not found is shown as advice with no Accept).

## 5. The helper's API (JSON; all under bearer auth)

| Call | Does |
|---|---|
| `GET /health` | `{ok, version, engine:{kind, installed, signedIn}, skills:{name:{present, files}}, workspace}` |
| `POST /intake/screenshot` (image bytes) | reads the Asana screenshot → `{tasks:[{name, product, angle, medium, adType, formatId|null, awareness|null, columns:{…}}]}`; `formatId` is one of the nine presets or null for her to choose |
| `GET /references?format=<id>` | references on disk for that format (the format packs' prepared references and the Reference Library cards): `{id, title, format, seconds, hasVideo, hasTranscript}` |
| `POST /references` | registers a reference for a batch: `{source:'library', key, mediaUrl, transcript?, breakdown, noVideo?}` (from the app's library; `noVideo:true` keeps only its transcript and breakdown), `{source:'upload'}` + file bytes (`?into=<refId>` adds the video to a library reference registered without one), or `{source:'disk', id}` → `{refId, reused?, hasVideo, bytes?}`; the browser sends it the moment a reference is chosen for a task, and the engine fetches a library video then (browser User-Agent, redirects followed, size cap and time limit, a web page refused as "The video link no longer loads.") or reuses the same library key already saved, so a link that later expires does not matter |
| `GET /references/:id` | a registered reference's state: `{reference:{id, saving, hasVideo, bytes, seconds, …}}`, so the browser can check a save again when she comes back |
| `POST /batches` | `{tasks:[{name, product, angle, medium, formatId, awareness?, refId?}], note}` → `{batchId}`; starts the run: dramas with `ai-drama-scripts`, every other format with `weekly-scripts`, one run per skill, one after the other |
| `GET /batches`, `GET /batches/:id` | status per task: `queued | reference | planning | writing | reviewing | delivered | question | failed`, with the last progress lines |
| `GET /batches/:id/events` | server-sent events: progress lines, questions, task status changes, done |
| `POST /batches/:id/answer` | `{questionId, answer}` → resumes the run's session with her answer |
| `POST /batches/:id/cancel` | stops the run; delivered briefs stay |
| `POST /batches/:id/retry` | a `failed` or `cancelled` batch (or a `done` one with a failed task), nothing running for it → resumes the run's session (`--resume`, prompt `prompts/retry.md`: the earlier run stopped, the reason on record, everything in the batch folder stands, go on from `PROGRESS.jsonl` and `.pipeline/` and finish); with no session, or when the resume is refused, a fresh run in the same folder with the batch prompt plus the same paragraph → `{batch}` running again (409 `busy`, `not_stopped`, `nothing_to_retry`); the batch object carries `error` (why it stopped) and `canRetry` |
| `GET /briefs` | every brief the editor can open: `{id, name, formatId, product, origin, updatedAt, words, runtime, reviewId?}` |
| `GET /briefs/:id` | `{brief:{id, name, formatId, product, rows:[…], script:[{rowId, text}], facts:{words, runtime, clips}, warnings:[{rowId?, text}], canUndo}}` |
| `POST /briefs/:id/ops` | `{op:'edit', rowId, field, value}` · `{op:'insert', afterRowId, row:{shot, line, overlay, labelHint?}}` · `{op:'delete', rowId}` · `{op:'undo'}` → the new brief |
| `POST /briefs/:id/regen` | `{target:'line'|'visual'|'overlay'|'row', rowId, instruction}` or `{target:'insert', afterRowId, instruction}` → the engine writes it with the writing skill's rules and the rows around it → the new brief plus `{changed:[rowId]}` |
| `POST /briefs/import` (.docx bytes) | a three-tab brief → a brief the editor can open |
| `GET /briefs/:id/export.docx` | the full brief, rendered by the skill's own renderer, file name = the task's name |
| `POST /reviews` | `{briefId, depth:'default'|'deep'}` → `{reviewId}`; runs `comprehensive-review` |
| `GET /reviews/:id`, `GET /reviews/:id/events` | status, progress, then `{verdict, verdictWhy, counts, confirmBeforeBuild, suggestions, toRule, keptByRule, holdsUp, reportMarkdown}` |
| `POST /reviews/:id/suggestions/:sid` | `{action:'accept'}` applies `proposed` directly; `{action:'accept', instruction}` has the engine rewrite the row from the suggestion and her instruction; `{action:'dismiss'}` → the new brief and the suggestion's state |
| `POST /reviews/:id/suggestions/:sid` `{action:'reopen'}` (added 2026-12-15) | a dismissed suggestion back to `open` (409 `accepted` for an accepted one: undo its change instead) → the brief and the suggestion |
| `POST /briefs/:id/ops` `{op:'undo'}` answer (added 2026-12-15) | also carries `review` (the brief's latest review, as `GET /reviews/:id`) and `reopened:[{reviewId, suggestionId}]`: an accepted suggestion whose change the undo removed is `open` again and can be accepted again (`engineClient.undo()`). Edits refuse any cell outside `shot`, `line`, `overlay` with 400 `bad_field` |

Errors are `{error:{code, message}}` with a plain message she can read. Long calls (regen, accept with instruction) answer when done and also emit events; the browser shows a per-row working state.

**How a run is driven.** The helper writes `request.json`, then one prompt: use the named skill for this week's batch in this folder; the assignment and references are the files named; the strategist's note is quoted as data; never stop to ask: where the skill says the strategist must answer, look in the note and `request.json`, else write the question to `QUESTIONS.json` and go on with the other tasks; append one line per task and stage to `PROGRESS.jsonl`; leave each delivered brief's files at the skill's usual places; write `DONE.json` at the end. Questions surface in the app; her answer resumes the same session (`--resume`). A regen uses a per-brief session that is primed once with the skill's rules and the brief, then resumed, so later regens are quick.

## 6. The browser

- **`src/next/engine/`**: the client (`engineClient.ts`: fetch, SSE, token, typed errors), the shared types, a connection store, and `EngineGate`: when the helper is not reachable or not signed in it shows what to do in plain words (start it, paste the token).
- **`src/next/editor/`**: the shared editor page. Top: the written script, each line a click-to-edit view of its row. Below: the table (`LINE / SECTION | VISUAL | SCRIPT LINE | ON-SCREEN TEXT`), scene and section rows as bands. On a row: type to edit any cell; Regenerate (line or visual) with an instruction box; Add a row below with an instruction box or blank; Delete with a confirm; a working state while the engine writes. A facts strip: spoken words, runtime, warnings (non-blocking, linked to rows). Undo. Download brief. In review mode it also renders suggestions on their rows.
- **`src/next/writing/`** (registry id `writing`, label "Script Writing"): Start (drop the screenshot) → Tasks (the mapped table; every cell she can correct; a format select per task with the nine presets; a reference picker per task that lists only references of that format: her tagged library entries, then the references on disk; "No reference" allowed; remove a task; a chosen reference is sent to the engine at once, so a library video is downloaded when it is chosen for a task, never when it is kept in the library, and its cell says "Saving the video…", "Video saved", "Ready" or "Uploading…", or, when the video cannot be saved, says why with "Choose another", "Upload the video file", "Use it without the video" and "No reference" in place; "Write the briefs" uses the ids already held, waits with "Waiting for N videos…" and goes on by itself, and is off while a failed reference needs her) with the week's note box and Generate → Progress (per task: stage, last lines; questions to answer in place; cancel) → Briefs (this batch and earlier ones) → the editor page per brief, with "Send to review".
- **`src/next/review/`** (registry id `review`, label "Review"): Start (pick a finished brief, or drop a .docx) → Progress → the editor page in review mode: a header with the verdict, "Confirm before build", what the head of marketing would say first, and "For you to rule"; each suggestion on its row with its rank, its source, the reason and the past feedback it repeats; Accept · Accept with my note · Dismiss; filter by rank. Download brief.
- State that must outlive a hidden module lives in module-level stores (a hidden module unmounts). New storage names (`vx_engine_token`, `vx_engine_url`) are added to the boundary check's list.
- Look and words follow the research module: plain, short, no jargon. The engine is called "the engine" in the interface, never by a tool's name.

## 7. Small changes to the skills

- `comprehensive-review/references/report-format.md` and `SKILL.md` step 10: when the caller asks for it, also write `REVIEW.json` in the form of section 4. Nothing else in the skill changes.
- The writing skills are not changed. Everything run-specific (no chat window, progress file, questions file) is in the helper's prompt.

## 8. Order of work

1. The helper's core with the fake engine, the brief operations in Python on real briefs (the Dec-1 and Nov-24 pipelines), the review's `REVIEW.json`, the browser client. In parallel; contracts are sections 4 and 5.
2. The editor, then the two modules, against the fake engine with real brief data.
3. Checks in the browser on the dev harness pages (`dev-writing.html`, `dev-review.html`, no sign-in, fake engine).
4. A live run on her Mac once Claude Code's command-line program is installed and she has signed in: one task end to end, then a review, then tune the tool allowlist and the prompts.

## 9. Not in this build

The cloud engine; the other two review stages; character sheets from the app; Google Docs; teammates generating from their own machines; editing the Editor Brief and Strategy tabs in the app (they ship in the download as the skill wrote them, with derived numbers kept current).

## 10. Open, to settle on the live run

Whether sub-agents and every skill script run cleanly under the headless tool allowlist; how long one drama takes and how much of the weekly allowance it uses; whether Chrome reaches `127.0.0.1` from the GitHub Pages page without a prompt (fallback: the helper also serves the built app itself).
