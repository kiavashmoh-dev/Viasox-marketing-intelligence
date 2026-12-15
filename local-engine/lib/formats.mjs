// The nine ad formats (the same ids as the app's src/next/core/adFormats.ts), which skill writes
// each, and which of the skill's own files a regeneration session reads first.
export const FORMATS = {
  'ai-drama': 'AI drama',
  'ai-animation': 'AI animation',
  'ai-song': 'AI song',
  'ai-lifestyle': 'AI lifestyle',
  editing: 'Editing',
  ugc: 'UGC',
  gif: 'GIF',
  founder: 'Founder',
  agc: 'AGC',
};

export const isFormat = (id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(FORMATS, id);

export function skillFor(cfg, formatId) {
  return formatId === 'ai-drama' ? cfg.skills.drama : cfg.skills.writing;
}

const WEEKLY_KIND = {
  'ai-animation': ['references/kinds/ai-animation.md'],
  'ai-song': ['references/kinds/song.md', 'references/kinds/ai-animation.md'],
  'ai-lifestyle': ['references/kinds/ai-animation.md'],
  editing: [],
  ugc: ['references/kinds/creator-brief.md'],
  gif: ['references/kinds/gif.md'],
  founder: ['references/kinds/founder.md'],
  agc: ['references/kinds/avatar-sheet.md'],
};

// Paths relative to the skill folder, in reading order.
export function ruleFiles(formatId, { promo = false } = {}) {
  if (formatId === 'ai-drama') {
    return ['SKILL.md', 'references/standing-rules.md', 'references/viasox-basics.md', 'references/brief-format.md',
      'references/drama-brief-and-production.md', 'references/crafting-our-drama.md',
      ...(promo ? ['references/cross-format-promo.md'] : [])];
  }
  return ['SKILL.md', 'references/standing-rules.md', 'references/viasox-basics.md', 'references/brief-format.md',
    'references/adapting-the-reference.md', ...(WEEKLY_KIND[formatId] || []), ...(promo ? ['references/kinds/promo.md'] : [])];
}
