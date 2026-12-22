import { describe, expect, it } from 'vitest';
import { typedChange } from '../src/text/typedChange.ts';

/** `|` marks the selection before and the caret after. */
function change(before: string, after: string) {
  const from = before.indexOf('|');
  const to = Math.max(from, before.lastIndexOf('|') - 1);
  const plain = after.replace('|', '');
  const old = before.replaceAll('|', '');
  const found = typedChange(old, { from, to }, plain, after.indexOf('|'));
  if (found) expect(old.slice(0, found.from) + found.text + old.slice(found.to)).toBe(plain);
  return found;
}

describe('What was typed', () => {
  it.each([
    ['a letter at the caret', 'ab|cd', 'abX|cd', 2, 2, 'X'],
    ['the same letter as the one before it', 'aa|a', 'aaa|a', 2, 2, 'a'],
    ['a letter over a selection', 'a|bc|d', 'aX|d', 1, 3, 'X'],
    ['the first letter of the selection over it', 'a|bcd|e', 'ab|e', 1, 4, 'b'],
    ['a selection deleted', 'a|bc|d', 'a|d', 1, 3, ''],
    ['Backspace in a run of equal letters', 'aaaa|b', 'aaa|b', 3, 4, ''],
    ['Delete in a run of equal letters', 'b|aaaa', 'b|aaa', 1, 2, ''],
    ['a word deleted backwards', 'one two|', 'one |', 4, 7, ''],
    ['a word corrected behind the caret', 'teh end|', 'the end|', 1, 3, 'he'],
    ['a line break', 'ab|', 'ab\n|', 2, 2, '\n'],
  ])('%s', (_, before, after, from, to, text) => {
    expect(change(before, after)).toEqual({ from, to, text });
  });

  it('Nothing, when the texts are the same', () => {
    expect(change('a|b', 'a|b')).toBeNull();
  });
});
