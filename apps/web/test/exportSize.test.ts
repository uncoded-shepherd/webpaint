import { Bitmap } from '@app/engine';
import { describe, expect, it } from 'vitest';
import type { Measure } from '../src/io/exportSize.ts';
import { Sizer } from '../src/io/exportSize.ts';

/** A measure that waits until told, and remembers what it was asked. */
function controlled() {
  const asked: {
    choice: string;
    preview: boolean;
    signal: AbortSignal;
    finish(size: number): void;
  }[] = [];
  const measure: Measure<string> = (choice, wantsPreview, { signal }) =>
    new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')));
      asked.push({
        choice,
        preview: wantsPreview,
        signal,
        finish: (size) => resolve({ size, preview: wantsPreview ? new Bitmap(2, 2) : undefined }),
      });
    });
  return { asked, measure };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the sizes of the Save dialog', () => {
  it('writes one choice at a time, in order, and each only once', async () => {
    const { asked, measure } = controlled();
    const sizer = new Sizer(measure, (c: string) => c);
    sizer.want(['a', 'b']);
    expect(asked.map((a) => a.choice)).toEqual(['a']);
    expect(sizer.sizeOf('a')).toEqual({ state: 'working' });
    asked[0]!.finish(100);
    await settle();
    expect(asked.map((a) => a.choice)).toEqual(['a', 'b']);
    asked[1]!.finish(50);
    await settle();
    sizer.want(['a', 'b']);
    expect(asked).toHaveLength(2);
    expect(sizer.sizeOf('a')).toEqual({ state: 'done', size: 100 });
    expect(sizer.sizeOf('b')).toEqual({ state: 'done', size: 50 });
  });

  it('stops a choice that is no longer wanted, and does not keep it as known', async () => {
    const { asked, measure } = controlled();
    const sizer = new Sizer(measure, (c: string) => c);
    sizer.want(['slow']);
    sizer.want(['other']);
    expect(asked[0]!.signal.aborted).toBe(true);
    await settle();
    expect(sizer.sizeOf('slow')).toBeNull();
    expect(asked.map((a) => a.choice)).toEqual(['slow', 'other']);
  });

  it('keeps on with a choice that is still wanted', async () => {
    const { asked, measure } = controlled();
    const sizer = new Sizer(measure, (c: string) => c);
    sizer.want(['a', 'b']);
    sizer.want(['b', 'a']);
    expect(asked[0]!.signal.aborted).toBe(false);
  });

  it('"Fit under a size" goes first, and gets what is known at once', async () => {
    const { asked, measure } = controlled();
    const sizer = new Sizer(measure, (c: string) => c);
    sizer.want(['a', 'b', 'c']);
    const fit = sizer.sizeFor('c');
    asked[0]!.finish(10);
    await settle();
    expect(asked.map((a) => a.choice)).toEqual(['a', 'c']);
    asked[1]!.finish(30);
    expect(await fit).toBe(30);
    expect(await sizer.sizeFor('a')).toBe(10);
    // Wanting other choices meanwhile stops "b", not the one that is waited for.
    const waited = sizer.sizeFor('d');
    sizer.want(['e']);
    expect(asked[2]).toMatchObject({ choice: 'b' });
    expect(asked[2]!.signal.aborted).toBe(true);
    await settle();
    expect(asked.at(-1)!.choice).toBe('d');
    asked.at(-1)!.finish(4);
    expect(await waited).toBe(4);
    await settle();
    expect(asked.at(-1)!.choice).toBe('e');
  });

  it('keeps the picture of the shown choice only', async () => {
    const { asked, measure } = controlled();
    const sizer = new Sizer(measure, (c: string) => c);
    sizer.want(['a', 'b'], true);
    expect(asked[0]!.preview).toBe(true);
    asked[0]!.finish(1);
    await settle();
    expect(asked[1]!.preview).toBe(false);
    asked[1]!.finish(2);
    await settle();
    expect(sizer.previewOf('a')).not.toBeNull();
    expect(sizer.previewOf('b')).toBeNull();
    // Shown now, "b" is written again for its picture, and that of "a" is let go.
    sizer.want(['b'], true);
    expect(asked[2]).toMatchObject({ choice: 'b', preview: true });
    asked[2]!.finish(2);
    await settle();
    expect(sizer.previewOf('b')).not.toBeNull();
    expect(sizer.previewOf('a')).toBeNull();
  });

  it('a choice that cannot be written says why, and stopping ends the worker', async () => {
    let ended = 0;
    const sizer = new Sizer<string>(
      async (choice) => {
        if (choice === 'bad') throw new Error('Too large for this device.');
        return { size: 1 };
      },
      (c) => c,
      () => (ended += 1),
    );
    sizer.want(['bad']);
    await settle();
    expect(sizer.sizeOf('bad')).toEqual({ state: 'failed', message: 'Too large for this device.' });
    sizer.stop();
    expect(ended).toBe(1);
    sizer.want(['good']);
    await settle();
    expect(sizer.sizeOf('good')).toEqual({ state: 'done', size: 1 });
  });
});
