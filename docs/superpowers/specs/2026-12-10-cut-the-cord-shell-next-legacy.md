# Cut the cord: shell, next, legacy (2026-12-10)

## What the strategist asked for

On the live site, the left panel shows only the new modules (Daily Ad Research Agent, Reference Library). Everything that existed before sits under one dropdown, "Outdated modules", towards the bottom of the panel; opening it shows everything built so far, still usable. And not only in the panel: everything old must be completely separate from what gets built from now on, "engine, system, memory, everything". The old work "is not going to matter at all" for the new work; it is kept "in case we ever want to use them again", but "completely disconnected from any future modules... in the actual backend, engine-wise as well".

## The three areas

| Area | Folder | What it is | May import |
|---|---|---|---|
| Shell | `src/shell/` | Sign-in, Claude key entry, the frame and the left panel. Knows nothing about either engine. | `src/shell/**`, packages, and exactly two doors: `src/next/registry` and (by dynamic import only) `src/legacy/LegacyApp` |
| Next | `src/next/` | Everything built from now on: its own engine, config, storage, knowledge. | `src/next/**` and packages. Nothing else. |
| Legacy | `src/legacy/` | Everything that existed before: all old modules, prompts, the brain, the Factory, memory, the inspiration bank, old API client, old config. Frozen: kept working, not developed. | `src/legacy/**` and packages. Nothing else. |

`src/main.tsx` imports only `./index.css` and `./shell/Shell`. `src/index.css` stays where it is (the stylesheet with the design tokens is shared look, not engine).

## Moves (use `git mv`, whole directories, so relative imports inside each area stay valid)

Legacy (keep the same sub-structure under `src/legacy/`): `src/components/` (except the files listed under Shell and Next), `src/engine/`, `src/prompts/`, `src/brain/`, `src/knowledge/`, `src/autopilot/`, `src/factory2/`, `src/inspiration/`, `src/comments/`, `src/data/`, `src/hooks/`, `src/utils/` (except `hash.ts` if only the gate uses it), `src/config/`, `src/api/` (the old files: `claude.ts`, `metaProxy.ts`, `transcribe.ts`, `googleAuth.ts`, `googleDocs.ts`, and any other old file), `src/assets/`, `src/App.css`.

Next:
- `src/api/claudeAgent.ts`, `src/api/trendtrackProxy.ts` → `src/next/core/`
- new `src/next/core/models.ts` holding `RESEARCH_AGENT_MODEL` and `RESEARCH_AGENT_FALLBACK_MODEL` (remove them from the old `config/models.ts`, which returns to its state before commit 86a073a)
- `src/research/` → `src/next/research/` (engine, store, types, skills)
- `src/components/adresearch/` → `src/next/research/ui/`
- `src/components/modules/DailyAdResearch.tsx`, `ReferenceLibrary.tsx` → `src/next/research/`
- `src/dev/adResearchHarness.tsx` → `src/next/dev/adResearchHarness.tsx` (update `dev-adresearch.html`)
- new `src/next/registry.ts`: the list of new modules the shell shows: `{ id, label, icon, load: () => Promise<{ default: Component }> }` for `adresearch` and `reflibrary`, plus the props contract (`apiKey`, `accessCode`, `onOpen(id)`).

Shell: `src/components/PasswordGate.tsx`, `src/components/ApiKeyInput.tsx`, `src/utils/hash.ts` → `src/shell/` (if any legacy file imports one of them, leave a copy in legacy instead of a cross-area import and say so).

Old `src/App.tsx`, `src/components/AppShell.tsx` and `src/components/Sidebar.tsx` are replaced (see below) and deleted. The old `ModuleId` union in `engine/types.ts` loses `adresearch` and `reflibrary` (back to its state before commit 86a073a).

Scripts under `scripts/` that name old `src/...` paths (render-ugc-docx, preprocess-sales-data, preprocess-reviews, test-google-docs-requests, smoke-v2-ecom, snapshot-v2-prompts and any other) get their paths updated to `src/legacy/...`. `scripts/dev/*` belong to Next and keep working.

## Legacy entry: `src/legacy/LegacyApp.tsx`

The old `App.tsx` minus sign-in, key entry and the frame. Default export `LegacyApp({ apiKey, active, onNavigate, resetToken, visible })`:
- `active: LegacyTarget` where `LegacyTarget = ModuleId | 'home'` (the old union); `onNavigate(target)` is called for every internal navigation the old app did (Home's shortcuts, "write script from angle", "open the Factory" from the tour, each module's Back) so the shell's panel stays in step.
- It owns everything the old App owned after the key screen: `useAnalysis`, the upload and processing screens, the processing-to-dashboard transition, `conceptAngleContext`, and the same render chain with the same props for every old module. Behaviour of every old module is unchanged.
- `resetToken` (a number): when it changes, show the upload screen (the old panel's "Upload new data" link).
- `visible`: when false, render nothing but keep state (the shell keeps LegacyApp mounted after its first load so an uploaded dataset is not lost when she visits a new module).
- The boot that `main.tsx` used to run for the old engine (`installBrainDevTools()`, the `ensureFreshVoCIndex` pre-warm) moves here and runs once, when this module is first loaded. Nothing of the old engine runs before that.
- It never receives the access code and never imports from Shell or Next.

## Shell: `src/shell/Shell.tsx`, `ShellSidebar.tsx`, `legacyModuleList.ts`

- States: sign-in → key entry → app. After the key screen the app opens on the Daily Ad Research Agent. The shell holds the Claude key (sessionStorage `claude_api_key`, same name as before) and the access code (the typed password, in memory only), and passes the key to both areas and the access code to Next only.
- New modules are rendered through `src/next/registry` with `React.lazy` + `Suspense`. Legacy is `React.lazy(() => import('../legacy/LegacyApp'))`, loaded the first time an outdated module is opened, then kept mounted (`visible` false when a new module is showing).
- Left panel, top to bottom: the app name; the two new modules as the only primary items; free space; then, towards the bottom, a disclosure labelled "Outdated modules" (collapsed by default; its open state remembered in localStorage `vx_shell_outdated_open`; it opens by itself when an outdated module is active). Open, it lists every old destination in the old order and grouping (Home, then Creative with Briefing and Context Hub, then Insights), visibly quieter than the two new modules, scrollable if long, with the old "Upload new data" link at its end. The list is static data in `src/shell/legacyModuleList.ts` (ids, labels, icons, grouping copied from the old Sidebar) so showing it does not load the old code.
- Same visual language as today (cream, navy, the existing panel's look). Plain text, no exclamation marks.
- Dev harness for the shell: `dev-shell.html` + `src/shell/dev/shellHarness.tsx`, DEV only (render a plain message otherwise; Vite builds `index.html` only, so it never ships). It renders the Shell already signed in, with the test key `sk-ant-local-test` and access code `local-dev-access`, through a `devSession` prop that `Shell` honours only when `import.meta.env.DEV` is true and that `main.tsx` never passes. `?fake=1` sets the two DEV overrides as the module harness does.

## The boundary is enforced, not just documented

`scripts/check-boundaries.mjs` (Node, no dependencies): reads every `.ts`/`.tsx` under `src/`, extracts static imports, re-exports and dynamic `import()` specifiers, resolves the relative ones, and fails with a clear list when a rule in the table above is broken. It also fails if a file in `src/next/` names a legacy storage (`viasox_creative_memory`, `viasox_inspiration`, `viasox_comment_analyses`, `viasox_comments`, `viasox_v2`, any other IndexedDB or localStorage name the old code uses: collect them from the old code) or a file in `src/legacy/` names `viasox_ad_research`. Wire it into `npm run build` (after `tsc -b`, before `vite build`), so a broken boundary blocks the deploy, and into `npm run lint`.

## Separation at run time (what "engine-wise" means here)

- Different code: the entry chunk and the Next chunks contain no legacy code; the legacy code is in chunks fetched only when an outdated module is opened. Check in `dist/` after a build (for example: no legacy prompt text in the entry and Next chunks; no `record_ad_breakdown` in the legacy chunks).
- Different engine: Next calls Claude only through `src/next/core/claudeAgent.ts`; it uses none of the old prompts, brain, memory, models config or API client.
- Different memory and storage: Next uses only its own stores (`viasox_ad_research` today); it never reads the old creative memory, inspiration bank, comment bank or brain flags, and the old code never reads Next's.
- Different servers: Next uses the `trendtrack-proxy` Worker; the old Workers (`meta-proxy`, `transcribe-proxy`, `proxy`) belong to legacy.
- Shared on purpose, and only this: the sign-in, the Claude key the user typed, and the stylesheet.

## Docs

`CLAUDE.md`: a short section at the top stating the three areas and the rule (never import across; never reuse old prompts, brain or memory in new work; legacy is frozen), the Map updated to the new paths, the "adding a module" invariant rewritten for Next (`src/next/registry.ts`). `docs/ARCHITECTURE.md`: paths updated, a section on the split.

## Checks before it ships

`npm run build` (with the boundary check) and lint; every old destination opened once through the shell harness with no console error and the same first screen as before; the legacy chunk fetched only on first use; the research flow against the local fakes still passes end to end.
