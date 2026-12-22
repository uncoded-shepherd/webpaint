import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUNDLED_FONTS, FontLibrary, SYSTEM_FONTS, fontStack } from '../src/text/fonts.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFonts(load: () => Promise<void>) {
  const urls: string[] = [];
  const added: unknown[] = [];
  class FakeFace {
    constructor(_: string, url: string) {
      urls.push(url);
    }
    load(): Promise<this> {
      return load().then(() => this);
    }
  }
  vi.stubGlobal('FontFace', FakeFace);
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { add: (face: unknown) => added.push(face) },
  });
  return { urls, added };
}

describe('Font names', () => {
  it('Are quoted, whatever a document says', () => {
    expect(fontStack('Some Font')).toBe('"Some Font", system-ui, sans-serif');
    expect(fontStack('a", serif; b\\\n')).toBe('"a\\", serif; b\\\\ ", system-ui, sans-serif');
  });

  it('Of properties every object has are not taken for known fonts', () => {
    for (const name of ['constructor', '__proto__', 'toString']) {
      expect(fontStack(name)).toBe(`"${name}", system-ui, sans-serif`);
    }
  });

  it('Have something to fall back on', () => {
    for (const name of [...Object.keys(BUNDLED_FONTS), ...Object.keys(SYSTEM_FONTS)]) {
      expect(fontStack(name)).toMatch(/, (sans-serif|serif|monospace|cursive)$/);
    }
  });
});

describe('Loading a font', () => {
  it('Asks once, for files of the app itself', async () => {
    const { urls, added } = stubFonts(() => Promise.resolve());
    const library = new FontLibrary();
    const onLoad = vi.fn();
    library.onLoad(onLoad);
    await Promise.all([library.load('Inter'), library.load('Inter')]);
    await library.load('Inter');
    expect(added).toHaveLength(4);
    expect(onLoad).toHaveBeenCalledTimes(1);
    for (const url of urls) expect(url).toMatch(/^url\("(?!\w+:|\/\/)/);
  });

  it('Goes nowhere for a font the app does not have', async () => {
    const { urls } = stubFonts(() => Promise.resolve());
    await new FontLibrary().load('Helvetica');
    await new FontLibrary().load('constructor');
    expect(urls).toEqual([]);
  });

  it('That fails is not tried at every letter, and settles all the same', async () => {
    const { urls } = stubFonts(() => Promise.reject(new Error('gone')));
    const library = new FontLibrary();
    const onLoad = vi.fn();
    library.onLoad(onLoad);
    await library.load('Caveat');
    await library.load('Caveat');
    expect(urls).toHaveLength(4);
    expect(onLoad).not.toHaveBeenCalled();
  });
});
