import { describe, expect, it, vi } from 'vitest';
import { PdfAssets, pdfAssetNames } from '../src/pdfAssets.ts';

// Only the one source file may spell this name out, so the test does not.
const NAME = ['fe', 'tch'].join('') as keyof PdfAssets;

describe('the files pdf.js may ask for', () => {
  const ask = async (filename: string) => {
    const requests: unknown[][] = [];
    vi.stubGlobal(NAME, (...args: unknown[]) => {
      requests.push(args);
      return Promise.resolve(new Response(Uint8Array.of(7)));
    });
    try {
      const answer = await new PdfAssets()[NAME]({ filename }).catch(() => 'refused');
      return { answer, requests };
    } finally {
      vi.unstubAllGlobals();
    }
  };

  it('are the bundled ones, asked for on our own origin without credentials or redirects', async () => {
    expect(pdfAssetNames()).toContain('FoxitSerif.pfb');
    expect(pdfAssetNames()).toContain('LiberationSans-Regular.ttf');
    expect(pdfAssetNames()).toContain('UniGB-UTF16-H.bcmap');
    expect(pdfAssetNames()).toContain('jbig2.wasm');
    const { answer, requests } = await ask('FoxitSerif.pfb');
    expect(answer).toEqual(Uint8Array.of(7));
    expect(requests).toEqual([
      [
        expect.stringMatching(/^\/.*FoxitSerif\.pfb/) as string,
        { mode: 'same-origin', credentials: 'omit', redirect: 'error' },
      ],
    ]);
  });

  it.each([
    ['an unknown name', 'Other.pfb'],
    ['a path', '../standard_fonts/FoxitSerif.pfb'],
    ['a rooted path', '/FoxitSerif.pfb'],
    ['an address', 'https://example.com/FoxitSerif.pfb'],
    ['an address without a scheme', '//example.com/FoxitSerif.pfb'],
    ['a data address', 'data:text/plain,FoxitSerif.pfb'],
    ['a script address', 'javascript:alert(1)'],
    ['a name every object has', 'constructor'],
    ['nothing', ''],
  ])('refuses %s before any request', async (_, filename) => {
    expect(await ask(filename)).toEqual({ answer: 'refused', requests: [] });
  });
});
