import type { Bitmap } from '@app/engine';
import type { PDFObject } from 'pdf-lib';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFRef,
  PDFStream,
} from 'pdf-lib';
import { CodecError } from './errors.ts';
import type { PdfPaper } from './paper.ts';
import type { PdfCompression } from './pdfCompression.ts';
import type { PdfPlan } from './pdfPlanTypes.ts';
import { inherited, shrinkPictures } from './pdfShrink.ts';
import type { BuildOptions, Leaf, Made, PdfWritten } from './pdfWrite.ts';
import { dropFields, dropUnreachable, load, onPaper, pageLeaves, picturePage } from './pdfWrite.ts';

const name = (text: string): PDFName => PDFName.of(text);
/** What a page takes from the nodes above it, and has to take along when it moves. */
const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'] as const;

const mismatch = (): CodecError =>
  new CodecError(
    'encodeFailed',
    'The pages could not be put back into this PDF. Save it as a picture instead.',
  );

/**
 * Write a document of many pages. Pages copied from the first source keep their own
 * objects, and the file keeps its outline, form and names; a page that is gone is
 * taken out of all of them, so nothing of it is left in the file.
 */
export async function buildPlannedPdf(
  bitmap: Bitmap,
  plan: PdfPlan,
  paper: PdfPaper | undefined,
  compression: PdfCompression | undefined,
  { report, wantsPreview = false }: BuildOptions,
): Promise<PdfWritten> {
  if (plan.pages.length === 0) throw mismatch();
  const [base, ...others] = plan.sources;
  const document = base
    ? await load(base.data)
    : await PDFDocument.create({ updateMetadata: false });
  const { context, catalog } = document;
  const leaves = base ? pageLeaves(context, catalog.get(name('Pages'))) : [];
  // The two libraries could read a damaged file differently, and the wrong page would go.
  if (base && leaves.length !== base.pageCount) throw mismatch();

  // Pages lent by the other files, each copied in once, with what it inherits.
  const lent = new Map<number, Map<number, PDFRef>>();
  for (const [offset, other] of others.entries()) {
    const source = offset + 1;
    const indices = [
      ...new Set(
        plan.pages.flatMap((page) =>
          page.kind === 'copy' && page.source === source ? [page.index] : [],
        ),
      ),
    ];
    if (indices.length === 0) continue;
    const lender = await load(other.data);
    if (lender.getPageCount() !== other.pageCount) throw mismatch();
    const copied = await document.copyPages(lender, indices);
    lent.set(source, new Map(indices.map((index, i) => [index, copied[i]!.ref])));
  }

  const copiedFromBase = new Set(
    plan.pages.flatMap((page) => (page.kind === 'copy' && page.source === 0 ? [page.index] : [])),
  );
  /** Leaves of the first source that keep their object number. */
  const kept = new Set<number>();
  const refCount = new Map<PDFRef, number>();
  for (const { ref } of leaves) if (ref) refCount.set(ref, (refCount.get(ref) ?? 0) + 1);
  const ownsRef = (leaf: Leaf): leaf is Leaf & { ref: PDFRef } =>
    leaf.ref !== null && refCount.get(leaf.ref) === 1;

  const out: PDFRef[] = [];
  const copies: PDFDict[] = [];
  const made: Made[] = [];
  const replaced: Leaf[] = [];
  const total = plan.pages.length;
  for (const page of plan.pages) {
    if (page.kind === 'copy') {
      let dict: PDFDict;
      let ref: PDFRef;
      if (page.source === 0) {
        const leaf = leaves[page.index];
        if (!leaf) throw mismatch();
        pushDown(context, leaf.dict);
        if (ownsRef(leaf) && !kept.has(page.index)) {
          kept.add(page.index);
          [dict, ref] = [leaf.dict, leaf.ref];
        } else {
          dict = shallowCopy(leaf.dict);
          ref = context.register(dict);
        }
      } else {
        const lentRef = lent.get(page.source)?.get(page.index);
        const lentDict = context.lookup(lentRef);
        if (!lentRef || !(lentDict instanceof PDFDict)) throw mismatch();
        const isFirst = !copies.includes(lentDict);
        dict = isFirst ? lentDict : shallowCopy(lentDict);
        ref = isFirst ? lentRef : context.register(dict);
      }
      turn(context, dict, page.quarterTurns);
      out.push(ref);
      copies.push(dict);
      continue;
    }
    const picture = page.bitmap ?? bitmap;
    const one: Made = { dpi: 0 };
    made.push(one);
    const sheet = paper ? onPaper(picture, paper) : { bitmap: picture, size: page.size };
    const dict = await picturePage(context, sheet, undefined, {
      compression,
      // The preview is of the page that is shown.
      wantsPreview: wantsPreview && page.bitmap === undefined,
      made: one,
    });
    const { replaces } = page;
    const leaf = replaces?.source === 0 ? leaves[replaces.index] : undefined;
    // An outline or a link that pointed at the old page points at its picture now.
    if (
      leaf &&
      ownsRef(leaf) &&
      !copiedFromBase.has(replaces!.index) &&
      !kept.has(replaces!.index)
    ) {
      kept.add(replaces!.index);
      replaced.push(leaf);
      context.assign(leaf.ref, dict);
      out.push(leaf.ref);
    } else {
      out.push(context.register(dict));
    }
    report?.(made.length, total);
  }

  // Pages of the first source that are not in the new file at all.
  const gone = leaves.filter((_, index) => !kept.has(index));
  for (const leaf of [...gone, ...replaced]) dropFields(context, catalog, leaf.ref, leaf.dict);
  const goneRefs = new Set<PDFObject>(
    gone.flatMap(({ ref }) => (ref && !out.includes(ref) ? [ref] : [])),
  );
  if (goneRefs.size > 0) unpoint(context, goneRefs);

  // One flat tree, in the new order, at the old tree's object number.
  const rootEntry = catalog.get(name('Pages'));
  const rootRef = rootEntry instanceof PDFRef ? rootEntry : context.register(context.obj({}));
  for (const ref of out) (context.lookup(ref) as PDFDict).set(name('Parent'), rootRef);
  context.assign(
    rootRef,
    context.obj({ Type: 'Pages', Kids: out, Count: PDFNumber.of(out.length) }),
  );
  catalog.set(name('Pages'), rootRef);

  const isSame =
    base !== undefined &&
    plan.pages.length === leaves.length &&
    plan.pages.every(
      (page, i) =>
        page.kind === 'copy' &&
        page.source === 0 &&
        page.index === i &&
        page.quarterTurns % 4 === 0,
    );
  if (!isSame) {
    // A signature or a usage lock on the old file does not hold for this one.
    catalog.delete(name('Perms'));
  }
  if (gone.length > 0 || replaced.length > 0 || made.length > 0) {
    // What is left in here can still spell out the words of pages that are gone or covered.
    catalog.delete(name('StructTreeRoot'));
    catalog.delete(name('MarkInfo'));
  }

  const skip = new Set<PDFObject>();
  for (const page of out) {
    const dict = context.lookup(page);
    if (dict instanceof PDFDict && !copies.includes(dict)) {
      const art = (dict.lookup(name('Resources')) as PDFDict | undefined)?.lookup(name('XObject'));
      if (art instanceof PDFDict) for (const value of art.values()) skip.add(value);
    }
  }
  const count = await shrinkPictures(context, copies, skip, compression, (done) =>
    report?.(made.length + done, total),
  );
  dropUnreachable(context);
  const bytes = await document.save({ addDefaultPage: false, updateFieldAppearances: false });
  const preview = made.find((one) => one.preview)?.preview;
  return {
    bytes,
    highestDpi: Math.max(count.highestDpi, ...made.map(({ dpi }) => dpi)),
    recoded: count.recoded,
    leftAsIs: count.leftAsIs,
    ...(preview ? { preview } : {}),
  };
}

/** A page that leaves its node takes what it inherited from it. */
function pushDown(context: PDFDocument['context'], dict: PDFDict): void {
  for (const key of INHERITED) {
    if (dict.has(name(key))) continue;
    const value = inherited(context, dict, key);
    if (value !== undefined) dict.set(name(key), value);
  }
}

/**
 * The same page once more. It shares the drawing and the resources, but not the links
 * and fields: those belong to the first, and a field on two pages is one field.
 */
function shallowCopy(dict: PDFDict): PDFDict {
  const copy = dict.clone();
  for (const key of ['Annots', 'StructParents', 'B', 'Parent']) copy.delete(name(key));
  return copy;
}

function turn(context: PDFDocument['context'], dict: PDFDict, quarterTurns: number): void {
  const turns = ((Math.trunc(quarterTurns) % 4) + 4) % 4;
  if (turns === 0) return;
  const now = context.lookup(dict.get(name('Rotate')));
  const degrees = now instanceof PDFNumber ? now.asNumber() : 0;
  // A file may say any multiple of 90, or nonsense; readers take it modulo 360.
  const rounded = Number.isFinite(degrees) ? Math.round(degrees / 90) * 90 : 0;
  dict.set(name('Rotate'), PDFNumber.of((((rounded + 90 * turns) % 360) + 360) % 360));
}

/**
 * Point nothing at the pages that are gone: an outline entry, a link, a named place or
 * the page the file opens at would keep the whole page, and all it shows, in the file.
 */
function unpoint(context: PDFDocument['context'], gone: ReadonlySet<PDFObject>): void {
  const visit = (object: PDFObject | undefined, depth: number): void => {
    if (depth > 64) return;
    if (object instanceof PDFDict) {
      for (const [key, value] of object.entries()) {
        if (gone.has(value)) object.set(key, PDFNull);
        else if (!(value instanceof PDFRef)) visit(value, depth + 1);
      }
    } else if (object instanceof PDFArray) {
      for (let i = 0; i < object.size(); i++) {
        const value = object.get(i);
        if (gone.has(value)) object.set(i, PDFNull);
        else if (!(value instanceof PDFRef)) visit(value, depth + 1);
      }
    } else if (object instanceof PDFStream) {
      visit(object.dict, depth + 1);
    }
  };
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (!gone.has(ref)) visit(object, 0);
  }
}
