import { describe, expect, it } from 'vitest';
import type { SaveKind } from '../src/io/saveKinds.ts';
import { KIND_INFO, MAIN_KINDS, MORE_KINDS, savedName, splitName } from '../src/io/saveKinds.ts';

describe('The name of a saved file', () => {
  it('Always ends as its kind does, and never twice', () => {
    for (const kind of Object.keys(KIND_INFO) as SaveKind[]) {
      const { ending } = KIND_INFO[kind];
      expect(savedName('house', kind), kind).toBe(`house${ending}`);
      expect(savedName(`house${ending}`, kind), kind).toBe(`house${ending}`);
      expect(savedName('', kind), kind).toBe(`Untitled${ending}`);
      expect(savedName('a/b', kind), kind).toBe(`a b${ending}`);
      expect(savedName('x'.repeat(300), kind).endsWith(`x${ending}`), kind).toBe(true);
    }
  });
  it('Keeps another spelling of the right ending, and corrects a wrong one', () => {
    expect(savedName('house.JPEG', 'jpeg')).toBe('house.JPEG');
    expect(savedName('house.tif', 'tiff')).toBe('house.tif');
    expect(savedName('house.png', 'jpeg')).toBe('house.png.jpg');
  });
  it('Is split only where the ending is one of ours', () => {
    expect(splitName('house.webpaint')).toEqual({
      stem: 'house',
      ending: '.webpaint',
      kind: 'project',
    });
    expect(splitName('plan.v2')).toEqual({ stem: 'plan.v2', ending: '', kind: null });
    expect(splitName('.png').kind, 'a dot in front starts a name').toBeNull();
  });
});

it('Every kind is on offer once', () => {
  expect([...MAIN_KINDS, ...MORE_KINDS].sort()).toEqual(Object.keys(KIND_INFO).sort());
});
