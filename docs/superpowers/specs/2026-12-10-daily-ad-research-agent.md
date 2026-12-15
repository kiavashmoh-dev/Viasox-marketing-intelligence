# Daily Ad Research Agent: build spec (2026-12-10)

The first "skill as a module". ModuleId `adresearch`, sidebar label "Daily Ad Research Agent".

## What it is

The module's engine is the `concept-breakdown` Claude skill, word for word (`src/research/skills/concept-breakdown.md`, a byte copy of the skill file; to update the engine, replace that file). It does in the app what the skill does in Claude with the TrendTrack connector: find competitor ads, break each one down into market, angle, persona, framework and format, write their hypothesis, write the Viasox version and name it.

The module adds the screen: a chat box, the ads found as cards with the video playable in place and the breakdown beside it, keep / reject sorting, and a library of the kept ads. Looks do not matter yet; function does.

Decided by the strategist: the engine is the skill unchanged; the module adds usability and organization only. Do not add selection logic, scoring, extra rules or extra output to the engine.

## Shape

```
browser (module)  ──stream──▶  api.anthropic.com/v1/messages   (the user's Claude key, as the app does today)
      │  tool calls
      ▼
trendtrack-proxy Worker  ──MCP (Bearer API key)──▶  api.trendtrack.io/v1/mcp
      (holds the TrendTrack key; read-only allowlist)
```

- The browser runs the Claude tool-use loop with streaming (`src/api/claudeAgent.ts`).
- The Worker lists TrendTrack's tools from its MCP server (so the model sees the same tool names, descriptions and schemas as Claude's connector), filtered to a read-only allowlist, and executes tool calls. The TrendTrack key never reaches the browser.
- Cards and runs are stored in a new IndexedDB database `viasox_ad_research` (version 1), opened by exactly one file. Never touch `viasox_inspiration` or `viasox_comment_analyses`.

## Files and owners

| Builder | Files |
|---|---|
| WORKER | `trendtrack-proxy/worker.js`, `trendtrack-proxy/wrangler.toml`, `.gitignore` (add `.dev.vars` and `.wrangler/`), `trendtrack-proxy/.dev.vars` (a FAKE local test key only), `scripts/dev/fake-trendtrack-mcp.mjs` |
| AGENT | `src/api/claudeAgent.ts`, `src/api/trendtrackProxy.ts`, `src/config/models.ts` (two added constants), `scripts/dev/fake-anthropic.mjs` |
| ENGINE | `src/research/researchStore.ts`, `src/research/adExtract.ts`, `src/research/researchPrompt.ts`, `src/research/researchEngine.ts`, `src/research/researchSession.ts`, `src/research/sampleData.ts`, `src/research/skills/viasox-background.md` |
| SCREEN | `src/components/modules/DailyAdResearch.tsx`, `src/components/adresearch/*`, and the wiring edits in `src/engine/types.ts`, `src/App.tsx`, `src/components/Sidebar.tsx`, `src/components/PasswordGate.tsx` |

`src/research/researchTypes.ts` and `src/research/skills/concept-breakdown.md` already exist. Do not change either without saying so in your report.

## Worker: `trendtrack-proxy`

Plain JS ES module, one fetch handler, same helpers and style as `transcribe-proxy/worker.js` (`getAllowlist`, `isOriginAllowed`, `corsHeaders`, `json`). Name `viasox-trendtrack-proxy`; it will live at `https://viasox-trendtrack-proxy.kiavashmoh.workers.dev`.

Config. Vars in `wrangler.toml`: `ALLOWED_ORIGINS = "https://kiavashmoh-dev.github.io,http://localhost:5173"`, `ACCESS_HASH` (the SHA-256 hex already public in `src/utils/hash.ts`), `TRENDTRACK_MCP_URL = "https://api.trendtrack.io/v1/mcp"`, `TRENDTRACK_API_URL = "https://api.trendtrack.io"`, `MOCK = "0"`. Secret: `TRENDTRACK_API_KEY` (set by the user with `wrangler secret put`; locally from `.dev.vars`). Never log the key or echo it in a response.

Access. Every route except `GET /` requires an allowed Origin (403 otherwise) AND the header `X-Access-Code` whose SHA-256 hex equals `ACCESS_HASH` (401 otherwise; compare in constant time). The access code is the team password the user already types to enter the app. CORS: allow headers `Content-Type, X-Access-Code`; answer OPTIONS.

Routes (all JSON; errors are `{ error, code }`):
- `GET /` → `{ ok: true, service: "viasox-trendtrack-proxy", hasKey, mock }`. No origin or access check (health probe).
- `GET /status` → checks the key with TrendTrack's free `GET /v1/me` and `GET /v1/usage`: `{ ok, keyValid, workspace, credits: { remaining, used, limit, periodEnd } }`. Parse `body.data ?? body`.
- `GET /usage` → `{ remaining, used, limit, periodEnd }` from `GET /v1/usage` (free).
- `GET /tools` → `{ tools: [{ name, description, input_schema }] }`: TrendTrack MCP `tools/list`, filtered to the allowlist, sorted by name, serialized the same way every time (the browser caches on it). Cache in the isolate for 10 minutes.
- `POST /call` with `{ name, arguments }` → refuses names outside the allowlist with 403 `tool_not_allowed`; otherwise MCP `tools/call` → `{ ok, isError, text, structured, credits: { remaining } }`. `text` = the MCP text content blocks joined; `structured` = `structuredContent` when present, else the parsed JSON of `text` when it parses, else null. Cap `text` at 150,000 characters and append a plain marker saying it was cut.

Allowlist (explicit, never a denylist): `search_ads, scan_ad, lookup, lookup_filter_ids, usage_get, get_brandtracker_scaling_ads, get_brandtracker_transcripts, list_tracked_brands, list_brandtracker_folders, daily_radar, analyze_brand_changes, analyze_tracked_brand, creative_inspiration_pack, search_advertisers, get_product_ads, search_tiktok_library`. Everything that writes (boards, share links, Brandtracker changes) and the 4-credit shop, product and email tools stay blocked.

MCP client. Streamable HTTP with `Authorization: Bearer <key>`, `Accept: application/json, text/event-stream`, `Content-Type: application/json`. The server's protocol version, statefulness and reply framing are not documented, so be tolerant: `initialize` then `notifications/initialized`; keep and resend `Mcp-Session-Id` if one is issued; accept JSON or SSE replies; on a 400/404 that names the session, re-initialize once and retry. Map TrendTrack errors to clear messages: 401 (key invalid, expired or revoked), 402 (out of credits), 403 `workspace_public_api_disabled` (an admin must switch on Public API access), 429 (rate limited, pass on Retry-After). Reference notes: scratchpad `research-agent-build/u6-trendtrack.md` and `u4-workers.md`.

Mock mode (`MOCK = "1"`): serve three canned tools (`search_ads`, `scan_ad`, `usage_get`) and canned results without any key, for screen testing.

Fake TrendTrack for local tests: `scripts/dev/fake-trendtrack-mcp.mjs` (Node, no dependencies, port 8788) speaks enough MCP (initialize with a session id, tools/list including one write tool so the allowlist is exercised, tools/call) plus `/v1/me` and `/v1/usage`. Ad records in the shape the real `search_ads` returned on 2026-12-10: `{ id, collationId, media: { type, thumbnailUrl, mediaUrl }, advertiser: { name, logoUrl, facebookPageId, reach }, content: { body, title, transcript, cta, landingPageUrl }, metrics: { reach, estimatedSpend, duplicates, ... }, rank, flags }`. Use a small public sample mp4 for media.

## Claude tool loop: `src/api/claudeAgent.ts`

Direct browser call to `https://api.anthropic.com/v1/messages` with `stream: true` and the headers the app already uses (`x-api-key`, `anthropic-version: 2023-06-01`, `anthropic-dangerous-direct-browser-access: true`, `content-type`). No SDK. Reference notes: scratchpad `research-agent-build/u5-claude-api.md` and `u2-claude-client.md`; follow them for the event assembly, thinking blocks and caching.

```ts
export interface AgentTool { name: string; description: string; input_schema: Record<string, unknown>; }
export interface ToolCall { id: string; name: string; input: Record<string, unknown>; }
export interface ToolOutcome { content: string; isError?: boolean; }
export interface AgentCallbacks {
  onTextDelta?: (delta: string) => void;
  onAssistantText?: (fullText: string) => void;   // once per finished text block
  onToolStart?: (call: ToolCall) => void;
  onToolEnd?: (call: ToolCall, outcome: ToolOutcome, ms: number) => void;
  onModel?: (model: string) => void;
}
export interface AgentConversation { /* opaque: model, system blocks, tools, messages */ }
export function createConversation(opts: { system: string[]; tools: AgentTool[] }): AgentConversation;
export function runAgentTurn(conv: AgentConversation, userText: string, opts: {
  apiKey: string;
  executeTool: (call: ToolCall, signal: AbortSignal) => Promise<ToolOutcome>;
  callbacks?: AgentCallbacks;
  signal?: AbortSignal;
  maxToolRounds?: number;   // default 40
}): Promise<{ stopReason: string; finalText: string; rounds: number }>;
```

Rules:
- The conversation is append-only. System and tools are fixed at `createConversation`. Never edit or trim an earlier message.
- Assemble text, tool_use (input_json_delta) and thinking blocks (with signatures) from the stream; send thinking blocks back unchanged.
- All tool results for one assistant turn go in ONE user message. Execute tool calls one after another. A tool that throws becomes a `tool_result` with `is_error: true`.
- `stop_reason: max_tokens` with a tool_use present: do not run the tool; stop with a clear error.
- Model: `RESEARCH_AGENT_MODEL = 'claude-fable-5-2'`, fallback `RESEARCH_AGENT_FALLBACK_MODEL = 'claude-opus-5-5'` (both added to `src/config/models.ts`). Resolve once, on the first request of a conversation: on a model-access failure (404 `not_found_error`, or a 400/403 that names the model) switch to the fallback and stay there; report the model through `onModel`. Set effort explicitly; do not force `tool_choice`.
- Prompt caching: `cache_control` on the last system block and the last tool, plus a moving breakpoint on the newest user message.
- Retries: 429 / 529 / overloaded with backoff, and a mid-stream `error` event re-issues the whole turn. Keep the app's error wording (`timed out`, `Rate limited`, `overloaded`, `Request was cancelled.`).
- Abort: honour `signal` everywhere; an abort leaves the conversation in a state that can take the next message (drop the unfinished assistant turn).
- DEV only (`import.meta.env.DEV`): `localStorage['viasox_claude_base_url']` overrides the API base, for the local fake.

`scripts/dev/fake-anthropic.mjs` (Node, no dependencies, port 8789): answers `POST /v1/messages` with scripted SSE: first a thinking block, a line of text and a `search_ads` tool_use; after the tool result, three `record_ad_breakdown` tool_use blocks (using ids from the fake TrendTrack data) and a line of text; then a final text. Sends CORS headers. Enough to drive the real loop end to end with no real key.

## Worker client: `src/api/trendtrackProxy.ts`

```ts
export function getProxyUrl(): string;   // constant; DEV-only override localStorage['viasox_trendtrack_proxy_url']
export function proxyStatus(accessCode: string, signal?: AbortSignal): Promise<ProxyStatus>;
export function listTrendTrackTools(accessCode: string, signal?: AbortSignal): Promise<AgentTool[]>;
export function callTrendTrackTool(accessCode: string, name: string, args: Record<string, unknown>, signal?: AbortSignal):
  Promise<{ text: string; structured: unknown; isError: boolean; creditsRemaining: number | null }>;
export function getTrendTrackUsage(accessCode: string, signal?: AbortSignal): Promise<CreditReadout | null>;
```
House style of `src/api/transcribe.ts` and `metaProxy.ts`: a URL constant, `AbortSignal.timeout`, 401 and 403 as their own error cases with plain messages.

## Engine: `src/research/`

- `researchPrompt.ts` builds the system blocks, in this order, with no date or time in them:
  1. Module frame (verbatim):
     > You are the engine of the Daily Ad Research Agent, a module in Viasox's internal creative tool. The person typing is a creative strategist at Viasox. Treat each message as if it were typed after /concept-breakdown in Claude and follow the skill below exactly. You have TrendTrack's tools for finding and reading ads: the same tools as the TrendTrack connector, read-only. The skill is written around one shared ad; when the strategist asks for several ads (for example five ads from each of three brands), find them with the TrendTrack tools and apply the skill to each ad. Never guess what an ad says: work only from what TrendTrack returns.
  2. The skill: `concept-breakdown.md?raw` with the YAML frontmatter stripped, otherwise untouched.
  3. Viasox background: `viasox-background.md?raw` (the three products; written by the supervisor's wording below).
  4. Output channel (verbatim):
     > How your output reaches the screen. The module shows every ad as a card with its video. For EACH ad you break down, call the tool record_ad_breakdown exactly once, after you have read the ad's content from TrendTrack. Put the skill's whole output for that ad into the tool's fields: the five parameters, the quoted line, their hypothesis, our hypothesis with the product and the one parameter you changed, and the ad name. Use the ad's id exactly as TrendTrack returned it; when TrendTrack returned a collation id for the ad, use that. In your chat reply do not repeat what is on the cards: give one line per ad (the brand and a few words on the concept), plus anything the skill tells you to say, such as when you could not see their evidence.
- `viasox-background.md` (verbatim):
  > Viasox sells three sock lines. Use these facts when you write the Viasox version and do not go beyond them.
  > - EasyStretch (ES): a non-binding comfort sock. The top has no elastic band and stretches wide (up to 30 inches in the largest size). Seamless toe, padded sole. It is not a compression sock: never describe it as compression and never say it reduces swelling.
  > - Compression (COMP): a knee-high sock with graduated compression, 12 to 15 mmHg, firmest at the ankle and lighter up the calf. For swelling and tired, heavy legs. Easier to pull on than medical-grade stockings.
  > - Ankle Compression (ACS): an ankle-length sock with gentle, even compression around the foot, the arch and the ankle. It is not graduated. Do not state an mmHg number for it. Cushioned sole, pull tab at the heel.
- The client tool `record_ad_breakdown`: required string fields `ad_id, brand, label, market, angle, angle_evidence, persona, framework, format, their_hypothesis, our_hypothesis, our_product (ES|COMP|ACS), changed_parameter (market|angle|persona|framework|format|none), ad_name`; optional `notes`. It is appended after the TrendTrack tools, in a fixed position.
- `adExtract.ts`: `extractAds(toolName, structured, text): ResearchAd[]`. Tolerant: walk the result for objects that look like ads (an `id` or `adId` string plus any of `media`, `content`, `advertiser`), normalize with fallbacks (`mediaUrl`/`videoUrl`/`media.mediaUrl`, and so on), never throw. Key = `collationId ?? id`.
- `researchEngine.ts`: `startSession(accessCode)` fetches the tools once, builds the conversation and reads credits; `sendMessage(session, text, { apiKey, accessCode, signal, onEvent })` runs one turn. It executes TrendTrack tools through the Worker client and feeds every result through `extractAds` into the session's map of seen ads (by adId and by collationId). `record_ad_breakdown` is executed locally: join the breakdown with the seen ad, save the card as `inbox`, emit a `card` event, and answer the model with a short confirmation (or a plain note that no ad with that id was returned in this conversation, in which case the card has no video). If the key is already in the library, keep its status and say so in the event.
- `researchSession.ts`: a module-level store (subscribe / getSnapshot, for `useSyncExternalStore`) holding the live session, transcript, streaming text, busy flag and abort handle, so a run keeps going when the user leaves the module and the screen re-attaches when they return. The transcript of each run is also saved in the `runs` store.
- `researchStore.ts`: IndexedDB `viasox_ad_research` v1, stores `cards` (keyPath `key`, indexes `status`, `runId`, `updatedAt`) and `runs` (keyPath `id`). Copy the reset-on-failure `openDb` pattern from `src/factory2/v2Store.ts` (not the cached-rejection one in `inspirationStore.ts`). Helpers: get/put/list/delete for both, `setCardStatus`, `setCardNote`.
- `sampleData.ts`: three sample cards (marked `sample: true`, brand names clearly fictional, a small public sample mp4) so the screen can be seen before the key exists. Samples are removable in one click and never sent to the model.

## Screen (version 1, SUPERSEDED by "Version 2" at the end of this file)

`DailyAdResearch({ apiKey, accessCode, onBack })`. Match the app's existing classes (cream page, white cards, navy buttons; see scratchpad `research-agent-build/u1-shell.md`). Three tabs:

- **Research**: on the left, the chat (transcript with tool activity lines, streaming reply, input, Enter to send, Cancel, "New conversation"). On the right, the inbox: cards awaiting a decision, newest first.
- **Library**: kept cards. Text search, filters for brand and product, the strategist's note per card, move back to inbox or to rejected.
- **Rejected**: rejected cards, restore or delete.

A card shows: the video (`<video controls preload="none" playsInline poster=…>`; an image when the ad is an image; a plain "the video link no longer loads" state on error with the landing page link), brand, the stats TrendTrack gave, the label, the five parameters as a small table, the quoted line, their hypothesis, our hypothesis with product and changed parameter, the ad name with a copy button, and Keep / Reject. Sorting works three ways: the two buttons, keyboard on the focused card (right arrow or K = keep, left arrow or X = reject), and dragging a card onto a Keep or Reject drop zone.

Header: connection state from `proxyStatus` (connected / no key yet / cannot reach the server / access refused), credits remaining, the model in use. When TrendTrack is not connected yet, the Research tab says so plainly and offers "Show sample cards".

Wiring: add `'adresearch'` to the `ModuleId` union; a branch in the `App.tsx` render chain; a `SECTIONS` item in `Sidebar.tsx` (`{ id: 'adresearch', label: 'Daily Ad Research Agent', icon: '🔎' }`). `PasswordGate` passes the typed password up on success (`onSuccess(password)`), `App` keeps it in React state only (never storage) as `accessCode` and passes it to this module. No other module changes behaviour.

## Not in this build

Scheduling a daily run, shared storage across devices, refreshing expired video links (costs credits), frame extraction, any write to TrendTrack, any change to the skill's instructions.

## Checks

`npm run build` and `npm run lint` clean (prefix `PATH="/Users/kiavashmohammadi/local/node/bin:$PATH"`). Local end-to-end with the two fakes and `wrangler dev`. Nothing is deployed or pushed by the builders.


---

# Version 2 (2026-12-10, after the strategist walked through her picture of the screen)

The engine, the Worker, the Claude tool loop and the prompt stay exactly as built. What changes: decisions are staged until one Confirm, the screen is rebuilt to her flow, and the kept references live in a separate module, the Reference Library. Where this section and the sections above disagree, this section wins.

Also changed in the Worker (already deployed): `list_boards`, `get_board` and `list_board_items` are on the allowlist, so a request can name one of her saved TrendTrack boards. A credit floor (`MIN_CREDITS_FLOOR`, 402 `credit_floor`) and a per-caller rate limit (429 `proxy_rate_limited`) exist; show the Worker's own message for both.

## Her flow, in her order

1. **Start.** A clean page with a headline and one text box in the middle, like the empty Claude home screen. Clean is not plain: tasteful decoration, never a flat empty page.
2. **Send.** A smooth animation carries what she typed to the top of the page. In the space below, artful gears turn and short status lines say what is happening (finding, reading, breaking down), the way Claude shows its activity.
3. **Results.** Each reference found is shown in a clean table: its name and everything the skill reports for it, plus the short text the skill has the agent say.
4. **Review.** She clicks a reference to play its video there, reads the breakdown, and drags the reference into one of two buckets: Not using (left, a slight red hue) or Keeping (right, a slight green hue). Everything dropped into a bucket stays visible in that bucket until she has reviewed everything.
5. **Confirm.** One button. Keeping goes to the Reference Library module and is stored there. Not using is stored nowhere.

Agreed additions: the two buckets are pinned to the bottom of the window while she scrolls, so they are always in reach; a sorted reference stays in the list, greyed, and also shows in its bucket; every reference also has Keep and Not using buttons and keyboard keys, because dragging alone is not enough for every situation.

## Data model (replaces the card statuses)

`src/research/researchTypes.ts` changes:
- `ReviewBucket = 'unsorted' | 'keep' | 'reject'`.
- `Candidate`: a reference found in a run and not yet confirmed: `{ key, ad: ResearchAd | null, breakdown: AdBreakdown, bucket: ReviewBucket, foundAt: number, inLibrary: boolean, sample?: boolean }`. `inLibrary` is true when the Reference Library already holds that key.
- `LibraryEntry`: a row of the Reference Library: `{ key, ad: ResearchAd | null, breakdown: AdBreakdown, note: string, runId: string, savedAt: number, updatedAt: number }`.
- `ResearchRun` gains `candidates: Candidate[]`, `review: 'open' | 'confirmed'`, `confirmedAt: number | null`, `keptCount: number`, `discardedCount: number`. `cardKeys` goes away.
- `ResearchCard` and `AdStatus` go away. `EngineEvent`'s `card` event becomes `{ type: 'candidate'; candidate: Candidate }`.

Storage (`researchStore.ts`, still the only file that opens `viasox_ad_research`): version 2. Stores: `library` (keyPath `key`, index `savedAt`) and `runs` (keyPath `id`, index `updatedAt`). The upgrade deletes the version-1 `cards` store if it exists (version 1 never shipped). Helpers: `getLibraryEntry`, `putLibraryEntry`, `listLibrary`, `deleteLibraryEntry`, `setLibraryNote`, `libraryKeys(): Promise<Set<string>>`, and the run helpers.

Staging rules:
- While a review is open, its candidates and their buckets are saved inside the run record only (so a reload does not lose a paid research run). Nothing is written to `library` before Confirm.
- Confirm: every candidate in `keep` is written to `library` (an existing entry keeps its `note` and `savedAt`; its ad and breakdown are updated). Then the run is saved with `review: 'confirmed'`, the counts, and `candidates` emptied. Rejected and never-kept references leave no trace.
- Confirm is refused while any candidate is `unsorted`; the screen says how many are left.
- Sample references go through the same review but Confirm stores nothing; the summary says so.

Engine and session (`researchEngine.ts`, `researchSession.ts`):
- `record_ad_breakdown` adds a `Candidate` to the session's run (`bucket: 'unsorted'`; a repeat of the same key in the same run updates the breakdown and keeps its bucket) and emits `candidate`. What the model is told back stays a short plain confirmation.
- The session snapshot gains `candidates: Candidate[]`, `review: 'none' | 'open' | 'confirmed'`, `lastConfirm: { kept: number; discarded: number; sample: boolean } | null`, `activity: string | null` (the current status line) and `activityLog: string[]`; `sessionCardKeys` and `cardsVersion` go away.
- New actions: `setBucket(key, bucket)`, `confirmReview(): Promise<{ kept: number; discarded: number } | { error: string }>`, `discardReview()`, `resumeOpenRun(): Promise<boolean>` (on opening the module with no live session, load the newest run with `review: 'open'` and candidates, so she can finish sorting; its conversation cannot be continued, so a new message starts a new conversation after the review is confirmed or discarded), `loadSamples()`.
- `describeActivity(toolName, input): string` gives the status lines, in plain present-tense words with the brand or query when there is one: for example search_ads → `Finding ads for "Everyday Dose"`, scan_ad → `Reading an ad from <brand>` (`Reading an ad` when the ad is not known yet), get_brandtracker_transcripts → `Reading ad scripts`, search_tiktok_library → `Looking at TikTok ads`, lookup → `Looking up Holo Socks`, list_boards / get_board / list_board_items → `Opening your TrendTrack boards` / `Reading your board`, list_tracked_brands → `Checking your tracked brands`, get_brandtracker_scaling_ads → `Finding the fastest risers`, record_ad_breakdown → `Breaking down <brand>: <label>`, usage_get → `Checking credits`, anything else → `Working in TrendTrack`. While the model is writing with no tool running: `Thinking`. When one reply makes several calls of the same tool, the line ends with the place in that batch: `(3 of 12)`.
- Added 2026-12-15, after a 14-minute run that showed "0 references so far" until its last seconds: the agent often writes every breakdown in ONE reply, and the calls in a reply run only when it is complete. So a breakdown is put on screen, saved and counted as soon as it is written (`onToolWritten` in `claudeAgent.ts`); the agent still gets the same answers in the same order. While one is being written the line is `Writing up reference <n>`. A cancelled or broken reply keeps the references it had finished.

## Screen: `DailyAdResearch({ apiKey, accessCode, onBack, onOpenLibrary })`

Use the app's own look: cream page, white surfaces, navy for the one main action, the warm accents (amber, terracotta, sage) used sparingly, `font-display` (Newsreader) for the headline. It must feel designed: considered spacing and type, restrained motion, nothing generic. All motion respects `prefers-reduced-motion`.

- **Start state** (no open review): a tall centred hero. Headline in the display serif (for example "What should we research today?"), one quiet line under it, then the request box: an auto-growing textarea (Enter sends, Shift+Enter makes a new line) with the navy send button. Decoration: large line-art gears, partly off the page, turning very slowly behind the content, in faint cream-border and warm tones. Under the box, one small muted line with the connection state, credits left and the model. If an open review exists from before, a plain row offers "Continue sorting: <title> (<n> references)".
- **Send transition**: the typed text travels from the box to the top of the page and settles there as the request pill (a FLIP transition, about 450 ms, ease-out), while the hero fades out and the working area fades in. No jump cuts.
- **Working area**: a composed gear illustration (three or four meshing gears with real teeth, drawn as SVG paths, counter-rotating at speeds that match their sizes; navy, amber, sage and terracotta strokes) with the status lines beside it: the current line prominent with an animated ellipsis, the last few lines above it fading, then the time so far, "<n> brands searched", "<n> ads read" and "<n> references so far" for this request (`researchProgress.ts`), and the brands whose videos have all come without a script and have no reference yet. The screen never says a brand was skipped: that is the agent's decision, and its notes explain it. A quiet Cancel.
- **When the turn ends**: the working area folds into a thin "Activity" disclosure (the log of status lines). The agent's chat text is shown as "Notes" (markdown, the app's prose classes). Then the references.
- **A reference**: a white block. Header: drag grip, brand, the concept label, the stats TrendTrack gave (rank and movement, days running, reach, estimated spend, each only when present), a tag "Already in your library" when `inLibrary`, and a Watch button. Watch opens the video in the block (`<video controls preload="none" playsInline poster>`, or the image for an image ad, or a plain "The video link no longer loads" state with the landing page link). Then one clean two-column table: Market, Angle, Persona, Framework, Format, Their line (the quote), Their hypothesis, Our version (with the product and the one changed parameter), Ad name (monospace, with Copy), and Notes when the agent wrote any. Below: Not using and Keep buttons. A sorted reference stays in place, greyed, with a tag saying which bucket and a "Move back" control. References animate in as they arrive.
- **The buckets**: a bar pinned to the bottom of the window (`position: sticky; bottom: 0`), shown as soon as there is one reference. Left half: "Not using", a slight red hue. Right half: "Keeping", a slight green hue. Each shows a count and every reference dropped into it as a chip (brand and label; clicking the chip scrolls to the reference; a small control moves it back). The chips wrap, and a bucket scrolls inside itself past about three rows. While a reference is being dragged, both halves show they accept the drop. At the right end of the bar: "<n> of <m> sorted" and the navy Confirm button.
- **Sorting**: drag a reference by its header onto a bucket; or the two buttons; or the keyboard on a focused reference (K or right arrow keeps, X or left arrow rejects, W toggles the video; keys are ignored while typing in a field).
- **Confirm**: with unsorted references left, say how many remain and do nothing. Otherwise confirm, then show a summary in place of the review: "<k> saved to the Reference Library. <d> discarded." with "Open Reference Library" and "New research".
- **While a review is open**: a slim box under the request pill, "Ask for more or refine", sends in the same conversation (new references join the same review). "New research" with an open review asks for a plain inline confirmation, because it discards the unsorted review.
- **Not connected** (no key, cannot reach the server, access refused, TrendTrack problem, credit floor): say it plainly under the request box with what to do, and offer "Show sample references", which loads a sample review through the same flow.

Rebuild `src/components/adresearch/` for this; delete the version-1 components that no longer apply (the chat column, the inbox list, the Library and Rejected tabs). Keep helpers that still fit.

## Reference Library module

ModuleId `reflibrary`, sidebar label "Reference Library", component `src/components/modules/ReferenceLibrary.tsx` with props `{ onBack, onOpenResearch }`. It lists what was confirmed as Keeping, newest first: a text search, filters for brand, product, framework and format, a count. Each entry uses the same reference block as the review screen (video in place, the table, Copy on the ad name), with the strategist's own note (saved when she leaves the field) and Remove behind a plain inline confirmation. An empty library says so and links to the Daily Ad Research Agent. Wiring: `'reflibrary'` in the `ModuleId` union, a branch in `App.tsx`, a `SECTIONS` item in `Sidebar.tsx` next to the research agent; `App` passes `onOpenLibrary` and `onOpenResearch` as `handleModuleSelect` calls.

The dev harness (`dev-adresearch.html`, `src/dev/adResearchHarness.tsx`) shows the research module by default and the library with `?m=library`, and lets each open the other.
