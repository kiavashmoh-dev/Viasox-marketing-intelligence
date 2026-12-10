/**
 * The old engine's boot, moved here from src/main.tsx when the app was split
 * into shell / next / legacy (2026-12-10). It runs once, the first time
 * LegacyApp is loaded (the first time an outdated module is opened), so
 * nothing of the old engine runs before that.
 */
import { installBrainDevTools } from './brain/brainDevTools';
import { ensureFreshVoCIndex } from './brain/vocIndex';

let booted = false;

export function bootLegacyEngine(): void {
  if (booted) return;
  booted = true;

  // Install `window.__brain.*` console helpers (preview, enable/disable per
  // module, snapshot, etc.). Safe to call here — no side effects unless the
  // user actually calls one of the helpers. Does not affect runtime behavior.
  installBrainDevTools();

  // Pre-warm the VoC index in the background. The first brain-enabled call
  // otherwise pays a ~1-3s cost building the index from saved analyses; doing
  // it here behind the scenes means that cost is absorbed during load
  // instead of during a user-triggered generation. Failures are non-fatal —
  // the index will lazily build on demand if this pre-warm fails for any
  // reason (e.g. IndexedDB unavailable).
  ensureFreshVoCIndex(null).then(
    (idx) => console.info(`[brain] VoC index pre-warmed (${idx.sources.commentCount.toLocaleString()} comments, ${idx.sources.reviewCount.toLocaleString()} reviews)`),
    (err) => console.warn('[brain] background VoC index pre-warm failed', err),
  );
}
