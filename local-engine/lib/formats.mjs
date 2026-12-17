// The nine ad formats (the same ids as the app's src/next/core/adFormats.ts), which skill writes
// each, and which of the skill's own files a regeneration session reads first.
import fs from 'node:fs';
import path from 'node:path';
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

// Formats with a skill of their own: its key in the config's `skills`, and the short name its own files carry
// (references/<short>-checks.md, crafting-our-<short>.md, <short>-brief-and-production.md). A format moves to its
// own skill the moment that skill is installed; until then the general writing skill writes it.
const OWN = {
  'ai-drama': { key: 'drama', short: 'drama' },
  'ai-animation': { key: 'animation', short: 'animation' },
  'ai-song': { key: 'song', short: 'song' },
  'ai-lifestyle': { key: 'lifestyle', short: 'lifestyle' },
  editing: { key: 'editing', short: 'editing' },
};

function ownSkill(cfg, formatId) {
  const o = Object.prototype.hasOwnProperty.call(OWN, formatId) ? OWN[formatId] : null;
  const name = o && cfg.skills[o.key];
  if (!name) return null;
  if (formatId !== 'ai-drama' && !fs.existsSync(path.join(cfg.skillsDir, name, 'SKILL.md'))) return null;
  return { name, short: o.short };
}

export function skillFor(cfg, formatId) {
  return ownSkill(cfg, formatId)?.name || cfg.skills.writing;
}

// The short name of the format's own files, or null when the general writing skill writes it.
export const shortFor = (cfg, formatId) => ownSkill(cfg, formatId)?.short || null;

const defaultShort = (formatId) => (formatId === 'ai-drama' ? 'drama' : null);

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
export function ruleFiles(formatId, { promo = false, short = defaultShort(formatId) } = {}) {
  if (short) {
    return ['SKILL.md', 'references/standing-rules.md', 'references/viasox-basics.md', 'references/brief-format.md',
      `references/${short}-brief-and-production.md`, `references/crafting-our-${short}.md`,
      ...(promo ? ['references/cross-format-promo.md'] : [])];
  }
  return ['SKILL.md', 'references/standing-rules.md', 'references/viasox-basics.md', 'references/brief-format.md',
    'references/adapting-the-reference.md', ...(WEEKLY_KIND[formatId] || []), ...(promo ? ['references/kinds/promo.md'] : [])];
}

// The short files a regeneration session must have before its first answer: the product truth and the
// format's own line rules. The engine quotes their text into the session's first prompt (read from the
// installed skill at run time), so they cannot be skipped. Every other file of ruleFiles() is named, to
// be read when needed (they are long: SKILL.md, the standing rules, the adapting and drama guides).
export function quotedRuleFiles(formatId, { promo = false, short = defaultShort(formatId) } = {}) {
  if (short) {
    return ['references/viasox-basics.md', 'references/brief-format.md', `references/${short}-checks.md`,
      ...(promo ? ['references/cross-format-promo.md'] : [])];
  }
  return ['references/viasox-basics.md', 'references/brief-format.md', ...(WEEKLY_KIND[formatId] || []),
    ...(promo ? ['references/kinds/promo.md'] : [])];
}

// The limits a picture (and line) cell must keep, read now from the installed checker of the brief's format
// (its scripts/check.py), so a review is told them as numbers. Only what the checker's own messages state is
// read; nothing is stored here. -> one plain line per limit, or a line saying they could not be read.
export function cellLimits(cfg, formatId) {
  const skill = skillFor(cfg, isFormat(formatId) ? formatId : 'editing');
  const file = path.join(cfg.skillsDir, skill, 'scripts', 'check.py');
  let src = '';
  try { src = fs.readFileSync(file, 'utf8'); } catch { /* not installed */ }
  const out = [];
  const num = (rx) => { const m = src.match(rx); return m ? m[1] : null; };
  if (formatId === 'ai-drama') {
    const pic = num(/picture over (\d+) words/); if (pic) out.push(`- A picture cell (shot) has at most ${pic} words.`);
    const start = num(/picture must start with ([A-Z][A-Z, ]*?(?: or [A-Z]+)?):/); if (start) out.push(`- A picture cell starts with ${start}.`);
    const line = num(/line over (\d+) words/); if (line) out.push(`- A spoken line has at most ${line} words.`);
    const form = num(/a spoken line must read '([^']+)'/); if (form) out.push(`- A spoken line reads '${form}'.`);
    if (/without SYNC or OVER in the picture cell/.test(src)) out.push('- A spoken row says SYNC or OVER in its picture cell.');
    const sil = num(/a silent clip over (\d+) s/); if (sil) out.push(`- A silent row states its seconds in the picture as "(silent, N s)", at most ${sil} s.`);
  } else if (formatId === 'editing') {
    const tags = src.match(/^TAGS = \[([^\]]*)\]/m);
    if (tags) {
      const list = [...tags[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
      if (list.length) out.push(`- A picture cell starts with one of the library tags: ${list.join(' · ')}.`);
    }
  } else if (['ai-animation', 'ai-song', 'ai-lifestyle'].includes(formatId)) {
    const pre = num(/visual cell without an? ([A-Z][A-Z /]+?) prefix/); if (pre) out.push(`- An animation picture cell starts with ${pre.split(' / ').join(', ')} (or a library tag).`);
  }
  return out.length ? out.join('\n') : `- (No cell limits could be read from ${file}; run that checker on the brief with your suggestions applied.)`;
}
