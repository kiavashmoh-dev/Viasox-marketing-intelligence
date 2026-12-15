/**
 * Ad-format tags on references: reading a tag safely, the suggestion for a
 * reference, and the selector later modules use to show only the saved
 * references of one format. Pure.
 */

import { isAdFormatId, suggestAdFormat } from '../core/adFormats';
import type { AdFormatId } from '../core/adFormats';
import type { AdBreakdown, LibraryEntry } from './researchTypes';

/** The entry's tag, or null when it has none (or holds something that is
 *  not a preset id). */
export function entryAdFormat(entry: Pick<LibraryEntry, 'adFormat'>): AdFormatId | null {
  return isAdFormatId(entry.adFormat) ? entry.adFormat : null;
}

/** The Format code of a 14-part ad name (its seventh part, e.g.
 *  "AIAnimation"), or null when the name has fewer parts. */
export function adNameFormatCode(adName: string | null | undefined): string | null {
  if (typeof adName !== 'string') return null;
  const parts = adName.trim().split('_');
  if (parts.length < 7) return null;
  const code = parts[6].trim();
  return code && code.toUpperCase() !== 'TBD' ? code : null;
}

/** The format a reference's breakdown points to: from the ad name's Format
 *  code and from the "format" sentence. null when neither suggests one, or
 *  when the two disagree. Only a suggestion: never applied by itself. */
export function suggestReferenceFormat(breakdown: Pick<AdBreakdown, 'format' | 'adName'>): AdFormatId | null {
  const fromName = suggestAdFormat(adNameFormatCode(breakdown.adName));
  const fromText = suggestAdFormat(breakdown.format);
  if (fromName && fromText && fromName !== fromText) return null;
  return fromName ?? fromText;
}

/** The library entries tagged with one format, newest first (by when each
 *  entered the library). Does not change the list it is given. */
export function referencesWithFormat(entries: readonly LibraryEntry[], format: AdFormatId): LibraryEntry[] {
  return entries.filter((e) => entryAdFormat(e) === format).sort((a, b) => b.savedAt - a.savedAt);
}
