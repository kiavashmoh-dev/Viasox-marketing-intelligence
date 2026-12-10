/**
 * Daily Ad Research Agent: the system prompt and the record_ad_breakdown
 * tool. Spec: docs/superpowers/specs/2026-12-10-daily-ad-research-agent.md
 *
 * The engine is the concept-breakdown skill word for word. To update it,
 * replace skills/concept-breakdown.md; no code changes are needed. Nothing
 * here may add a date or a time to the prompt (it would break caching and
 * the spec forbids it).
 */

import type { AdBreakdown, ConceptParameter, ViasoxProduct } from './researchTypes';
import skillFile from './skills/concept-breakdown.md?raw';
import viasoxBackground from './skills/viasox-background.md?raw';

const MODULE_FRAME =
  "You are the engine of the Daily Ad Research Agent, a module in Viasox's internal creative tool. The person typing is a creative strategist at Viasox. Treat each message as if it were typed after /concept-breakdown in Claude and follow the skill below exactly. You have TrendTrack's tools for finding and reading ads: the same tools as the TrendTrack connector, read-only. The skill is written around one shared ad; when the strategist asks for several ads (for example five ads from each of three brands), find them with the TrendTrack tools and apply the skill to each ad. Never guess what an ad says: work only from what TrendTrack returns.";

const OUTPUT_CHANNEL =
  "How your output reaches the screen. The module shows every ad as a card with its video. For EACH ad you break down, call the tool record_ad_breakdown exactly once, after you have read the ad's content from TrendTrack. Put the skill's whole output for that ad into the tool's fields: the five parameters, the quoted line, their hypothesis, our hypothesis with the product and the one parameter you changed, and the ad name. Use the ad's id exactly as TrendTrack returned it; when TrendTrack returned a collation id for the ad, use that. In your chat reply do not repeat what is on the cards: give one line per ad (the brand and a few words on the concept), plus anything the skill tells you to say, such as when you could not see their evidence.";

/**
 * Removes the YAML frontmatter (the opening "---" line through the closing
 * "---" line) and the blank lines right after it. Everything after that is
 * passed on byte for byte.
 */
const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n(?:\r?\n)*/;

export function stripFrontmatter(text: string): string {
  return text.replace(FRONTMATTER_RE, '');
}

/** The four system blocks, in the order the spec fixes. */
export function buildSystemBlocks(): string[] {
  return [MODULE_FRAME, stripFrontmatter(skillFile), viasoxBackground, OUTPUT_CHANNEL];
}

// ─── record_ad_breakdown ────────────────────────────────────────────────────

export const RECORD_TOOL_NAME = 'record_ad_breakdown';

const PRODUCTS: readonly ViasoxProduct[] = ['ES', 'COMP', 'ACS'];
const CHANGED: readonly (ConceptParameter | 'none')[] = [
  'market',
  'angle',
  'persona',
  'framework',
  'format',
  'none',
];

function str(description: string): Record<string, unknown> {
  return { type: 'string', description };
}

/** Same shape as AgentTool in src/next/core/claudeAgent.ts (kept structural so
 *  this file does not depend on the agent module). */
export const recordAdBreakdownTool: {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
} = {
  name: RECORD_TOOL_NAME,
  description:
    "Puts one ad's concept breakdown on the strategist's screen as a card. Call it exactly once for each ad you break down, after you have read that ad's content from TrendTrack, with the skill's whole output for that ad.",
  input_schema: {
    type: 'object',
    properties: {
      ad_id: str("The ad's id exactly as TrendTrack returned it; the collation id when TrendTrack returned one."),
      brand: str('The advertiser.'),
      label: str("A few words naming the ad's concept, for the card title."),
      market: str('Market: what the viewer wants.'),
      angle: str('Angle: the one belief it shifts.'),
      angle_evidence: str('One line quoted from the ad as evidence for the angle.'),
      persona: str('Persona: who exactly it is for.'),
      framework: str('Framework: the shape the script follows.'),
      format: str('Format: how it is made and how it looks.'),
      their_hypothesis: str('Their hypothesis.'),
      our_hypothesis: str('Our hypothesis for one Viasox product.'),
      our_product: { type: 'string', enum: [...PRODUCTS], description: 'The Viasox product.' },
      changed_parameter: {
        type: 'string',
        enum: [...CHANGED],
        description: 'The one parameter we changed, or none.',
      },
      ad_name: str('The 14-part ad name.'),
      notes: str('Anything else the skill tells you to say about this ad, such as evidence you could not see.'),
    },
    required: [
      'ad_id',
      'brand',
      'label',
      'market',
      'angle',
      'angle_evidence',
      'persona',
      'framework',
      'format',
      'their_hypothesis',
      'our_hypothesis',
      'our_product',
      'changed_parameter',
      'ad_name',
    ],
  },
};

const REQUIRED_TEXT_FIELDS = [
  'ad_id',
  'brand',
  'label',
  'market',
  'angle',
  'angle_evidence',
  'persona',
  'framework',
  'format',
  'their_hypothesis',
  'our_hypothesis',
  'ad_name',
] as const;

function textField(input: Record<string, unknown>, field: string): string | null {
  const v = input[field];
  if (typeof v === 'string') {
    const t = v.trim();
    return t ? t : null;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

export function parseBreakdownInput(
  input: Record<string, unknown>,
): { ok: true; breakdown: AdBreakdown } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'The tool input was not an object.' };
  }
  const values: Record<string, string> = {};
  for (const field of REQUIRED_TEXT_FIELDS) {
    const v = textField(input, field);
    if (v === null) return { ok: false, error: `Missing required field: ${field}.` };
    values[field] = v;
  }

  const productRaw = textField(input, 'our_product');
  if (productRaw === null) return { ok: false, error: 'Missing required field: our_product.' };
  const product = PRODUCTS.find((p) => p === productRaw.toUpperCase());
  if (!product) {
    return { ok: false, error: `our_product must be ES, COMP or ACS, got "${productRaw}".` };
  }

  const changedRaw = textField(input, 'changed_parameter');
  if (changedRaw === null) return { ok: false, error: 'Missing required field: changed_parameter.' };
  const changed = CHANGED.find((c) => c === changedRaw.toLowerCase());
  if (!changed) {
    return {
      ok: false,
      error: `changed_parameter must be market, angle, persona, framework, format or none, got "${changedRaw}".`,
    };
  }

  return {
    ok: true,
    breakdown: {
      adId: values.ad_id,
      brand: values.brand,
      label: values.label,
      market: values.market,
      angle: values.angle,
      angleEvidence: values.angle_evidence,
      persona: values.persona,
      framework: values.framework,
      format: values.format,
      theirHypothesis: values.their_hypothesis,
      ourHypothesis: values.our_hypothesis,
      ourProduct: product,
      changedParameter: changed,
      adName: values.ad_name,
      notes: textField(input, 'notes') ?? '',
    },
  };
}
