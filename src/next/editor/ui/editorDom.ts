/**
 * The editor page's small DOM helpers: element ids for a row's script line,
 * table row and suggestion card, scrolling one into view, and the one-time
 * flash when the engine changes a row.
 */

import { useEffect, useRef } from 'react';

export const lineDomId = (rowId: string) => `ed-line-${rowId}`;
export const rowDomId = (rowId: string) => `ed-row-${rowId}`;
export const actionDomId = (rowId: string) => `ed-act-${rowId}`;
export const cardDomId = (sid: string) => `ed-sug-${sid}`;

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/** The element that scrolls an element: its nearest scrolling box, or the page. */
export function scrollerOf(el: HTMLElement): HTMLElement {
  let p = el.parentElement;
  while (p) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
    p = p.parentElement;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/** Scrolls an element into view; 'nearest' leaves it alone when it is already visible. */
export function reveal(domId: string, block: ScrollLogicalPosition = 'center'): HTMLElement | null {
  const el = document.getElementById(domId);
  if (!el) return null;
  el.scrollIntoView({ block, inline: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  return el;
}

const FLASH_FRAMES: Keyframe[] = [{ backgroundColor: 'rgba(200, 155, 20, 0.24)' }, { backgroundColor: 'rgba(200, 155, 20, 0)' }];

/** The last flash each element showed (an element remounted later does not flash again). */
const flashed = new Map<string, number>();

/**
 * Flashes the element once for each new non-zero `token`. `key` names the
 * element (e.g. "line:r12"); a row added by the engine mounts with its token
 * and flashes as it appears.
 */
export function useFlash<T extends HTMLElement>(key: string, token: number) {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    if (!token || flashed.get(key) === token) return;
    flashed.set(key, token);
    ref.current?.animate?.(FLASH_FRAMES, { duration: prefersReducedMotion() ? 600 : 1400, easing: 'ease-out' });
  }, [key, token]);
  return ref;
}
