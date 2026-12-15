/**
 * The connection to the engine, held at module level so every module (and a
 * module that was hidden and shown again) sees the same state. Screens read
 * it with useEngineConnection() (useSyncExternalStore); every snapshot is a
 * new object, never edited in place.
 *
 * Holds the engine's address (localStorage vx_engine_url, default
 * http://127.0.0.1:8791) and its code (localStorage vx_engine_token), the
 * last health answer and a status. Health is checked when the first screen
 * subscribes, every 5 seconds while not ready and every 30 seconds when
 * ready, and at once when the page comes back into view. A ready engine is
 * only called offline after two failed checks in a row, so one dropped
 * answer does not take a page away from her.
 *
 * Dev only: on the dev harness, ?engine=<address>&token=<code> are used for
 * this page load and never stored.
 */

import { useSyncExternalStore } from 'react';
import { createEngineClient } from './engineClient';
import type { EngineClient } from './engineClient';
import { EngineError, normaliseEngineAddress, statusFromError, statusFromHealth, toEngineError } from './engineErrors';
import type { EngineStatus } from './engineErrors';
import type { EngineHealth } from './engineTypes';

export type { EngineStatus } from './engineErrors';

export const DEFAULT_ENGINE_URL = 'http://127.0.0.1:8791';
const URL_KEY = 'vx_engine_url';
const TOKEN_KEY = 'vx_engine_token';

const POLL_NOT_READY_MS = 5_000;
const POLL_READY_MS = 30_000;
/** After a ready engine misses one check, look again this soon. */
const RECHECK_MS = 1_500;

export interface EngineConnectionSnapshot {
  status: EngineStatus;
  /** The last status other than 'checking' (null before the first answer):
   *  screens keep showing it while a new check runs. */
  settled: Exclude<EngineStatus, 'checking'> | null;
  address: string;
  /** True when a code is set (the code itself is not in the snapshot). */
  hasToken: boolean;
  health: EngineHealth | null;
  /** The last failure's sentence, when the status is not ready. */
  error: string | null;
  /** A check is running now. */
  checking: boolean;
  /** When the last check finished (ms since epoch), or null. */
  checkedAt: number | null;
  /** The address and code come from the dev harness's URL and are not stored. */
  devOverride: boolean;
}

// ─── Storage ────────────────────────────────────────────────────────────────

function readStored(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function writeStored(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* private mode or full storage: the value still holds for this page */
  }
}

function devParams(): { address: string; token: string } | null {
  if (!import.meta.env.DEV || typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const engine = params.get('engine');
  const token = params.get('token');
  if (!engine || token === null) return null;
  const address = normaliseEngineAddress(engine);
  return address ? { address, token: token.trim() } : null;
}

const dev = devParams();
let address = dev?.address ?? normaliseEngineAddress(readStored(URL_KEY)) ?? DEFAULT_ENGINE_URL;
let token = dev?.token ?? readStored(TOKEN_KEY).trim();

// ─── Store ──────────────────────────────────────────────────────────────────

let snapshot: EngineConnectionSnapshot = {
  status: 'checking',
  settled: null,
  address,
  hasToken: Boolean(token),
  health: null,
  error: null,
  checking: false,
  checkedAt: null,
  devOverride: Boolean(dev),
};
const listeners = new Set<() => void>();

let client: EngineClient | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight: AbortController | null = null;
/** Bumped when the address or code changes, so a late answer for the old one is ignored. */
let generation = 0;
/** Failed checks in a row since the engine was last ready. */
let misses = 0;

function set(patch: Partial<EngineConnectionSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  if (patch.status && patch.status !== 'checking') snapshot.settled = patch.status;
  for (const l of listeners) {
    try {
      l();
    } catch (err) {
      console.error('[engineConnection] listener failed', err);
    }
  }
}

function clearTimer(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

function schedule(ms: number): void {
  clearTimer();
  if (listeners.size === 0) return;
  timer = setTimeout(() => void check(), ms);
}

async function check(): Promise<void> {
  clearTimer();
  inFlight?.abort();
  const controller = new AbortController();
  inFlight = controller;
  const gen = generation;
  set({ checking: true });
  let next: Partial<EngineConnectionSnapshot>;
  try {
    const health = await getClient().health(controller.signal);
    if (gen !== generation || controller.signal.aborted) return;
    const status = statusFromHealth(health);
    misses = 0;
    next = { status, health, error: status === 'ready' ? null : snapshot.error };
  } catch (err) {
    if (gen !== generation || controller.signal.aborted) return;
    const e = toEngineError(err);
    const status = statusFromError(e);
    misses += 1;
    // One missed answer from a ready engine: keep the page, look again soon.
    if (snapshot.status === 'ready' && status === 'offline' && misses < 2) {
      set({ checking: false, checkedAt: Date.now() });
      if (inFlight === controller) inFlight = null;
      schedule(RECHECK_MS);
      return;
    }
    next = { status, error: e.message, health: status === 'offline' ? null : snapshot.health };
  }
  if (inFlight === controller) inFlight = null;
  set({ ...next, checking: false, checkedAt: Date.now() });
  schedule(next.status === 'ready' ? POLL_READY_MS : POLL_NOT_READY_MS);
}

function onVisible(): void {
  if (document.visibilityState === 'visible' && snapshot.status !== 'ready') void check();
}

// ─── Public ─────────────────────────────────────────────────────────────────

export function getEngineSnapshot(): EngineConnectionSnapshot {
  return snapshot;
}

/** Checks start with the first subscriber and stop when the last one leaves. */
export function subscribeEngine(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    void check();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearTimer();
      inFlight?.abort();
      inFlight = null;
      snapshot = { ...snapshot, checking: false };
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    }
  };
}

export function useEngineConnection(): EngineConnectionSnapshot {
  return useSyncExternalStore(subscribeEngine, getEngineSnapshot, getEngineSnapshot);
}

/** The client for the current address and code. */
export function getClient(): EngineClient {
  if (!client) client = createEngineClient({ baseUrl: address, token });
  return client;
}

function changed(patch: Partial<EngineConnectionSnapshot>): void {
  generation += 1;
  client = null;
  misses = 0;
  set({ ...patch, status: 'checking', error: null });
  void check();
}

/** Saves the code the engine showed and checks again. */
export function setToken(value: string): void {
  token = value.trim();
  if (!snapshot.devOverride) writeStored(TOKEN_KEY, token);
  changed({ hasToken: Boolean(token) });
}

/**
 * Saves a new address for the engine and checks again. Only an address on
 * this Mac is accepted (the code is sent to it): returns an error sentence
 * when it is not one, else null.
 */
export function setAddress(value: string): string | null {
  const next = value.trim() ? normaliseEngineAddress(value) : DEFAULT_ENGINE_URL;
  if (!next) return 'Use an address on this Mac, such as http://127.0.0.1:8791.';
  address = next;
  if (!snapshot.devOverride) writeStored(URL_KEY, next === DEFAULT_ENGINE_URL ? '' : next);
  changed({ address: next });
  return null;
}

/** Checks the engine now. */
export function retry(): void {
  void check();
}

/**
 * Lets a screen report a failed call: when it means the engine went away,
 * lost its code or its sign-in, the connection is checked at once.
 */
export function noteEngineError(err: unknown): void {
  if (!(err instanceof EngineError)) return;
  if (err.code === 'offline' || err.code === 'unauthorised' || err.code === 'engine_missing' || err.code === 'signed_out') {
    void check();
  }
}
