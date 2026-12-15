/**
 * Which row is pointed at right now (hovered or focused, in the script or
 * the table), so its script line and its table row light up together. A
 * tiny store of its own: a row reads only "am I the one", so moving the
 * mouse re-renders two rows, not the page.
 */

import { useSyncExternalStore } from 'react';

let linked: string | null = null;
const listeners = new Set<() => void>();

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function setLinkedRow(rowId: string | null): void {
  if (linked === rowId) return;
  linked = rowId;
  for (const l of listeners) l();
}

/** Clears the link only if it still points at this row. */
export function releaseLinkedRow(rowId: string): void {
  if (linked === rowId) setLinkedRow(null);
}

export function useIsLinked(rowId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => linked === rowId,
    () => false,
  );
}
