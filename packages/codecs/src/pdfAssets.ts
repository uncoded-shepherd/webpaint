import type { Bytes } from './bytes.ts';

// What pdf.js needs while it draws: the shapes of the 14 fonts a PDF may use
// without carrying them, the tables for Chinese, Japanese and Korean text, and the
// decoders for two scanner formats. All of it ships with the app and loads one file
// at a time, only for a page that needs it.
//
// This is the one file in the packages where the lint allows the name "fetch",
// because pdf.js calls a method of that name. It must stay unable to reach
// anything but the files listed here: the names pdf.js asks for can come straight
// out of a stranger's PDF.

const files = {
  ...import.meta.glob('../node_modules/pdfjs-dist/standard_fonts/*.pfb', {
    query: '?url',
    import: 'default',
    eager: true,
  }),
  // The package carries an older release of these four under the GPL. Ours is the
  // later one, under the Open Font License, with the same shapes and widths.
  ...import.meta.glob('../fonts/*.ttf', {
    query: '?url',
    import: 'default',
    eager: true,
  }),
  ...import.meta.glob('../node_modules/pdfjs-dist/cmaps/*.bcmap', {
    query: '?url',
    import: 'default',
    eager: true,
  }),
  ...import.meta.glob('../node_modules/pdfjs-dist/wasm/{jbig2,openjpeg}.wasm', {
    query: '?url',
    import: 'default',
    eager: true,
  }),
};

const urls: ReadonlyMap<string, string> = new Map(
  Object.entries(files).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1), url]),
);

export const pdfAssetNames = (): readonly string[] => [...urls.keys()];

/** Handed to pdf.js, which makes one and asks it for files by name. */
export class PdfAssets {
  async fetch({ filename }: { filename: string }): Promise<Bytes> {
    // A plain lookup in a closed list, so a path, an address or an unknown name
    // ends here, before any request.
    const url = urls.get(filename);
    if (url === undefined) throw new Error('That file is not part of the app.');
    const response = await fetch(url, {
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`${filename} could not be loaded.`);
    return new Uint8Array(await response.arrayBuffer());
  }
}
