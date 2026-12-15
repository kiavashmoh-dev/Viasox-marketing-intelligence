/**
 * What a box on the written script saves. A drama line shows its speaker in
 * its own column and only the words in the box ("LENA" | "Oh my goodness!"),
 * so the box's text is never the whole spoken line: saving puts the row's
 * speaker back in front ("LENA: " + the words). If she types her own "NAME: "
 * in capitals, that name replaces the speaker. An empty box makes the row
 * silent (no line at all, never a bare "LENA:").
 *
 * Pure: no React, no browser APIs. Checked by scripts/dev/check-script-line.mjs.
 */

import { splitSpeaker } from './editorFormat';

/** A typed name with nothing after it ("JUNE:"). */
const BARE_NAME = /^[A-Z][A-Z0-9 .'’()-]{1,40}:$/;

/**
 * The row's new spoken line from what she typed in the script's box.
 * `currentLine` is the row's line as the engine last returned it
 * ("LENA: Oh my goodness!"); `typed` is the box's text (words only).
 */
export function joinScriptLine(currentLine: string, typed: string): string {
  const words = typed.trim();
  if (!words) return '';
  // Her own speaker, in capitals: hers wins.
  if (BARE_NAME.test(words) || splitSpeaker(words).speaker) return words;
  const { speaker } = splitSpeaker(currentLine);
  return speaker ? `${speaker}: ${words}` : words;
}

/** What the script's box holds for a row: the words without the speaker. */
export function scriptBoxText(currentLine: string): string {
  return splitSpeaker(currentLine).text.trim();
}
