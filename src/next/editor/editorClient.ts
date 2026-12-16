/**
 * The calls the editor page makes, and where they go: the engine's client
 * from the connection store, unless a stand-in has been set (the dev page's
 * sample mode sets one, so the page can be looked at with no engine).
 */

import type { EngineClient } from '../engine/engineClient';
import { getClient } from '../engine/engineConnection';

export type EditorClient = Pick<
  EngineClient,
  'getBrief' | 'applyOp' | 'regen' | 'exportDocx' | 'getReview' | 'reviewEvents' | 'resolveSuggestion' | 'acceptSuggestionSet'
>;

let standIn: EditorClient | null = null;

/** Dev only: answer every editor call from this client instead of the engine. */
export function setEditorStandIn(client: EditorClient | null): void {
  standIn = client;
}

export function editorClient(): EditorClient {
  return standIn ?? getClient();
}

/** True while a stand-in answers (no engine connection is needed). */
export function usingStandIn(): boolean {
  return standIn !== null;
}
