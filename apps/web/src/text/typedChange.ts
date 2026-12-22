/** What a text field did to its text: `[from, to)` of the old text became `text`. */
export interface TypedChange {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

/**
 * Work out an edit from the field before and after it. The input event names the
 * kind of edit but not reliably the place, and spelling correction, dictation and
 * the emoji picker all replace text away from the caret.
 *
 * `from` and `to` are the selection before the edit, `caret` the one after it.
 * They settle what the texts alone leave open: which of two equal letters went.
 */
export function typedChange(
  before: string,
  { from, to }: { readonly from: number; readonly to: number },
  after: string,
  caret: number,
): TypedChange | null {
  if (before === after) return null;
  // The usual case: the selection was replaced by what now lies before the caret.
  const end = after.length - (before.length - to);
  if (
    end >= from &&
    end === caret &&
    after.startsWith(before.slice(0, from)) &&
    after.endsWith(before.slice(to))
  ) {
    return { from, to, text: after.slice(from, end) };
  }
  const shorter = Math.min(before.length, after.length);
  // What follows the caret was not touched, as far as that goes.
  const mostAfter = Math.min(shorter, after.length - caret);
  let suffix = 0;
  while (suffix < mostAfter && before.at(-1 - suffix) === after.at(-1 - suffix)) suffix++;
  let prefix = 0;
  while (prefix < shorter - suffix && before[prefix] === after[prefix]) prefix++;
  while (suffix < shorter - prefix && before.at(-1 - suffix) === after.at(-1 - suffix)) suffix++;
  return {
    from: prefix,
    to: before.length - suffix,
    text: after.slice(prefix, after.length - suffix),
  };
}
