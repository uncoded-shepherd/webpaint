import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { HEIGHT, WIDTH, fixture } from './patterns.ts';

// Everyday PDFs of the kinds the safety checks look hardest at. They have to keep opening.

/** The packed rows of the one strip in a fax TIFF. */
function faxRows(): Uint8Array {
  const file = fixture('fax-group4.tiff');
  const view = new DataView(file.buffer);
  const little = file[0] === 0x49;
  const directory = view.getUint32(4, little);
  const entry = (tag: number): number => {
    for (let i = 0; i < view.getUint16(directory, little); i++) {
      const at = directory + 2 + i * 12;
      if (view.getUint16(at, little) !== tag) continue;
      return view.getUint16(at + 2, little) === 3
        ? view.getUint16(at + 8, little)
        : view.getUint32(at + 8, little);
    }
    throw new Error(`The fixture has no tag ${tag}.`);
  };
  return file.subarray(entry(273), entry(273) + entry(279));
}

const u32 = (...values: number[]): number[] =>
  values.flatMap((value) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]);

/** The fax rows again, wrapped as JBIG2 writes them inside a PDF: a page, then one region. */
function jbig2(): Uint8Array {
  const rows = faxRows();
  const page = [...u32(WIDTH, HEIGHT, 0, 0), 0, 0, 0];
  // Flags: fax coding. In JBIG2 a set bit is black, in a fax it is white.
  const region = [...u32(WIDTH, HEIGHT, 0, 0), 0, 1, ...rows];
  const segment = (number: number, type: number, data: number[]) => [
    ...u32(number),
    type,
    0,
    1,
    ...u32(data.length),
    ...data,
  ];
  return Uint8Array.from([...segment(0, 48, page), ...segment(1, 38, region)]);
}

async function page(change: (document: PDFDocument) => void, objectStreams = false) {
  const document = await PDFDocument.create({ updateMetadata: false });
  const font = await document.embedFont(StandardFonts.Helvetica);
  document.addPage([612, 792]).drawText('Ordinary', { x: 72, y: 700, size: 36, font });
  change(document);
  return document.save({ useObjectStreams: objectStreams });
}

/** A picture drawn 370 x 230 points large, its corner at 100, 300. */
const withPicture = (data: Uint8Array, dictionary: Record<string, unknown>) =>
  page((document) => {
    const { context } = document;
    const picture = context.stream(data, {
      Type: 'XObject',
      Subtype: 'Image',
      Width: WIDTH,
      Height: HEIGHT,
      ...dictionary,
    });
    const { node } = document.getPage(0);
    node.setXObject(PDFName.of('Im'), context.register(picture));
    node.addContentStream(context.register(context.stream('q 370 0 0 230 100 300 cm /Im Do Q')));
  });

const oneBit = { BitsPerComponent: 1, ColorSpace: 'DeviceGray' };

export const PICTURES = ['scan', 'jbig2', 'jpeg2000'] as const;

export async function ordinaryPdfs(): Promise<Record<string, Uint8Array>> {
  return {
    scan: await withPicture(faxRows(), {
      ...oneBit,
      Filter: 'CCITTFaxDecode',
      DecodeParms: { K: -1, Columns: WIDTH, Rows: HEIGHT },
    }),
    jbig2: await withPicture(jbig2(), { ...oneBit, Filter: 'JBIG2Decode' }),
    jpeg2000: await withPicture(fixture('photo.jp2'), { Filter: 'JPXDecode' }),
    form: await page((document) => {
      const field = document.getForm().createTextField('name');
      field.setText('Filled in');
      field.addToPage(document.getPage(0), { x: 72, y: 500, width: 300, height: 40 });
    }),
    tagged: await page(({ catalog, context }) => {
      catalog.set(PDFName.of('MarkInfo'), context.obj({ Marked: true }));
      catalog.set(
        PDFName.of('StructTreeRoot'),
        context.register(context.obj({ Type: 'StructTreeRoot', K: [] })),
      );
    }),
    objectStreams: await page(() => undefined, true),
  };
}
