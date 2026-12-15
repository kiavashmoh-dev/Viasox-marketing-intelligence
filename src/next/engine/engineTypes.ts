/**
 * The engine's shapes: everything the helper on her Mac answers or accepts.
 * Spec: docs/superpowers/specs/2026-12-14-writing-and-review-modules.md,
 * sections 4 (data) and 5 (the helper's API). Types only, no code.
 *
 * The helper's state is the truth. The browser keeps none of this beyond
 * what a screen shows.
 */

import type { AdFormatId } from '../core/adFormats';
import type { AdBreakdown } from '../research/researchTypes';

// ─── Errors ─────────────────────────────────────────────────────────────────

/** What went wrong, in the few kinds a screen acts on. A network failure is
 *  'offline'; a wrong or missing code is 'unauthorised'. */
export type EngineErrorCode =
  | 'offline'
  | 'unauthorised'
  | 'not_found'
  | 'engine_missing'
  | 'signed_out'
  | 'busy'
  | 'bad_request'
  | 'failed';

// ─── Health ─────────────────────────────────────────────────────────────────

/** GET /health */
export interface EngineHealth {
  ok: boolean;
  version: string;
  engine: {
    /** 'claude' on her Mac, 'fake' while developing. */
    kind: string;
    /** The command-line program was found. */
    installed: boolean;
    /** Signed in: true, false, or null when not known yet (the engine
     *  learns it on its first run). */
    signedIn: boolean | null;
    /** The program's version, when found. */
    version?: string | null;
  };
  skills: Record<string, { present: boolean; files: number | string[] }>;
  workspace: string;
}

// ─── Briefs ─────────────────────────────────────────────────────────────────

/** Derived from the label: `HOOK 2 — …`, `SCENE 3 — HOME`, `S04 · 12`,
 *  `BODY 7 — …`, `OFFER — …`, `CTA — …`. */
export type RowKind = 'hook' | 'scene' | 'body' | 'beat' | 'offer' | 'cta' | 'other';

/** One row of the brief's table. `id` is the helper's and survives renumbering. */
export interface BriefRow {
  id: string;
  label: string;
  kind: RowKind;
  /** The picture (VISUAL column). */
  shot: string;
  /** The spoken line (SCRIPT LINE column, always the rightmost). */
  line: string;
  /** The on-screen text. */
  overlay: string;
}

/** The fields of a row she can type into. */
export type RowField = 'label' | 'shot' | 'line' | 'overlay';

/** One line of the written script, derived from its row. */
export interface ScriptLine {
  rowId: string;
  text: string;
}

export interface BriefFacts {
  /** Spoken words. */
  words: number;
  /** Seconds, rounded. */
  runtime: number;
  /** The runtime as the brief writes it (e.g. "1:42"). */
  runtimeText?: string;
  /** Number of clips (dramas), when the skill counts them. */
  clips?: number | null;
}

/** A line from the skill's check. Never blocks an edit. */
export interface BriefWarning {
  /** The row it concerns, or null for the whole brief. */
  rowId?: string | null;
  /** The checker's level (e.g. 'judge'). */
  level?: string;
  text: string;
}

/**
 * Where a brief came from. The engine answers a word on GET /briefs/:id
 * ('run' or 'docx') and an object in GET /briefs ({kind:'batch', batchId,
 * task} or {kind:'upload'}). Not shown on screen.
 */
export type BriefOrigin = string | { kind: string; batchId?: string; task?: string };

/** GET /briefs/:id → brief */
export interface Brief {
  id: string;
  name: string;
  formatId: AdFormatId | null;
  product: string;
  rows: BriefRow[];
  script: ScriptLine[];
  facts: BriefFacts;
  warnings: BriefWarning[];
  canUndo: boolean;
  origin?: BriefOrigin | null;
  /** The product's short code (e.g. "ES"). */
  productCode?: string;
  /** The brief's title as the document writes it. */
  title?: string;
  /** Goes up by one with every change. */
  version?: number;
  reviewId?: string;
  updatedAt?: string | null;
}

/** GET /briefs → one entry */
export interface BriefSummary {
  id: string;
  name: string;
  formatId: AdFormatId | null;
  product: string;
  origin: BriefOrigin | null;
  updatedAt: string;
  words: number | null;
  /** Seconds. */
  runtime: number | null;
  reviewId?: string;
}

/** POST /briefs/:id/ops */
export type BriefOp =
  | { op: 'edit'; rowId: string; field: RowField; value: string }
  | { op: 'insert'; afterRowId: string; row: { shot: string; line: string; overlay: string; labelHint?: string } }
  | { op: 'delete'; rowId: string }
  | { op: 'undo' };

/** POST /briefs/:id/regen */
export type RegenRequest =
  | { target: 'line' | 'visual' | 'overlay' | 'row'; rowId: string; instruction: string }
  | { target: 'insert'; afterRowId: string; instruction: string };

export interface RegenResult {
  brief: Brief;
  changed: string[];
}

// ─── Intake and references ──────────────────────────────────────────────────

/** POST /intake/screenshot */
export interface IntakeResult {
  intakeId?: string;
  tasks: IntakeTask[];
  /** What the engine could not read, in a sentence, when something was unclear. */
  problem?: string;
}

/** One task read from the Asana screenshot. */
export interface IntakeTask {
  name: string;
  product: string;
  angle: string;
  medium: string;
  adType: string;
  /** One of the nine presets, or null for her to choose. */
  formatId: AdFormatId | null;
  awareness: string | null;
  /** Every other filled column, as read. */
  columns: Record<string, string>;
}

/** GET /references?format=<id> → one reference on disk. */
export interface DiskReference {
  id: string;
  title: string;
  format: AdFormatId | (string & {});
  seconds: number | null;
  hasVideo: boolean;
  hasTranscript: boolean;
  /** For references already registered: where they came from. */
  source?: 'library' | 'upload' | 'disk' | (string & {});
}

/** POST /references: where the reference comes from. */
export type ReferenceSource =
  | {
      source: 'library';
      key: string;
      /** Not needed with noVideo. */
      mediaUrl?: string;
      transcript?: string;
      breakdown: AdBreakdown;
      format?: AdFormatId;
      title?: string;
      /** Register it without its video (the engine keeps the transcript and breakdown). */
      noVideo?: boolean;
    }
  | {
      source: 'upload';
      file: Blob;
      fileName?: string;
      format?: AdFormatId;
      title?: string;
      /** The video for a library reference registered without one (its refId). */
      into?: string;
    }
  | { source: 'disk'; id: string };

/** POST /references: what the engine answered. */
export interface ReferenceSaved {
  refId: string;
  /** The engine had it already (the same library reference, or the same disk reference). */
  reused: boolean;
  /** Null when an older engine did not say. */
  hasVideo: boolean | null;
  bytes: number | null;
}

/** GET /references/:id */
export interface ReferenceState {
  id: string;
  /** The engine is still saving its video. */
  saving: boolean;
  hasVideo: boolean;
  bytes: number | null;
  seconds: number | null;
}

// ─── Batches ────────────────────────────────────────────────────────────────

export type TaskStatus =
  | 'queued'
  | 'reference'
  | 'planning'
  | 'writing'
  | 'reviewing'
  | 'delivered'
  | 'question'
  | 'failed';

/** POST /batches → one task as confirmed in the app. */
export interface BatchTaskInput {
  name: string;
  product: string;
  angle: string;
  medium: string;
  formatId: AdFormatId;
  awareness?: string;
  refId?: string;
}

export interface BatchTaskState {
  name: string;
  product?: string;
  formatId: AdFormatId | null;
  refId?: string | null;
  status: TaskStatus;
  /** The last progress lines, oldest first (the list sends the last two). */
  lines: string[];
  /** Set once the brief is delivered. */
  briefId?: string | null;
  error?: string | null;
}

/** 'waiting': a question is open for her. */
export type BatchStatus = 'running' | 'waiting' | 'done' | 'cancelled' | 'failed' | (string & {});

/** GET /batches → one entry */
export interface BatchSummary {
  id: string;
  createdAt: string;
  updatedAt?: string;
  status: BatchStatus;
  tasks: BatchTaskState[];
  /** Why the run stopped, in plain words, when it failed or was stopped (null while it runs). */
  error?: string | null;
  /** The batch can be tried again: nothing runs for it and a task failed. */
  canRetry?: boolean;
}

/** A question the run could not answer from the note; her answer resumes it. */
export interface EngineQuestion {
  id: string;
  /** The task it concerns, by name, when it concerns one. */
  task?: string | null;
  /** The question, in the engine's words. */
  question: string;
  options?: string[];
  answered?: boolean;
  answer?: string;
}

/** GET /batches/:id (every task carries all its lines) */
export interface BatchDetail extends BatchSummary {
  note: string;
  questions: EngineQuestion[];
}

// ─── Events ─────────────────────────────────────────────────────────────────

interface EventBase {
  /** The stream's event id (used to resume after a reconnect). */
  id: number | null;
  at: string | null;
}

/** One server-sent event from a batch or a review, normalised. */
export type ProgressEvent =
  | (EventBase & { type: 'progress'; line: string; task: string | null; stage: string | null })
  | (EventBase & { type: 'status'; task: string | null; status: TaskStatus; briefId: string | null; line: string | null })
  | (EventBase & { type: 'question'; question: EngineQuestion })
  | (EventBase & { type: 'done'; ok: boolean; status: string | null; message: string | null })
  | (EventBase & { type: 'working'; rowId: string | null; target: string | null; state: 'start' | 'done' | 'failed'; message: string | null })
  | (EventBase & { type: 'other'; event: string; data: Record<string, unknown> });

// ─── Reviews ────────────────────────────────────────────────────────────────

export type SuggestionKind =
  | 'change-line'
  | 'change-visual'
  | 'change-overlay'
  | 'add-row'
  | 'remove-row'
  | 'instruction';

export type SuggestionState = 'open' | 'accepted' | 'dismissed';

/** The past feedback a suggestion repeats. */
export interface SuggestionFeedback {
  ledger?: string;
  item?: string;
  who?: string;
  date?: string;
  quote?: string;
}

export interface ReviewSuggestion {
  id: string;
  group: string;
  rank: 1 | 2 | 3;
  source: string;
  kind: SuggestionKind;
  /** The row it concerns; absent when the helper could not find the row. */
  rowId?: string | null;
  /** For add-row: the row it goes after. */
  afterRowId?: string | null;
  /** The row's label as the review wrote it (a place outside the table when it matches no row). */
  row?: string;
  /** For add-row: the label of the row it goes after, as the review wrote it. */
  afterRow?: string;
  field?: RowField;
  current: string;
  proposed?: string;
  instruction?: string;
  /** A short heading for the finding. */
  title?: string;
  why: string;
  feedback?: SuggestionFeedback;
  state: SuggestionState;
  /** False when it cannot be applied as written (its words or its row were not found,
   *  or it has no new words): shown as advice, accepted only with a note. */
  applicable?: boolean;
  /** Why it is advice only. */
  reason?: string;
}

/** A fact to confirm before the ad is built. */
export interface ConfirmItem {
  fact: string;
  /** The row labels that depend on it. */
  rows?: string[];
  /** How to check it. */
  check?: string;
}

/**
 * "For you to rule" (place, readings, default, fixes: one fix per reading,
 * possibly empty) and "Kept by rule" (line, rule) share this shape.
 */
export interface RuleItem {
  place?: string;
  readings?: string[];
  default?: string;
  fixes?: string[];
  line?: string;
  rule?: string;
}

export interface ReviewCounts {
  rank1: number;
  rank2: number;
  polish: number;
  toRule: number;
  keptByRule: number;
}

export type ReviewStatus = 'running' | 'done' | 'failed' | 'cancelled' | (string & {});

/** GET /reviews/:id: status and progress, then the result once done. */
export interface Review {
  id: string;
  briefId: string;
  depth?: 'default' | 'deep';
  status: ReviewStatus;
  /** The progress lines so far, oldest first. */
  progress: string[];
  error: string | null;
  verdict?: string | null;
  verdictWhy?: string | null;
  /** The awareness level the brief is labelled with, and the one its hook reads as. */
  labelled?: string | null;
  reads?: string | null;
  counts?: Partial<ReviewCounts>;
  confirmBeforeBuild?: ConfirmItem[];
  suggestions?: ReviewSuggestion[];
  toRule?: RuleItem[];
  keptByRule?: RuleItem[];
  holdsUp?: { what: string; item?: string }[];
  reportMarkdown?: string;
}

/** POST /reviews/:id/suggestions/:sid. 'reopen' puts a dismissed suggestion back to open (an accepted
 *  one is reopened by undoing its change; the engine answers 409 'accepted' otherwise). */
export type SuggestionAction = { action: 'accept'; instruction?: string } | { action: 'dismiss' } | { action: 'reopen' };

/** POST /briefs/:id/ops {op:'undo'}: the brief after the undo, plus the brief's latest review (when it
 *  has one) with every suggestion whose accepted change was undone back to 'open'. */
export interface UndoResult {
  brief: Brief;
  review: Review | null;
  /** The suggestions the undo reopened. */
  reopened: { reviewId: string; suggestionId: string }[];
}

export interface SuggestionResult {
  brief: Brief;
  suggestion: ReviewSuggestion;
  /** The rows that changed, when the engine says. */
  changed: string[];
}
