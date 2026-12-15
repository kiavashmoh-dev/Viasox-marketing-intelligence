/**
 * Daily Ad Research Agent screen: pure helpers (no React), kept out of the
 * .tsx files so those export components only. The Reference Library module
 * uses the reference helpers too.
 */

import type {
  AdBreakdown,
  AdStats,
  ConceptParameter,
  CreditReadout,
  ProxyStatus,
  ResearchAd,
  ReviewBucket,
  ViasoxProduct,
} from '../researchTypes';

// ─── Connection ─────────────────────────────────────────────────────────────

export type ConnectionState =
  | 'checking'
  | 'connected'
  | 'test'
  | 'nokey'
  | 'unreachable'
  | 'refused'
  | 'problem'
  | 'floor';

/** The Worker's credit floor message (402 credit_floor), as the proxy client passes it on. */
const FLOOR_PATTERN = /stops paid TrendTrack calls when fewer than/i;

export function isCreditFloor(text: string | null | undefined): boolean {
  return Boolean(text && FLOOR_PATTERN.test(text));
}

export function connectionState(status: ProxyStatus | null, lastError: string | null = null): ConnectionState {
  if (!status) return 'checking';
  if (!status.reachable) return 'unreachable';
  if (status.accessOk === false) return 'refused';
  if (!status.hasKey && !status.mock) return 'nokey';
  if (isCreditFloor(status.error) || isCreditFloor(lastError)) return 'floor';
  if (status.error) return 'problem';
  return status.mock ? 'test' : 'connected';
}

/** True when a request can be sent now (or the check is still running). */
export function canResearch(state: ConnectionState): boolean {
  return state === 'connected' || state === 'test' || state === 'checking';
}

/** One plain sentence on the connection, with what to do when it is not working. */
export function connectionSentence(state: ConnectionState, status: ProxyStatus | null, lastError: string | null): string {
  switch (state) {
    case 'checking':
      return 'Checking the connection to TrendTrack.';
    case 'connected':
      return status?.workspace ? `Connected to TrendTrack (${status.workspace}).` : 'Connected to TrendTrack.';
    case 'test':
      return 'Connected to TrendTrack test data.';
    case 'nokey':
      return 'TrendTrack is not connected yet: the server has no TrendTrack key. Ask whoever runs the server to add it, then press Check again.';
    case 'unreachable':
      return 'Cannot reach the research server. Check your internet connection, then press Check again.';
    case 'refused':
      return 'The research server refused the team password. Reload the page and sign in again.';
    case 'floor':
      return `${(isCreditFloor(lastError) ? lastError : status?.error) ?? 'The shared TrendTrack credits are below the floor.'} Research can start again when the credits renew.`;
    case 'problem':
      return `TrendTrack has a problem: ${status?.error ?? 'it returned an error.'} Press Check again in a minute.`;
  }
}

export function connectionTone(state: ConnectionState): 'ok' | 'wait' | 'bad' {
  if (state === 'connected' || state === 'test') return 'ok';
  if (state === 'checking') return 'wait';
  return 'bad';
}

export function creditsText(credits: CreditReadout | null): string | null {
  if (!credits || credits.remaining === null) return null;
  return `${formatNumber(credits.remaining)} credits left`;
}

// ─── Numbers ────────────────────────────────────────────────────────────────

export function formatNumber(n: number): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
}

/** 1,240,000 → 1.2M; 18,400 → 18.4K. */
export function formatCompact(n: number): string {
  return n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 });
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Whole seconds and minutes: 45 sec, 6 min 12 sec. */
export function elapsedText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes} min ${seconds % 60} sec` : `${seconds} sec`;
}

/** Why some brands may come back empty, while the agent is still working. */
export function noScriptText(brands: string[]): string | null {
  if (brands.length === 0) return null;
  const names = brands.length === 1 ? brands[0] : `${brands.slice(0, -1).join(', ')} and ${brands[brands.length - 1]}`;
  return `No script available so far for ${names}. A brand without scripts may get no references.`;
}

/** The stats for a reference header: rank and movement, days running,
 *  reach and estimated spend, each only when TrendTrack gave it. */
export function headerStats(stats: AdStats): { label: string; value: string; trend?: 'up' | 'down' }[] {
  const out: { label: string; value: string; trend?: 'up' | 'down' }[] = [];
  if (stats.rank !== null) {
    let value = `#${stats.rank}`;
    let trend: 'up' | 'down' | undefined;
    if (stats.rankDelta !== null && stats.rankDelta !== 0) {
      trend = stats.rankDelta > 0 ? 'up' : 'down';
      value += stats.rankDelta > 0 ? `, up ${stats.rankDelta}` : `, down ${Math.abs(stats.rankDelta)}`;
    }
    if (stats.rankWindow) value += ` in ${stats.rankWindow}`;
    out.push({ label: 'Rank', value, trend });
  }
  if (stats.daysRunning !== null) out.push({ label: 'Running', value: plural(stats.daysRunning, 'day', 'days') });
  if (stats.reach !== null) out.push({ label: 'Reach', value: formatCompact(stats.reach) });
  if (stats.estimatedSpend !== null) out.push({ label: 'Est. spend', value: `$${formatCompact(stats.estimatedSpend)}` });
  return out;
}

// ─── Reference labels ───────────────────────────────────────────────────────

export const PRODUCT_LABELS: Record<ViasoxProduct, string> = {
  ES: 'EasyStretch',
  COMP: 'Compression',
  ACS: 'Ankle Compression',
};

export function productLabel(p: string): string {
  return (PRODUCT_LABELS as Record<string, string>)[p] ?? p;
}

export const PARAMETER_LABELS: Record<ConceptParameter, string> = {
  market: 'Market',
  angle: 'Angle',
  persona: 'Persona',
  framework: 'Framework',
  format: 'Format',
};

export function changedParameterLabel(p: string): string {
  if (p === 'none') return 'nothing changed';
  return `${((PARAMETER_LABELS as Record<string, string>)[p] ?? p).toLowerCase()} changed`;
}

export function referenceBrand(breakdown: AdBreakdown, ad: ResearchAd | null): string {
  return breakdown.brand || ad?.brand || 'Unknown brand';
}

export function referenceLabel(breakdown: AdBreakdown): string {
  return breakdown.label || 'Untitled concept';
}

export const BUCKET_NAMES: Record<Exclude<ReviewBucket, 'unsorted'>, string> = {
  keep: 'Keeping',
  reject: 'Not using',
};

/** The DOM id of a reference block, for scrolling to it from a chip. */
/** The confirm summary's element id: focus moves there after Confirm. */
export const CONFIRM_SUMMARY_ID = 'adr-confirm-summary';

export function referenceDomId(key: string): string {
  return `adr-ref-${key.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

// ─── Keyboard ───────────────────────────────────────────────────────────────

/** What a key press on a focused reference means, or null. Keys typed into
 *  a field, or pressed on the video player, are never an action. */
export function keyAction(e: {
  key: string;
  target: EventTarget | null;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}): 'keep' | 'reject' | 'watch' | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  const t = e.target as HTMLElement | null;
  if (t) {
    const tag = t.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'VIDEO' || t.isContentEditable) return null;
  }
  switch (e.key) {
    case 'k':
    case 'K':
    case 'ArrowRight':
      return 'keep';
    case 'x':
    case 'X':
    case 'ArrowLeft':
      return 'reject';
    case 'w':
    case 'W':
      return 'watch';
    default:
      return null;
  }
}

// ─── Drag and drop ──────────────────────────────────────────────────────────

/** The drag data type for a reference key. */
export const DRAG_TYPE = 'application/x-viasox-reference';

/** A small drag image (brand and label on a white pill) instead of the
 *  whole block. Removed from the page once the browser has taken its picture. */
export function setCompactDragImage(dt: DataTransfer, brand: string, label: string): void {
  if (typeof document === 'undefined' || typeof dt.setDragImage !== 'function') return;
  const el = document.createElement('div');
  el.style.cssText = [
    'position:fixed',
    'top:-1000px',
    'left:-1000px',
    'max-width:260px',
    'padding:8px 12px',
    'background:#ffffff',
    'border:1px solid #E8E1D3',
    'border-radius:10px',
    'box-shadow:0 10px 24px -10px rgba(30,58,95,0.35)',
    'font:500 12px/1.3 Inter, system-ui, sans-serif',
    'color:#1e293b',
    'white-space:nowrap',
    'overflow:hidden',
    'text-overflow:ellipsis',
  ].join(';');
  const b = document.createElement('div');
  b.textContent = brand;
  b.style.cssText = 'font-weight:600;color:#1e3a5f;overflow:hidden;text-overflow:ellipsis';
  const l = document.createElement('div');
  l.textContent = label;
  l.style.cssText = 'color:#64748b;overflow:hidden;text-overflow:ellipsis';
  el.append(b, l);
  document.body.appendChild(el);
  dt.setDragImage(el, 16, 16);
  setTimeout(() => el.remove(), 0);
}

// ─── Media ──────────────────────────────────────────────────────────────────

/** Videos that belong to reference blocks carry this attribute. */
export const REFERENCE_VIDEO_ATTR = 'data-reference-video';

/** Only one video plays at a time: pauses every other reference video. */
export function pauseOtherVideos(current: HTMLVideoElement): void {
  if (typeof document === 'undefined') return;
  document.querySelectorAll<HTMLVideoElement>(`video[${REFERENCE_VIDEO_ATTR}]`).forEach((v) => {
    if (v !== current && !v.paused) v.pause();
  });
}

export function isVideoAd(ad: ResearchAd): boolean {
  const url = ad.mediaUrl;
  return ad.mediaType === 'video' || (ad.mediaType === 'unknown' && !!url && /\.(mp4|mov|webm|m3u8)(\?|$)/i.test(url));
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

/** The pinned bucket bar carries this attribute. */
export const BUCKET_BAR_ATTR = 'data-adr-bucket-bar';

/** How much of the window bottom the pinned bucket bar covers (0 when there is none). */
export function pinnedBarInset(): number {
  if (typeof document === 'undefined') return 0;
  const bar = document.querySelector(`[${BUCKET_BAR_ATTR}]`);
  if (!bar) return 0;
  const r = bar.getBoundingClientRect();
  return Math.max(0, window.innerHeight - r.top);
}

/** Scrolls an element into view only when it is not already fully visible
 *  above the pinned bucket bar. */
export function revealElement(el: Element | null, bottomInset = 0): void {
  if (!el) return;
  const r = el.getBoundingClientRect();
  const viewBottom = window.innerHeight - bottomInset;
  if (r.top >= 0 && r.bottom <= viewBottom) return;
  const behavior = prefersReducedMotion() ? 'auto' : 'smooth';
  // Bring the bottom into view, but never push the top out of sight.
  const by = r.top < 0 ? r.top - 16 : Math.min(r.bottom - viewBottom + 16, r.top - 16);
  if (by !== 0) window.scrollBy({ top: by, behavior });
}

/** Scrolls to a reference block (a chip was clicked) and focuses it, so the
 *  keyboard keys act on it next. */
export function scrollToReference(key: string): void {
  const el = document.getElementById(referenceDomId(key));
  if (!el) return;
  const behavior = prefersReducedMotion() ? 'auto' : 'smooth';
  const r = el.getBoundingClientRect();
  window.scrollBy({ top: r.top - 88, behavior });
  el.focus({ preventScroll: true });
}

// ─── Clipboard ──────────────────────────────────────────────────────────────

/** Copies text. When the clipboard is not available, selects the text in
 *  the given element instead so it can be copied by hand. */
export async function copyText(text: string, fallbackEl: HTMLElement | null): Promise<'copied' | 'selected' | 'failed'> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return 'copied';
    }
  } catch {
    // Permission denied or insecure context: fall through to selecting.
  }
  if (!fallbackEl) return 'failed';
  try {
    const range = document.createRange();
    range.selectNodeContents(fallbackEl);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    return 'selected';
  } catch {
    return 'failed';
  }
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
