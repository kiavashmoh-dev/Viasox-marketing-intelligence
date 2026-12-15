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

// Paths relative to the skill folder, in reading order: every rule file a regeneration session works from.
export function ruleFiles(formatId, { promo = false } = {}) {
  if (formatId === 'ai-drama') {
    return ['SKILL.md', 'references/standing-rules.md', 'references/viasox-basics.md', 'references/brief-format.md',
      'references/drama-brief-and-production.md', 'references/crafting-our-drama.md',
      ...(promo ? ['references/cross-format-promo.md'] : [])];
  }
  return ['SKILL.md', 'references/standing-rules.md', 'references/viasox-basics.md', 'references/brief-format.md',
    'references/adapting-the-reference.md', ...(WEEKLY_KIND[formatId] || []), ...(promo ? ['references/kinds/promo.md'] : [])];
}

// The short files a regeneration session must have before its first answer: the product truth and the
// format's own line rules. The engine quotes their text into the session's first prompt (read from the
// installed skill at run time), so they cannot be skipped. Every other file of ruleFiles() is named, to
// be read when needed (they are long: SKILL.md, the standing rules, the adapting and drama guides).
export function quotedRuleFiles(formatId, { promo = false } = {}) {
  if (formatId === 'ai-drama') {
    return ['references/viasox-basics.md', 'references/brief-format.md', 'references/drama-checks.md',
      ...(promo ? ['references/cross-format-promo.md'] : [])];
  }
  return ['references/viasox-basics.md', 'references/brief-format.md', ...(WEEKLY_KIND[formatId] || []),
    ...(promo ? ['references/kinds/promo.md'] : [])];
}
