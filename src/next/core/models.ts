/**
 * Model IDs for the new engine (src/next/). The old engine's model config
 * lives in src/legacy/config/models.ts and is never read from here.
 *
 * The research agent's streaming tool loop (./claudeAgent.ts) resolves its
 * model once per conversation: on a model-access failure it switches to the
 * fallback and stays there, so the prompt cache and thinking blocks are never
 * split across models mid-conversation.
 */

/** Research agent primary model. */
export const RESEARCH_AGENT_MODEL = 'claude-fable-5-2';

/** Research agent fallback when the key cannot use the primary. */
export const RESEARCH_AGENT_FALLBACK_MODEL = 'claude-opus-5-5';
