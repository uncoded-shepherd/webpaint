/**
 * Where a line may end, following the parts of UAX #14 that matter for letters
 * typed into a picture. Every browser breaks lines a little differently; one set
 * of rules here is what makes the text wrap the same in all of them.
 */

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
// Thai and its neighbours write no spaces between words; the browser has the dictionary.
const words = new Intl.Segmenter(undefined, { granularity: 'word' });

/** Nothing here can join its neighbour, except CR before LF, which never gets this far. */
const SIMPLE = /^[\t\x20-\x7e\xa0-\u02ff\u2010-\u2027]*$/;
const HAS_DICTIONARY_SCRIPT = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const DICTIONARY_SCRIPT = /^[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

const SPACE = /^[\t \u1680\u2000-\u2006\u2008-\u200a\u200b\u205f]/;
const HYPHEN = /^[-\u2010\u2012-\u2014]/;
const GLUE = /^[\xa0\u2007\u202f\u2060\ufeff]/;
/** Ideographs, kana, Hangul syllables, wide punctuation and emoji: a break fits on either side. */
const WIDE =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}\uac00-\ud7af\u3000-\u303f\uff01-\uff60]|^\p{Extended_Pictographic}|^\p{Regional_Indicator}/u;
const NOT_WIDE = /^[\xa9\xae\u2122]/;
/** Must not start a line: closing marks, small kana, sound marks, most punctuation. */
const NEVER_FIRST =
  /^[\p{Pe}\p{Pf}!,.:;?\u3001\u3002\u3005\u303b\u3041\u3043\u3045\u3047\u3049\u3063\u3083\u3085\u3087\u308e\u3095\u3096\u309b-\u309e\u30a1\u30a3\u30a5\u30a7\u30a9\u30c3\u30e3\u30e5\u30e7\u30ee\u30f5\u30f6\u30fb-\u30fe\u2026\u2025\uff01\uff0c\uff0e\uff1a\uff1b\uff1f\uff61\uff64\uff70]/u;
/** Must not end a line: opening brackets and quotes, currency signs before an amount. */
const NEVER_LAST = /^[\p{Ps}\p{Pi}$\xa3\xa5\u20ac\uff04\uffe5\uffe1]/u;

/** Every position a caret can take, from 0 to the length. An emoji or an accented letter is one step. */
export function graphemeBoundaries(text: string): number[] {
  if (SIMPLE.test(text)) return Array.from({ length: text.length + 1 }, (_, i) => i);
  const at = [0];
  for (const { index, segment } of graphemes.segment(text)) at.push(index + segment.length);
  return at;
}

/** Ends of the pieces a paragraph may be broken into, in order; the last is its length. */
export function breakOpportunities(paragraph: string): number[] {
  if (paragraph === '') return [];
  const at = graphemeBoundaries(paragraph);
  const wordStarts = new Set<number>();
  if (HAS_DICTIONARY_SCRIPT.test(paragraph)) {
    for (const { index } of words.segment(paragraph)) wordStarts.add(index);
  }
  const breaks: number[] = [];
  for (let i = 1; i < at.length - 1; i++) {
    const here = at[i]!;
    const before = paragraph.slice(at[i - 1], here);
    const after = paragraph.slice(here, at[i + 1]);
    if (mayBreak(before, after, i > 1 ? paragraph[at[i - 1]! - 1]! : ' ', wordStarts.has(here))) {
      breaks.push(here);
    }
  }
  breaks.push(paragraph.length);
  return breaks;
}

/** `earlier` is the character before `before`. */
function mayBreak(before: string, after: string, earlier: string, isWordStart: boolean): boolean {
  // Spaces stay with the word before them and hang over the edge.
  if (SPACE.test(after)) return false;
  if (SPACE.test(before)) return true;
  if (GLUE.test(before) || GLUE.test(after)) return false;
  if (NEVER_FIRST.test(after) || NEVER_LAST.test(before)) return false;
  // Not before a digit or after a space: "-5" and "2020-12" hold together.
  if (HYPHEN.test(before)) {
    return !HYPHEN.test(after) && !SPACE.test(earlier) && !/^\p{Nd}/u.test(after);
  }
  if (isWide(before) || isWide(after)) return !HYPHEN.test(after);
  return isWordStart && (DICTIONARY_SCRIPT.test(before) || DICTIONARY_SCRIPT.test(after));
}

const isWide = (text: string): boolean => WIDE.test(text) && !NOT_WIDE.test(text);

/** Start and end of the word at a position, or of the run of spaces or marks there. */
export function wordAt(text: string, at: number): { start: number; end: number } {
  const start = text.lastIndexOf('\n', at - 1) + 1;
  const newline = text.indexOf('\n', at);
  const paragraph = text.slice(start, newline < 0 ? undefined : newline);
  // At the very end, the word before the position rather than nothing.
  const inside = Math.min(at - start, Math.max(0, paragraph.length - 1));
  const found = words.segment(paragraph).containing(inside);
  return found
    ? { start: start + found.index, end: start + found.index + found.segment.length }
    : { start, end: start };
}
