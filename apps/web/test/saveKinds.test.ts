import { decodeImage, encodeImage } from '@app/codecs';
import { Bitmap, COLOUR_WHITE, premultiply, rgba8 } from '@app/engine';
import { describe, expect, it } from 'vitest';
import type { SaveKind } from '../src/io/saveKinds.ts';
import {
  KIND_INFO,
  MAIN_KINDS,
  MORE_KINDS,
  keepsEveryPixel,
  savedName,
  splitName,
} from '../src/io/saveKinds.ts';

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

it('What counts as keeping every pixel does, for every color and every opacity', async () => {
  /** Each opacity with each value, as the engine holds them. */
  const glass = new Bitmap(256, 256);
  const solid = new Bitmap(256, 256);
  for (let alpha = 0; alpha < 256; alpha += 1) {
    for (let value = 0; value < 256; value += 1) {
      glass.setPixel(value, alpha, premultiply(rgba8(value, 255 - value, alpha, alpha)));
      solid.setPixel(value, alpha, rgba8(value, 255 - value, alpha));
    }
  }
  const kept = { glass: [] as SaveKind[], solid: [] as SaveKind[] };
  for (const kind of [...MAIN_KINDS, ...MORE_KINDS]) {
    for (const [name, picture] of Object.entries({ glass, solid })) {
      if (!keepsEveryPixel(kind, name === 'solid')) continue;
      kept[name as keyof typeof kept].push(kind);
      const file = await encodeImage(picture, kind as 'png', { matte: COLOUR_WHITE });
      expect((await decodeImage(file)).equals(picture), `${kind}, ${name}`).toBe(true);
    }
  }
  expect(kept).toEqual({ glass: ['png', 'tiff'], solid: ['png', 'tiff', 'bmp'] });
});

it('Every kind is on offer once', () => {
  expect([...MAIN_KINDS, ...MORE_KINDS].sort()).toEqual(Object.keys(KIND_INFO).sort());
});
