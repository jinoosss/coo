/**
 * Removes what could disguise text written by someone else (messages,
 * campaign titles, token names): control characters (but newline and tab),
 * bidirectional marks and overrides (U+061C, U+200E/F, U+202A-E,
 * U+2066-9), which can make text read in a different order than it is
 * written, invisible characters (zero width U+200B-D, word joiner U+2060,
 * BOM U+FEFF), line and paragraph separators (U+2028/9) and U+FFFD.
 */
export function cleanMessage(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060\u2066-\u2069\ufeff\ufffd]/g, '');
}

/** cleanMessage on one line: also turns newlines and tabs into spaces (titles, symbols). */
export function cleanLine(text: string): string {
  return cleanMessage(text).replace(/[\n\t]/g, ' ');
}
