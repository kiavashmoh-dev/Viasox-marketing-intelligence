/**
 * The ad formats: the presets a reference, a task or a brief is tagged
 * with. One stable id per format (stored; never rename one) and the label
 * the screens show. The Reference Library tags references with them; the
 * writing and review modules will read them too.
 *
 * suggestAdFormat() guesses a format from free text by keywords alone. A
 * suggestion is only ever offered: nothing applies it by itself.
 *
 * Pure: no imports, no browser APIs.
 */

export type AdFormatId =
  | 'ai-drama'
  | 'ai-animation'
  | 'ai-song'
  | 'ai-lifestyle'
  | 'editing'
  | 'ugc'
  | 'gif'
  | 'founder'
  | 'agc';

export interface AdFormat {
  id: AdFormatId;
  label: string;
}

/** The nine presets, in the order the screens list them. */
export const AD_FORMATS: readonly AdFormat[] = [
  { id: 'ai-drama', label: 'AI drama' },
  { id: 'ai-animation', label: 'AI animation' },
  { id: 'ai-song', label: 'AI song' },
  { id: 'ai-lifestyle', label: 'AI lifestyle' },
  { id: 'editing', label: 'Editing' },
  { id: 'ugc', label: 'UGC' },
  { id: 'gif', label: 'GIF' },
  { id: 'founder', label: 'Founder' },
  { id: 'agc', label: 'AGC' },
];

export const AD_FORMAT_LABELS: Record<AdFormatId, string> = Object.fromEntries(
  AD_FORMATS.map((f) => [f.id, f.label]),
) as Record<AdFormatId, string>;

const IDS = new Set<string>(AD_FORMATS.map((f) => f.id));

export function isAdFormatId(value: unknown): value is AdFormatId {
  return typeof value === 'string' && IDS.has(value);
}

/** The label of a format id; '' for anything that is not one. */
export function adFormatLabel(id: string | null | undefined): string {
  return isAdFormatId(id) ? AD_FORMAT_LABELS[id] : '';
}

// ─── Suggestion ─────────────────────────────────────────────────────────────

/** Lowercase words, with CamelCase codes split ("AIAnimation" → "ai animation",
 *  "SelfieUGC" → "selfie ugc") and everything that is not a letter or digit
 *  turned into a space. Padded with spaces so a phrase can be matched as
 *  " word ". */
function normalize(text: string): string {
  const split = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return ` ${split} `;
}

/** Whole words or phrases (already normalized) that point to one format. */
const KEYWORDS: Record<AdFormatId, string[]> = {
  'ai-song': ['song', 'songs', 'jingle', 'sung', 'singing', 'sings', 'lyric', 'lyrics', 'music video', 'musical'],
  'ai-drama': ['drama', 'dramas', 'short film', 'mini film', 'ai film', 'soap opera', 'telenovela', 'mini series', 'miniseries'],
  'ai-animation': ['animation', 'animated', 'cartoon', 'claymation', 'anime', 'pixar', 'stop motion'],
  'ai-lifestyle': ['ai lifestyle'],
  editing: ['editing', 'edit', 'edited', 'montage', 'b roll', 'broll', 'compilation', 'stock footage', 'library footage'],
  ugc: ['ugc', 'testimonial', 'testimonials', 'selfie', 'creator', 'unboxing', 'street interview'],
  gif: ['gif', 'gifs', 'cinemagraph'],
  founder: ['founder', 'founders', 'co founder', 'cofounder', 'ceo'],
  agc: ['agc', 'actor generated', 'actor generated content'],
};

/** When both match, the first is the more specific reading and wins:
 *  "animated song" is a song, "animated GIF" a GIF, "founder selfie" a
 *  founder ad, "AGC testimonial" an AGC ad. */
const OUTRANKS: [AdFormatId, AdFormatId][] = [
  ['ai-song', 'ai-animation'],
  ['gif', 'ai-animation'],
  ['founder', 'ugc'],
  ['agc', 'ugc'],
  ['ai-lifestyle', 'editing'],
];

/**
 * Suggests the format a free-text description points to: a breakdown's
 * "format" sentence, an ad name's Format code ("AIAnimation", "SelfieUGC"),
 * or any short phrase ("animated song", "founder to camera"). Keyword
 * matching only. Returns null when nothing matches, or when the text points
 * to more than one format and none is clearly the more specific.
 */
export function suggestAdFormat(text: string | null | undefined): AdFormatId | null {
  if (typeof text !== 'string' || text.trim() === '') return null;
  const hay = normalize(text);
  const found = new Set<AdFormatId>();
  for (const f of AD_FORMATS) {
    if (KEYWORDS[f.id].some((k) => hay.includes(` ${k} `))) found.add(f.id);
  }
  // "AI" with "lifestyle" anywhere in the text, e.g. "lifestyle scenes, made with AI".
  if (hay.includes(' lifestyle ') && hay.includes(' ai ')) found.add('ai-lifestyle');
  for (const [winner, loser] of OUTRANKS) if (found.has(winner)) found.delete(loser);
  return found.size === 1 ? [...found][0] : null;
}
