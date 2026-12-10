/**
 * Daily Ad Research Agent: the status lines shown while the agent works.
 * Spec: docs/superpowers/specs/2026-12-10-daily-ad-research-agent.md
 * ("Version 2", Engine and session). Plain present-tense words, with the
 * brand or query when the tool call names one.
 */

/** Shown while the model is writing and no tool is running. */
export const THINKING = 'Thinking';

const NAME_MAX = 48;

/** Argument names that carry the brand or the query, most specific first. */
const SUBJECT_KEYS = [
  'brand',
  'brand_name',
  'advertiser',
  'advertiser_name',
  'query',
  'keywords',
  'keyword',
  'search',
  'term',
  'name',
  'domain',
];

function clean(v: unknown): string | null {
  let text: string | null = null;
  if (typeof v === 'string') text = v;
  else if (Array.isArray(v)) {
    const parts = v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim());
    text = parts.length ? parts.join(', ') : null;
  }
  if (text === null) return null;
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return null;
  return t.length > NAME_MAX ? `${t.slice(0, NAME_MAX - 1)}…` : t;
}

function subjectOf(input: Record<string, unknown>): string | null {
  if (!input || typeof input !== 'object') return null;
  for (const key of SUBJECT_KEYS) {
    const v = clean(input[key]);
    if (v) return v;
  }
  return null;
}

/** The status line for one tool call. */
export function describeActivity(toolName: string, input: Record<string, unknown>): string {
  const args = input && typeof input === 'object' ? input : {};
  switch (toolName) {
    case 'search_ads': {
      const s = subjectOf(args);
      return s ? `Finding ads for "${s}"` : 'Finding ads';
    }
    case 'scan_ad':
      return 'Reading an ad';
    case 'lookup': {
      const s = subjectOf(args);
      return s ? `Looking up ${s}` : 'Looking something up';
    }
    case 'list_boards':
      return 'Opening your TrendTrack boards';
    case 'get_board':
    case 'list_board_items':
      return 'Reading your board';
    case 'list_tracked_brands':
      return 'Checking your tracked brands';
    case 'get_brandtracker_scaling_ads':
      return 'Finding the fastest risers';
    case 'record_ad_breakdown': {
      const brand = clean(args.brand);
      const label = clean(args.label);
      if (brand && label) return `Breaking down ${brand}: ${label}`;
      if (brand) return `Breaking down ${brand}`;
      return 'Breaking down an ad';
    }
    case 'usage_get':
      return 'Checking credits';
    default:
      return 'Working in TrendTrack';
  }
}
