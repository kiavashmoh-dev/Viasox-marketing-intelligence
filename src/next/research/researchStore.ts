/**
 * Daily Ad Research Agent: persistence.
 * Spec: docs/superpowers/specs/2026-12-10-daily-ad-research-agent.md
 * ("Version 2", Data model).
 *
 * Its own IndexedDB database, opened by this file only, so it can never
 * collide with the version of any other database in the app. Two stores:
 * `library` (the Reference Library: references confirmed as Keeping) and
 * `runs` (each research run, holding its open review's candidates until
 * Confirm). Failures throw: the screen must not show something as saved
 * when it is not.
 */

import type { AdFormatId } from '../core/adFormats';
import type { LibraryEntry, ResearchRun } from './researchTypes';

const DB_NAME = 'viasox_ad_research';
const DB_VERSION = 2;
const STORE_LIBRARY = 'library';
const STORE_RUNS = 'runs';
/** Version 1's card store (never shipped). Removed by the upgrade. */
const STORE_CARDS_V1 = 'cards';

// ─── IndexedDB plumbing ─────────────────────────────────────────────────────

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const p = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const tx = req.transaction;
      if (db.objectStoreNames.contains(STORE_CARDS_V1)) db.deleteObjectStore(STORE_CARDS_V1);
      if (!db.objectStoreNames.contains(STORE_LIBRARY)) {
        const lib = db.createObjectStore(STORE_LIBRARY, { keyPath: 'key' });
        lib.createIndex('savedAt', 'savedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_RUNS)) {
        const runs = db.createObjectStore(STORE_RUNS, { keyPath: 'id' });
        runs.createIndex('updatedAt', 'updatedAt', { unique: false });
      } else if (tx) {
        // Version 1 made runs without an index.
        const runs = tx.objectStore(STORE_RUNS);
        if (!runs.indexNames.contains('updatedAt')) runs.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // A newer version opened in another tab: let it upgrade, reopen next time.
      db.onversionchange = () => {
        db.close();
        if (dbPromise === p) dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
  dbPromise = p;
  p.catch(() => {
    if (dbPromise === p) dbPromise = null; // allow retry on the next call
  });
  return p;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function reqResult<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

async function getOne<T>(store: string, key: string): Promise<T | null> {
  const db = await openDb();
  const tx = db.transaction(store, 'readonly');
  const v = await reqResult(tx.objectStore(store).get(key) as IDBRequest<T | undefined>);
  return v ?? null;
}

async function getAll<T>(store: string): Promise<T[]> {
  const db = await openDb();
  const tx = db.transaction(store, 'readonly');
  const all = await reqResult(tx.objectStore(store).getAll() as IDBRequest<T[]>);
  return Array.isArray(all) ? all : [];
}

async function putOne<T>(store: string, value: T): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value);
  await txDone(tx);
}

async function deleteOne(store: string, key: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  await txDone(tx);
}

// ─── Library ────────────────────────────────────────────────────────────────

export function getLibraryEntry(key: string): Promise<LibraryEntry | null> {
  return getOne<LibraryEntry>(STORE_LIBRARY, key);
}

/** Saves the entry as given, stamping updatedAt. Returns what was saved. */
export async function putLibraryEntry(entry: LibraryEntry): Promise<LibraryEntry> {
  const saved: LibraryEntry = { ...entry, updatedAt: Date.now() };
  await putOne(STORE_LIBRARY, saved);
  return saved;
}

/** Newest first (by when it entered the library). */
export async function listLibrary(): Promise<LibraryEntry[]> {
  const all = await getAll<LibraryEntry>(STORE_LIBRARY);
  return all.sort((a, b) => b.savedAt - a.savedAt);
}

export function deleteLibraryEntry(key: string): Promise<void> {
  return deleteOne(STORE_LIBRARY, key);
}

/** Reads the entry and writes it back with the patch in ONE readwrite
 *  transaction, so two setters fired together (a note saved on blur and a
 *  format tag clicked) cannot overwrite each other's change. Every other
 *  field is kept. null when the key is no longer there. */
async function patchLibraryEntry(
  key: string,
  patch: Partial<Pick<LibraryEntry, 'note' | 'adFormat'>>,
): Promise<LibraryEntry | null> {
  const db = await openDb();
  const tx = db.transaction(STORE_LIBRARY, 'readwrite');
  const store = tx.objectStore(STORE_LIBRARY);
  const done = txDone(tx);
  done.catch(() => undefined); // awaited below; this only keeps an early failure from going unhandled
  const entry = await reqResult(store.get(key) as IDBRequest<LibraryEntry | undefined>);
  if (!entry) {
    await done;
    return null;
  }
  const next: LibraryEntry = { ...entry, ...patch, updatedAt: Date.now() };
  store.put(next);
  await done;
  return next;
}

export function setLibraryNote(key: string, note: string): Promise<LibraryEntry | null> {
  return patchLibraryEntry(key, { note });
}

/** Sets or clears (null) an entry's ad format, keeping every other field.
 *  Returns the saved entry, or null when the key is no longer there. */
export function setLibraryAdFormat(key: string, adFormat: AdFormatId | null): Promise<LibraryEntry | null> {
  return patchLibraryEntry(key, { adFormat });
}

/** Every key the library holds. */
export async function libraryKeys(): Promise<Set<string>> {
  const db = await openDb();
  const tx = db.transaction(STORE_LIBRARY, 'readonly');
  const keys = await reqResult(tx.objectStore(STORE_LIBRARY).getAllKeys());
  return new Set((Array.isArray(keys) ? keys : []).map((k) => String(k)));
}

// ─── Runs ───────────────────────────────────────────────────────────────────

export function getRun(id: string): Promise<ResearchRun | null> {
  return getOne<ResearchRun>(STORE_RUNS, id);
}

/** Saves the run, stamping updatedAt. Returns what was saved. */
export async function putRun(run: ResearchRun): Promise<ResearchRun> {
  const saved: ResearchRun = { ...run, updatedAt: Date.now() };
  await putOne(STORE_RUNS, saved);
  return saved;
}

/** Newest first. */
export async function listRuns(): Promise<ResearchRun[]> {
  const all = await getAll<ResearchRun>(STORE_RUNS);
  return all.sort((a, b) => b.startedAt - a.startedAt);
}

/** The most recently updated run whose review is still open and holds
 *  candidates, or null. */
export async function newestOpenRun(): Promise<ResearchRun | null> {
  const all = await getAll<ResearchRun>(STORE_RUNS);
  const open = all.filter((r) => r.review === 'open' && Array.isArray(r.candidates) && r.candidates.length > 0);
  if (open.length === 0) return null;
  open.sort((a, b) => b.updatedAt - a.updatedAt);
  return open[0];
}

export function deleteRun(id: string): Promise<void> {
  return deleteOne(STORE_RUNS, id);
}
