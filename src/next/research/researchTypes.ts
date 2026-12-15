/**
 * Daily Ad Research Agent: shared types (the contract between the engine,
 * the store and the screen). Spec: docs/superpowers/specs/
 * 2026-12-10-daily-ad-research-agent.md
 *
 * No enums (erasableSyntaxOnly); string unions only.
 */

import type { AdFormatId } from '../core/adFormats';

/** Where the strategist put a reference during a review. */
export type ReviewBucket = 'unsorted' | 'keep' | 'reject';

export type ConceptParameter = 'market' | 'angle' | 'persona' | 'framework' | 'format';

export type ViasoxProduct = 'ES' | 'COMP' | 'ACS';

/** Numbers TrendTrack reports for an ad. Every field may be missing. */
export interface AdStats {
  rank: number | null;
  rankDelta: number | null;
  rankWindow: string | null;
  daysRunning: number | null;
  startDate: string | null;
  active: boolean | null;
  reach: number | null;
  estimatedSpend: number | null;
  duplicates: number | null;
}

/** One ad as TrendTrack returned it, normalized for the screen. */
export interface ResearchAd {
  /** Library key: collationId when present, else adId. */
  key: string;
  adId: string;
  collationId: string | null;
  brand: string;
  advertiserLogoUrl: string | null;
  mediaType: 'video' | 'image' | 'unknown';
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  title: string | null;
  body: string | null;
  transcript: string | null;
  cta: string | null;
  landingPageUrl: string | null;
  stats: AdStats;
  /** Which TrendTrack tool returned it. */
  sourceTool: string;
  /** The record exactly as TrendTrack returned it. */
  raw: unknown;
}

/** What the model sends through the record_ad_breakdown tool: the skill's
 *  output for one ad, in fields. */
export interface AdBreakdown {
  adId: string;
  brand: string;
  /** A few words naming the ad's concept, for the card title. */
  label: string;
  market: string;
  angle: string;
  /** One line quoted from the ad as evidence for the angle. */
  angleEvidence: string;
  persona: string;
  framework: string;
  format: string;
  theirHypothesis: string;
  ourHypothesis: string;
  ourProduct: ViasoxProduct;
  changedParameter: ConceptParameter | 'none';
  /** The 14-part ad name. */
  adName: string;
  notes: string;
}

/** A reference found in a run and not yet confirmed. Lives inside its run
 *  record until the review is confirmed; never in the library before that. */
export interface Candidate {
  key: string;
  /** null when the model named an ad id TrendTrack never returned in this conversation. */
  ad: ResearchAd | null;
  breakdown: AdBreakdown;
  bucket: ReviewBucket;
  foundAt: number;
  /** The Reference Library already holds this key. */
  inLibrary: boolean;
  /** true for built-in sample references (never stored in the library). */
  sample?: boolean;
  /** The ad format she gave it in the review. Absent: not touched (Confirm
   *  keeps the library's existing tag); null: cleared; else the new tag. */
  adFormat?: AdFormatId | null;
}

/** A row of the Reference Library: a reference confirmed as Keeping. */
export interface LibraryEntry {
  key: string;
  ad: ResearchAd | null;
  breakdown: AdBreakdown;
  /** The strategist's own note. */
  note: string;
  /** The ad format she tagged it with (one preset id). Absent or null:
   *  not tagged yet. Entries saved before tags existed have no field. */
  adFormat?: AdFormatId | null;
  /** The run that last confirmed it. */
  runId: string;
  /** When it first entered the library. */
  savedAt: number;
  updatedAt: number;
}

export type TranscriptEntry =
  | { kind: 'user'; text: string; at: number }
  | { kind: 'assistant'; text: string; at: number }
  | { kind: 'tool'; name: string; summary: string; ok: boolean; ms: number | null; at: number }
  | { kind: 'notice'; text: string; at: number }
  | { kind: 'error'; text: string; at: number };

export type RunStatus = 'running' | 'done' | 'error' | 'cancelled';

/** One conversation with the agent. */
export interface ResearchRun {
  id: string;
  startedAt: number;
  updatedAt: number;
  /** The first request, shortened. */
  title: string;
  model: string | null;
  transcript: TranscriptEntry[];
  creditsBefore: number | null;
  creditsAfter: number | null;
  status: RunStatus;
  /** The references found and not yet confirmed, with their buckets.
   *  Emptied when the review is confirmed or discarded. */
  candidates: Candidate[];
  review: 'open' | 'confirmed';
  confirmedAt: number | null;
  keptCount: number;
  discardedCount: number;
  /** true for the built-in sample run (Confirm stores nothing). */
  sample?: boolean;
}

/** What the running turn has done so far (researchProgress.ts). */
export interface ResearchProgress {
  /** Brands whose ads were searched, as the agent typed them (a name or a website). */
  brandsSearched: string[];
  /** Keys of the ads it opened. */
  adsRead: string[];
  /** Brands whose opened videos all came without a script, with no reference yet. */
  noScript: string[];
  /** Brands with a script or a reference: never in noScript again. */
  settled: string[];
}

/** What the engine tells the screen while a turn runs. */
export type EngineEvent =
  | { type: 'text-delta'; delta: string }
  | { type: 'assistant-text'; text: string }
  /** The reply has started to write up a reference. */
  | { type: 'writing' }
  /** activity is null when its line was already shown (a reference put on
   *  screen while the reply was still being written). */
  | { type: 'tool-start'; name: string; summary: string; activity: string | null }
  | { type: 'tool-end'; name: string; summary: string; ok: boolean; ms: number }
  | { type: 'candidate'; candidate: Candidate }
  | { type: 'progress'; progress: ResearchProgress }
  | { type: 'model'; model: string }
  | { type: 'credits'; remaining: number | null }
  | { type: 'notice'; text: string };

/** TrendTrack credit readout. */
export interface CreditReadout {
  remaining: number | null;
  used: number | null;
  limit: number | null;
  periodEnd: string | null;
}

/** What the Worker says about itself and the key. */
export interface ProxyStatus {
  reachable: boolean;
  /** A TrendTrack key is configured in the Worker. */
  hasKey: boolean;
  /** The Worker is serving canned data (local testing). */
  mock: boolean;
  /** null = not checked. */
  keyValid: boolean | null;
  /** The access code was accepted. null = not checked. */
  accessOk: boolean | null;
  workspace: string | null;
  error: string | null;
}
