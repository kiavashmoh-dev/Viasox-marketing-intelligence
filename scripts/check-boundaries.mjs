#!/usr/bin/env node
/**
 * check-boundaries.mjs — enforces the split of src/ into three areas
 * (spec: docs/superpowers/specs/2026-12-10-cut-the-cord-shell-next-legacy.md).
 *
 *   src/shell/   sign-in, key entry, the frame and the left panel.
 *                May import src/shell/**, packages, and exactly two doors:
 *                src/next/registry (static or dynamic) and
 *                src/legacy/LegacyApp (dynamic import() only).
 *   src/next/    everything built from now on. src/next/** and packages only.
 *   src/legacy/  everything that existed before, frozen. src/legacy/** and
 *                packages only.
 *   src/main.tsx imports packages, ./index.css and ./shell/Shell only.
 *   src/index.css is the shared stylesheet (look, not engine): any area may
 *   import it.
 *
 * Dev harnesses (src/shell/dev, src/next/dev) follow their area's rules.
 *
 * It also fails when a file in one engine names the other engine's storage
 * (IndexedDB database names, localStorage / sessionStorage keys), using the
 * lists below. Comments are ignored for that check; code and strings count.
 *
 * Node built-ins only. Exit 0 with one summary line, or exit 1 with a list
 * of violations (file:line).
 *
 * Run: node scripts/check-boundaries.mjs   (also part of npm run build / lint)
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// ─── Storage names ──────────────────────────────────────────────────────────
// Collected 2026-12-10 from indexedDB.open(...), localStorage and
// sessionStorage calls in each tree. A name ending in "." is a key prefix.
// When an area adds a storage name, add it here.

/** Storage the old code (src/legacy) owns. Next must never name these. */
const LEGACY_STORAGE = [
  // IndexedDB databases
  'viasox_comments', // comments/commentBank.ts
  'viasox_comment_analyses', // comments/commentAnalysisStore.ts + brain/vocIndex.ts (shared on purpose)
  'viasox_inspiration', // inspiration/inspirationStore.ts
  'viasox_factory2_db', // factory2/v2Store.ts
  // localStorage keys
  'viasox_creative_memory', // autopilot/memoryStore.ts
  'viasox_custom_options', // utils/customOptionsRegistry.ts
  'viasox_factory2', // factory2/v2Store.ts (pre-IndexedDB copy of the V2 briefs)
  'viasox_factory2_migrated_idb', // factory2/v2Store.ts
  'viasox_brain_flag.', // brain/brainConfig.ts (prefix, one key per brain module)
  'viasox_brain_kill_switch', // brain/brainConfig.ts
  'viasox_brain_deep_reasoning', // brain/brainConfig.ts + brainDevTools.ts
  'viasox_google_client_id', // api/googleAuth.ts
  // sessionStorage keys
  'viasox_google_access_token', // api/googleAuth.ts
];

/** Storage the new code (src/next) owns. Legacy must never name these. */
const NEXT_STORAGE = [
  // IndexedDB databases
  'viasox_ad_research', // research/researchStore.ts
  // localStorage keys (DEV overrides used by the harnesses and local fakes)
  'viasox_claude_base_url', // core/claudeAgent.ts
  'viasox_trendtrack_proxy_url', // core/trendtrackProxy.ts
  // localStorage keys (the engine on her Mac: its address and its code)
  'vx_engine_url', // engine/engineConnection.ts
  'vx_engine_token', // engine/engineConnection.ts
];

/** Storage the shell owns. Neither engine may name these, with one exception below. */
const SHELL_STORAGE = [
  'vx_shell_outdated_open', // ShellSidebar.tsx (disclosure open state)
];

/**
 * The Claude key the user typed. The shell owns it (sessionStorage) and
 * hands it to both areas as the apiKey prop. An engine reading it directly
 * is reported as a notice, not a failure.
 */
const SHARED_KEY_NOTICE = ['claude_api_key'];

// ─── Paths ──────────────────────────────────────────────────────────────────

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const rel = (abs) => relative(ROOT, abs).split(sep).join('/');

const MAIN = 'src/main.tsx';
const MAIN_ALLOWED = new Set(['src/index.css', 'src/shell/Shell.tsx']);
const SHELL_DOOR_NEXT = new Set(['src/next/registry.ts']);
const SHELL_DOOR_LEGACY = new Set(['src/legacy/LegacyApp.tsx']);
/** Shared on purpose (spec: "the sign-in, the Claude key and the stylesheet"):
 *  the design-token stylesheet. The dev harness entry points import it. */
const SHARED_STYLESHEET = 'src/index.css';

function areaOf(relPath) {
  if (relPath === MAIN) return 'main';
  if (relPath.startsWith('src/shell/')) return 'shell';
  if (relPath.startsWith('src/next/')) return 'next';
  if (relPath.startsWith('src/legacy/')) return 'legacy';
  return 'outside';
}

function listSourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) out.push(...listSourceFiles(abs));
    else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(name)) out.push(abs);
  }
  return out;
}

// ─── Masking: blank out comments and string contents, keep offsets ──────────
//
// Returns two strings of the same length as the source:
//   code:  comments AND the inside of string / template / regex literals
//          replaced by spaces (quotes kept), so a regex scan over it only
//          sees real code;
//   noCom: comments replaced by spaces, strings kept (for the storage check).
// Newlines are always kept so line numbers stay right.

const REGEX_PRECEDERS = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);

function mask(src) {
  const n = src.length;
  const code = src.split('');
  const noCom = src.split('');
  const blank = (arr, from, to) => {
    for (let k = from; k < to; k++) if (arr[k] !== '\n') arr[k] = ' ';
  };
  let lastSig = ''; // last significant code character
  let lastWord = ''; // last identifier-like word
  let i = 0;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    // line comment
    if (c === '/' && d === '/') {
      let j = i;
      while (j < n && src[j] !== '\n') j++;
      blank(code, i, j);
      blank(noCom, i, j);
      i = j;
      continue;
    }
    // block comment
    if (c === '/' && d === '*') {
      let j = src.indexOf('*/', i + 2);
      j = j === -1 ? n : j + 2;
      blank(code, i, j);
      blank(noCom, i, j);
      i = j;
      continue;
    }
    // single / double quoted string: cannot span a raw newline. If one does
    // (an apostrophe in JSX text), treat the quote as plain text.
    if (c === "'" || c === '"') {
      let j = i + 1;
      let ok = false;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '\n') break;
        if (src[j] === c) { ok = true; break; }
        j++;
      }
      if (ok) {
        blank(code, i + 1, j);
        i = j + 1;
        lastSig = c;
        lastWord = '';
        continue;
      }
      i++;
      continue;
    }
    // template literal (contents and ${} expressions masked as a whole)
    if (c === '`') {
      let j = i + 1;
      let depth = 0;
      while (j < n) {
        const t = src[j];
        if (t === '\\') { j += 2; continue; }
        if (depth === 0 && t === '`') break;
        if (t === '$' && src[j + 1] === '{') { depth++; j += 2; continue; }
        if (depth > 0 && t === '}') { depth--; j++; continue; }
        j++;
      }
      blank(code, i + 1, Math.min(j, n));
      i = j + 1;
      lastSig = '`';
      lastWord = '';
      continue;
    }
    // regex literal (heuristic: a "/" where an expression may start)
    if (c === '/' && (lastSig === '' || REGEX_PRECEDERS.has(lastSig) || REGEX_KEYWORDS.has(lastWord))) {
      let j = i + 1;
      let inClass = false;
      let ok = false;
      while (j < n) {
        const t = src[j];
        if (t === '\\') { j += 2; continue; }
        if (t === '\n') break;
        if (inClass) { if (t === ']') inClass = false; }
        else if (t === '[') inClass = true;
        else if (t === '/') { ok = true; break; }
        j++;
      }
      if (ok) {
        blank(code, i + 1, j);
        i = j + 1;
        while (i < n && /[a-z]/i.test(src[i])) i++;
        lastSig = '/';
        lastWord = '';
        continue;
      }
    }
    if (/[A-Za-z0-9_$]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++;
      lastWord = src.slice(i, j);
      lastSig = src[j - 1];
      i = j;
      continue;
    }
    if (!/\s/.test(c)) {
      lastSig = c;
      lastWord = '';
    }
    i++;
  }
  return { code: code.join(''), noCom: noCom.join('') };
}

// ─── Import extraction ──────────────────────────────────────────────────────

const NOT_AFTER = '(?<![.\\w$])';
const PATTERNS = [
  // import x from '…' · import { a } from '…' · import type { T } from '…' · import * as m from '…'
  { kind: 'static', re: new RegExp(`${NOT_AFTER}import\\s+(?!\\()[^'"\`;()]*?\\bfrom\\s*(['"])`, 'g') },
  // import '…'
  { kind: 'side-effect', re: new RegExp(`${NOT_AFTER}import\\s*(['"])`, 'g') },
  // export * from '…' · export * as m from '…' · export { a } from '…' · export type { T } from '…'
  { kind: 're-export', re: new RegExp(`${NOT_AFTER}export\\s+(?:type\\s+)?(?:\\*(?:\\s+as\\s+[\\w$]+)?|\\{[^}]*\\})\\s*from\\s*(['"])`, 'g') },
  // import('…') — also typeof import('…') in type positions
  { kind: 'dynamic', re: new RegExp(`${NOT_AFTER}import\\s*\\(\\s*(['"\`]?)`, 'g') },
];

function lineAt(text, offset) {
  let line = 1;
  for (let k = 0; k < offset; k++) if (text.charCodeAt(k) === 10) line++;
  return line;
}

/** Offset of the ")" matching the "(" at `openParen` in masked code, or -1. */
function closingParen(code, openParen) {
  let depth = 0;
  for (let k = openParen; k < code.length; k++) {
    if (code[k] === '(') depth++;
    else if (code[k] === ')' && --depth === 0) return k;
  }
  return -1;
}

/**
 * Other ways Vite pulls in a file by path:
 *   import.meta.glob('…') / import.meta.globEager('…')
 *   new URL('…', import.meta.url)
 * Each must name a string literal whose fixed prefix (before any glob
 * character) lies inside the file's own area.
 */
const GLOB_RE = new RegExp(`${NOT_AFTER}import\\s*\\.\\s*meta\\s*\\.\\s*glob(?:Eager)?\\s*\\(\\s*(['"\`\\[]?)`, 'g');
const NEW_URL_RE = new RegExp(`${NOT_AFTER}new\\s+URL\\s*\\(\\s*(['"\`]?)`, 'g');

function extractPathRefs(src, code) {
  const found = [];
  for (const [kind, re] of [['import.meta.glob', GLOB_RE], ['new URL(…, import.meta.url)', NEW_URL_RE]]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(code))) {
      const openParen = m.index + m[0].indexOf('(');
      const end = closingParen(code, openParen);
      const args = code.slice(openParen, end === -1 ? code.length : end + 1);
      // new URL('https://…') without import.meta.url is an ordinary URL.
      if (kind !== 'import.meta.glob' && !/import\s*\.\s*meta\s*\.\s*url/.test(args)) continue;
      const line = lineAt(src, m.index);
      const quote = m[1];
      const open = m.index + m[0].length - (quote ? 1 : 0);
      const close = quote === "'" || quote === '"' ? code.indexOf(quote, open + 1) : -1;
      if (close === -1 || !/^\s*[,)]/.test(code.slice(close + 1))) {
        found.push({ kind, spec: null, raw: src.slice(open, end === -1 ? open + 40 : end).trim(), line });
        continue;
      }
      found.push({ kind, spec: src.slice(open + 1, close), line });
    }
  }
  return found;
}

/** The area a path reference points into, or null when it is not a path. */
function pathRefArea(fromAbs, spec) {
  const fixed = spec.replace(/^!/, '').split(/[*?{[]/)[0];
  let target;
  if (fixed.startsWith('./') || fixed.startsWith('../') || fixed === '.' || fixed === '..') target = resolve(dirname(fromAbs), fixed);
  else if (fixed.startsWith('/')) target = join(ROOT, fixed);
  else return null;
  const r = `${rel(target)}/`;
  if (r === `${MAIN}/`) return 'main';
  for (const area of ['shell', 'next', 'legacy']) if (r.startsWith(`src/${area}/`)) return area;
  return 'outside';
}

function extractImports(src, code) {
  const found = [];
  for (const { kind, re } of PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(code))) {
      const quote = m[1];
      const open = m.index + m[0].length - (quote ? 1 : 0);
      const line = lineAt(src, m.index);
      if (!quote || quote === '`') {
        // import(variable) or import(`template`): cannot be checked statically
        const end = code.indexOf(')', open);
        found.push({ kind, spec: null, raw: src.slice(open, end === -1 ? open + 40 : end).trim(), line });
        continue;
      }
      const close = code.indexOf(quote, open + 1);
      if (close === -1) continue;
      // import('./a' + b): the quoted part is only a prefix, so the specifier
      // is not literal. A literal one is followed by "," (options) or ")".
      if (kind === 'dynamic' && !/^\s*[,)]/.test(code.slice(close + 1))) {
        const end = closingParen(code, m.index + m[0].indexOf('('));
        found.push({ kind, spec: null, raw: src.slice(open, end === -1 ? open + 40 : end).trim(), line });
        continue;
      }
      found.push({ kind, spec: src.slice(open + 1, close), line });
    }
  }
  return found;
}

// ─── Resolution ─────────────────────────────────────────────────────────────

function isFile(p) {
  try { return statSync(p).isFile(); } catch { return false; }
}

function resolveSpec(fromAbs, spec) {
  const bare = spec.replace(/\?.*$/, ''); // ?raw, ?import, ?url …
  let base;
  if (bare.startsWith('./') || bare.startsWith('../') || bare === '.' || bare === '..') base = resolve(dirname(fromAbs), bare);
  else if (bare.startsWith('/')) base = join(ROOT, bare); // Vite root-relative
  else return { pkg: true };
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, join(base, 'index.ts'), join(base, 'index.tsx'), join(base, 'index.js')]) {
    if (isFile(cand)) return { abs: cand };
  }
  return { abs: null };
}

// ─── Rules ──────────────────────────────────────────────────────────────────

function checkImport(fromRel, fromArea, imp, targetRel) {
  const toArea = areaOf(targetRel);
  const isDynamic = imp.kind === 'dynamic';
  if (targetRel === SHARED_STYLESHEET && fromArea !== 'outside') return null;
  switch (fromArea) {
    case 'main':
      return MAIN_ALLOWED.has(targetRel) ? null : `src/main.tsx may import only ./index.css and ./shell/Shell (found ${targetRel})`;
    case 'shell':
      if (toArea === 'shell') return null;
      if (SHELL_DOOR_NEXT.has(targetRel)) return null;
      if (SHELL_DOOR_LEGACY.has(targetRel)) {
        return isDynamic ? null : `shell may load src/legacy/LegacyApp only with a dynamic import() (found a ${imp.kind} import)`;
      }
      if (toArea === 'next') return `shell may reach next only through src/next/registry (found ${targetRel})`;
      if (toArea === 'legacy') return `shell may reach legacy only through a dynamic import() of src/legacy/LegacyApp (found ${targetRel})`;
      return `shell may not import ${targetRel}`;
    case 'next':
      return toArea === 'next' ? null : `next may import only src/next/** and packages (found ${targetRel})`;
    case 'legacy':
      return toArea === 'legacy' ? null : `legacy may import only src/legacy/** and packages (found ${targetRel})`;
    default:
      return `${fromRel} is outside the three areas (src/shell, src/next, src/legacy); move it into one`;
  }
}

function nameRegex(name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tail = name.endsWith('.') ? '' : '(?![A-Za-z0-9_])';
  return new RegExp(`(?<![A-Za-z0-9_])${esc}${tail}`, 'g');
}

function findNames(noCom, src, names) {
  const hits = [];
  for (const name of names) {
    const re = nameRegex(name);
    let m;
    while ((m = re.exec(noCom))) hits.push({ name, line: lineAt(src, m.index) });
  }
  return hits;
}

// ─── Main ───────────────────────────────────────────────────────────────────

const violations = [];
const notices = [];
let importCount = 0;

const files = listSourceFiles(SRC).sort();
for (const abs of files) {
  const fromRel = rel(abs);
  const fromArea = areaOf(fromRel);
  const src = readFileSync(abs, 'utf8');
  const { code, noCom } = mask(src);

  if (fromArea === 'outside') {
    violations.push(`${fromRel}:1  ${fromRel} is outside the three areas (src/shell, src/next, src/legacy); move it into one`);
  }

  for (const imp of extractImports(src, code)) {
    importCount++;
    if (imp.spec === null) {
      violations.push(`${fromRel}:${imp.line}  ${imp.kind} import with a non-literal specifier (${imp.raw}) cannot be checked; use a string literal`);
      continue;
    }
    const r = resolveSpec(abs, imp.spec);
    if (r.pkg) continue; // packages are allowed in every area
    if (!r.abs) {
      violations.push(`${fromRel}:${imp.line}  cannot resolve '${imp.spec}'`);
      continue;
    }
    const why = checkImport(fromRel, fromArea, imp, rel(r.abs));
    if (why) violations.push(`${fromRel}:${imp.line}  '${imp.spec}': ${why}`);
  }

  // import.meta.glob and new URL(…, import.meta.url): own area only
  for (const ref of extractPathRefs(src, code)) {
    importCount++;
    if (ref.spec === null) {
      violations.push(`${fromRel}:${ref.line}  ${ref.kind} with a non-literal path (${ref.raw}) cannot be checked; use a string literal`);
      continue;
    }
    const toArea = pathRefArea(abs, ref.spec);
    if (toArea === null) {
      violations.push(`${fromRel}:${ref.line}  ${ref.kind} '${ref.spec}' is not a relative or root path and cannot be checked`);
      continue;
    }
    if (fromArea === 'outside' || fromArea === 'main' || toArea !== fromArea) {
      violations.push(`${fromRel}:${ref.line}  ${ref.kind} '${ref.spec}' reaches outside ${fromArea === 'main' ? 'src/main.tsx' : `src/${fromArea}/`}`);
    }
  }

  // storage names
  if (fromArea === 'next') {
    for (const h of findNames(noCom, src, LEGACY_STORAGE)) violations.push(`${fromRel}:${h.line}  next names legacy storage '${h.name}'`);
    for (const h of findNames(noCom, src, SHELL_STORAGE)) violations.push(`${fromRel}:${h.line}  next names shell storage '${h.name}'`);
  }
  if (fromArea === 'legacy') {
    for (const h of findNames(noCom, src, NEXT_STORAGE)) violations.push(`${fromRel}:${h.line}  legacy names next storage '${h.name}'`);
    for (const h of findNames(noCom, src, SHELL_STORAGE)) violations.push(`${fromRel}:${h.line}  legacy names shell storage '${h.name}'`);
  }
  if (fromArea === 'next' || fromArea === 'legacy') {
    for (const h of findNames(noCom, src, SHARED_KEY_NOTICE)) {
      notices.push(`${fromRel}:${h.line}  reads the shell's '${h.name}' directly; it should come in as the apiKey prop`);
    }
  }
}

if (!existsSync(join(SRC, 'next', 'registry.ts'))) violations.push('src/next/registry.ts is missing (the shell\'s door into next)');
if (!existsSync(join(SRC, 'legacy', 'LegacyApp.tsx'))) violations.push('src/legacy/LegacyApp.tsx is missing (the shell\'s door into legacy)');

for (const n of notices) console.log(`notice: ${n}`);

if (violations.length) {
  console.error(`check-boundaries: ${violations.length} violation(s) of the shell / next / legacy split:`);
  for (const v of violations) console.error(`  ${v}`);
  console.error('Rules: docs/superpowers/specs/2026-12-10-cut-the-cord-shell-next-legacy.md (section "The three areas").');
  process.exit(1);
}

console.log(`check-boundaries: ok, ${files.length} files and ${importCount} imports checked.`);
