# What a PDF decides in pdf.js, and what limits it

A PDF may say that a list has a billion entries, or name one object three million times.
pdf.js follows, and the tab runs out of memory. This page lists every loop of pdf.js
6.5.438 that runs as often as the file says, in the parts the app uses, with its bound.
**Read it again when pdf.js is updated**: `scripts/pdf-limits.test.ts` fails until the
version and the line numbers here are those of the installed copy.

The bounds are shared. A new loop in pdf.js is most likely bound already, because what it
fills is counted where it is made, not where it loops. What needs a look is a loop that
makes something large out of a small entry: that needs a charge of its own.

## The bounds

In the worker half (`packages/codecs/src/pdfBudget.ts`), for one opened page:

- **Kept**: every entry put into a list, `Map` or `Set`, and every list made at a length,
  adds to one sum that never goes down. The end is at 768 MB.
- **Live**: every typed array, and every list copy of 1 KB or more, for as long as it is
  held. 512 MB for one, 1536 MB together. Browsers tell that one is gone only when the
  page is done, so what is known to be let go is taken off where that happens: pieces that
  were joined, a buffer that was outgrown, the steps a picture was read in, and what was
  handed to the other half.
- **Made**: every typed array, let go or not. 4 GB.
- **Charged**: lines added to pdf.js by `patches/` add to the same sum as "kept", for what
  the two above cannot see. The number is about what one of them takes.
- **Steps**: 1,000,000 drawing commands.

Safari takes two to three times the memory for the same things, and a phone has less of
it. There, and in every browser of an iPhone or iPad, kept is 192 MB, live is 256 MB for
one, 448 MB together and 3 GB ever made. A single picture has the same limit in pixels
everywhere, 67 million: what counts is what it takes once it is unpacked, and a page
scanned at 600 dots an inch takes little.

- **Large pictures** are read smaller: one with more than four times the points of the
  page comes out at a half, a quarter or less of its width and height (`pdfPictureArea`
  in `pdf.ts`, `pictureArea` in `pdfBudget.ts`). It is drawn smaller than that anyway, so
  nothing changes on the page; a picture drawn larger than the page, of which only a part
  shows, has less detail there. In Safari the most is 16 megapixels, the largest canvas it
  makes. pdf.js has a way of its own to read a picture smaller, a few rows at a time. Our
  patch sends every large picture that way, also those it would read whole and make
  smaller after, and the rows of one stored as differences between rows, as PNG does it,
  are read as they are needed instead of all at once (`rowsOf`, `readOnce`).

In the drawing half (`packages/codecs/src/pdfSteps.ts` and `pdf.ts`):

- **Steps**: 5 million, counted before a command list is drawn, with what it draws inside.
- **List bytes**: 256 MB for the lists, paths and fonts of a page. Its pictures have
  320 MB of their own, and 288 MB in Safari.
- **Canvases**: four times the largest canvas for all helper canvases held at once.
- **Cost of one step** (`pdfDrawing.ts`): 5 s. A step that has begun cannot be stopped,
  and ending the worker in the middle of one can take the whole tab along in Safari. So
  the cost of a mesh, a fill, a clip or a line is worked out from its size before it is
  drawn. The numbers are those of bad drawings of each kind, measured in three
  browsers; the last column of the second table has them. They are an estimate: a step
  that is let through can still take up to the 45 s stop (see "Still open").

- **Closed shapes**: in Chromium, `closePath()` takes as long as the whole path it
  closes. A page of 50,000 small closed squares took 9 to 21 s there before anything was
  drawn, and Firefox and WebKit needed less than half a second. So the outlines of the
  worker go into pieces of 64 closed shapes (`pdfDrawing.ts`), joined before anything reads
  them, and the same page takes 0.2 to 0.4 s. What is drawn does not change.

In both halves:

- **Time**: 30 s, for whatever is only slow. The worker half is ended from
  outside. The drawing half stops between two commands, those inside a pattern or a
  letter too. Should that fail, the page ends its worker after 45 s.
- **The stack**: a file that nests too deep ends in an ordinary error.

## The worker half, `pdf.worker.mjs`

| Line | Where | What the file decides | Bound |
| --- | --- | --- | --- |
| | **Reading the file** | | |
| 10637 | `Lexer.getNumber` | length of a number, text or name | kept; the text in the making by the size of the file or stream |
| 10692 | `Lexer.getString` | the same | the same |
| 10794 | `Lexer.getName` | the same | the same |
| 10844 | `Lexer.getHexString` | the same | the same |
| 10879 | `Lexer.getObj` | length of one word | 4 MB **charged** per 64 K letters |
| 60002 | `PDFDocument.startXRef` | the same | the same |
| 58810 | `XRef.indexObjects` | the same | the same |
| 39088 | `XMLParserBase._parseContent` | the same | the same |
| 24399 | `Type1Parser.getToken` | the same | the same |
| 10078 | `Parser.getObj` | entries of a list or dictionary, and how deep they nest | kept; depth by the stack, which ends in an error |
| 10347 | `Parser.makeInlineImage` | the same | the same |
| 10516 | `Parser.filter` | filters of one stream | 512 **charged** each |
| 10142 | `Parser.findDefaultInlineStreamEnd` | bytes looked at for the end of a picture | time |
| 10233 | `Parser.findDCTDecodeInlineStreamEnd` | the same | the same |
| 10303 | `Parser.findASCII85DecodeInlineStreamEnd` | the same | the same |
| 10314 | `Parser.findASCIIHexDecodeInlineStreamEnd` | the same | the same |
| 1266 | `stringToPDFString` | length of a title, name or label, each time it is read | 2 per letter **charged** |
| 875 | `Dict.getArray` | entries copied from a list or dictionary | kept, and each copy of 1 KB or more as live memory |
| 949 | `Dict.merge` | the same | the same |
| 986 | `Dict.clone` | the same | the same |
| 58659 | `XRef.readXRefTable` | objects in the table | 64 **charged** each |
| 58741 | `XRef.readXRefStream` | the same | the same |
| 59045 | `XRef.readXRef` | tables, one naming the next | kept (a table is read once) |
| 59205 | `XRef.fetchCompressed` | objects in an object stream | kept; 32 MB for the stream (`pdfGuard.ts`) |
| 3802 | `DecodeStream.ensureBuffer` | bytes a stream unpacks to | live, and 512 MB in small pieces; before that 256 MB a stream, 1 GB a file (`pdfGuard.ts`) |
| 3856 | `DecodeStream.asyncGetBytesFromDecompressionStream` | the same | the same |
| 1032 | `RefSet.constructor` | objects remembered as seen | kept |
| 1086 | `RefMap.clear` | the same | the same |
| 42440 | `ObjectLoader.load` | objects loaded ahead for a page | kept |
| 42455 | `ObjectLoader.#walk` | the same | the same |
| | **The document** | | |
| 41627 | `Catalog.getPageDict` | pages, and how they nest | 10,000 pages (`pdfGuard.ts`); kept |
| 40999 | `Catalog.optionalContentConfig` | layers, even one layer named many times | 2 KB **charged** each |
| 41087 | `Catalog.#readOptionalContentConfig` | lists of layers that are on, off, locked or in order | kept; 10 levels |
| 60369 | `PDFDocument.documentInfo` | entries of the document information | kept |
| 39505 | `MetadataParser._parse` | parts of the description | kept; 64 **charged** an attribute, through its text |
| 39161 | `XMLParserBase.parseXml` | the same | the same |
| 60594 | `PDFDocument.#collectFieldObjects` | form fields | each field once (a `Set`), kept |
| 59451 | `Page.getContentStream` | pieces of the page's drawing commands | kept |
| 3932 | `StreamsSequenceStream.constructor` | the same | the same |
| | **Drawing commands** | | |
| 35330 | `PartialEvaluator.getOperatorList` | commands of a page, its forms, patterns, glyphs and annotations | 1,000,000 **steps** |
| 38304 | `EvaluatorPreprocessor.read` | the same | the same |
| 5910 | `OperatorList.addOp` | the lists made of them | steps; kept |
| 5945 | `OperatorList.addDependencies` | the same | the same |
| 5950 | `OperatorList.addOpList` | the same | the same |
| 34942 | `PartialEvaluator.setGState` | entries of a graphics state | kept |
| 34840 | `PartialEvaluator.handleTransferFunction` | the same | the same |
| 34366 | `PartialEvaluator.hasBlendModes` | forms and states looked through | each once (a `Set`), kept |
| 34920 | `PartialEvaluator.handleText` | letters of a text | kept |
| 4052 | `ColorSpaceUtils.#parse` | color spaces read, one naming the next | 512 **charged** each |
| 2134 | `ColorSpace.getColorMap` | colors of a palette | live; 256 used |
| 2281 | `IndexedCS.constructor` | the same | the same |
| 33200 | `PDFImage.constructor` | picture size and components | 67 million pixels (`maxImageSize`; pdf.js would leave a larger one out, and our patch has it refuse the page), 320 MB a page (`pdf.ts`); live |
| 33529 | `PDFImage.decodeBuffer` | the same | the same |
| 33550 | `PDFImage.getComponents` | the same | the same |
| 33880 | `PDFImage.fillGrayBuffer` | the same | the same |
| 33439 | `PDFImage.createMask` | the same | the same |
| 31883 | `GlobalImageCache.#byteSize` | pictures kept between pages | its own 50 MB; live |
| | **Functions and shadings** | | |
| 32123 | `PDFFunction.parse` | functions read | 1 KB **charged** each |
| 32100 | `PDFFunction.getSampleArray` | samples, inputs, outputs, parts | kept |
| 32160 | `PDFFunction.constructSampled` | the same | the same |
| 32273 | `PDFFunction.constructStitched` | the same | the same |
| 29217 | `lexer_Lexer.next` | words of a small program | kept |
| 29395 | `ast_Parser._parseBlock` | the same | the same |
| 31577 | `PsWasmCompiler.compile` | the same | the same |
| 30915 | `PSStackBasedInterpreter.build` | the same | the same |
| 27880 | `Pattern.parseShading` | shadings read | 1 KB **charged** each |
| 27915 | `RadialAxialShading.constructor` | samples | fixed by pdf.js |
| 28127 | `FunctionBasedShading.constructor` | the same | the same |
| 28386 | `MeshShading._decodeType4Shading` | corners and patches of a mesh | kept; live |
| 28427 | `MeshShading._decodeType5Shading` | the same | the same |
| 28445 | `MeshShading._decodeType6Shading` | the same | the same |
| 28562 | `MeshShading._decodeType7Shading` | the same | the same |
| 28687 | `MeshShading._buildFigureFromPatch` | the same | the same |
| | **Fonts** | | |
| 37221 | `PartialEvaluator.preEvaluateFont` | fonts read | 16 KB **charged** each |
| 37658 | `TranslatedFont.loadType3Data` | glyphs that are drawings | steps, for each glyph |
| 11082 | `CMap.mapCidRange` | characters in a range | kept; the text of each **charged** |
| 11088 | `CMap.mapBfRange` | the same | the same |
| 11102 | `CMap.mapBfRangeToArray` | the same | the same |
| 11324 | `parseCodespaceRange` | the same | the same |
| 6329 | `CharCodeMap.forEach` | characters of a map | no more than were kept |
| 6338 | `CharCodeMap.charCodeOf` | the same | the same |
| 11411 | `extendCMap` | the same | the same |
| 6158 | `BinaryCMapReader.process` | characters of a map from our own files | ours, not the file's |
| 36989 | `PartialEvaluator.readToUnicode` | characters, and names of characters | kept |
| 36948 | `PartialEvaluator.buildToUnicode` | characters of a composite font: two maps from our own files are read again for each such font, up to 30,000 characters | kept, what the reading makes included |
| 37047 | `PartialEvaluator.readCidToGidMap` | the same | the same |
| 36745 | `PartialEvaluator.extractDataStructures` | the same | the same |
| 37059 | `PartialEvaluator.extractWidths` | widths, which may be ranges of any size | 24 **charged** each, 96 for a vertical one |
| 37209 | `PartialEvaluator.buildCharCodeToWidth` | the same | the same |
| 26107 | `Font.checkAndRepair` | glyphs, tables, characters and instructions of a TrueType font | 65,535 glyphs and 65,535 tables by the format; characters and instructions kept |
| 25409 | `adjustMapping` | the same in the font written for the browser | no more than were read |
| 25465 | `getRanges` | the same | the same |
| 25513 | `createCmapTable` | the same | the same |
| 25796 | `createNameTable` | the same | the same |
| 16904 | `CFFParser.parseIndex` | entries of a CFF font | 65,535 by the format; kept |
| 16840 | `CFFParser.parseDict` | the same | the same |
| 17124 | `CFFParser.parseCharStrings` | the same | the same |
| 17287 | `CFFParser.parseCharsets` | the same | the same |
| 17336 | `CFFParser.parseEncoding` | the same | the same |
| 17394 | `CFFParser.parseFDSelect` | the same | the same |
| 18027 | `CFFCompiler.compileIndex` | the same in the font written for the browser | no more than were read; kept |
| 17964 | `CFFCompiler.compileCharset` | the same | the same |
| 24368 | `Type1Parser.readNumberArray` | entries of a Type 1 font | kept |
| 24435 | `Type1Parser.extractFontProgram` | the same | the same |
| 24571 | `Type1Parser.extractCidKeyedFontProgram` | the same | the same |
| 24779 | `Type1Parser.extractFontHeader` | the same | the same |
| 24079 | `Type1CharString.convert` | the same | the same |
| 19114 | `GlyfTable.constructor` | glyphs, outlines and points | 65,535 by the format; kept |
| 19305 | `SimpleGlyph.parse` | the same | the same |
| 19625 | `pruneCompositeGlyphCycles` | the same | the same |
| 20156 | `parseCmap` | outlines asked for as paths | kept; depth by the stack |
| 20259 | `compileGlyf` | the same | the same |
| 20431 | `compileCharString` | the same | the same |
| 20789 | `Commands.add` | the same | the same |
| | **Annotations** | | |
| 59810 | `Page._parsedAnnotations` | annotations of a page, even one annotation named many times | 4 KB **charged** each |
| 59593 | `Page.getOperatorList` | their drawings | steps |
| 59764 | `Page.getAnnotationsData` | the same | the same |
| 53400 | `getQuadPoints` | points | kept |
| 56146 | `PolylineAnnotation.constructor` | the same | the same |
| 56209 | `InkAnnotation.constructor` | the same | the same |
| 54001 | `AnnotationBorderStyle.setDashArray` | parts of a dash | no more than were read |
| 53447 | `Annotation.constructor` | parts of a name, one field naming the next | kept |
| 53898 | `Annotation._constructFieldName` | the same | the same |
| 55498 | `ChoiceWidgetAnnotation.constructor` | choices and lines | kept; the text **charged** |
| 54918 | `TextWidgetAnnotation._getMultilineAppearance` | the same | the same |
| 54509 | `WidgetAnnotation._getAppearance` | the same | the same |
| | **Pictures pdf.js unpacks itself** | | |
| 4901 | `JpegImage.parse` | size, components, blocks | refused over 64 million pixels before (`pdfGuard.ts`); live |
| 4290 | `decodeScan` | the same | the same |
| 5265 | `JpegImage.getData` | the same | the same |
| 9085 | `FlateStream.#readBlock` | bytes | live, as for any stream |
| 9714 | `LZWStream.readBlock` | the same | the same |
| 9887 | `PredictorStream.readBlockPng` | the same | the same |
| 9815 | `PredictorStream.readBlockTiff` | the same | the same |
| 6382 | `Ascii85Stream.readBlock` | the same | the same |
| 6444 | `AsciiHexStream.readBlock` | the same | the same |
| 9983 | `RunLengthStream.readBlock` | the same | the same |
| 8424 | `BrotliStream.readBlock` | bytes, all at once | refused before (`pdfGuard.ts`), whatever it says |
| 8917 | `CCITTFaxStream.decodeImage` | size of a fax picture; the module has its own memory | refused by size before (`pdfGuard.ts`); live, once copied out |
| 9255 | `Jbig2Stream.decodeImage` | size of a JBIG2 picture. The module makes a page of the size the PDF says; another size inside the data changes nothing | the same |
| 9612 | `JpxImage.parseImageProperties` | size of a JPEG 2000 picture; the module has its own memory | refused by size before (`pdfGuard.ts`); live, once copied out |

JPEG 2000 and JBIG2 pictures, which many scanners write, are unpacked by two modules of
pdf.js that need a browser with WebAssembly SIMD: Chrome 91, Firefox 89 and Safari 16.4 or
later. Where it is missing or turned off (the Lockdown Mode of Safari, and the WebKit that
our tests run in) such a picture stays out, and the app tells the user that a picture could
not be drawn. pdf.js has slower copies of the two in plain JavaScript, 470 KB, that we do
not ship.

Not in the table, because the app never asks for it: saving and editing (`PDFEditor`,
`writeChanges`, `StructTreeRoot`), XFA forms, signatures, text for searching
(`getTextContent`), outlines, destinations, attachments, page labels and scripts. If the
app starts to use one of them, its loops belong in the table first.

Fixed-size work (cipher rounds, Huffman tables, the 256 codes of a simple font) is not
listed either.

## The drawing half, `pdf.mjs`

| Line | Where | What the file decides | Bound | Cost of one step |
| --- | --- | --- | --- | --- |
| 16914 | `PDFPageProxy._renderPageChunk` | commands sent by the worker half | no more than its steps | nothing is drawn |
| 16928 | `PDFPageProxy._pumpOperatorList` | the same | the same | nothing is drawn |
| 9983 | `CanvasGraphics.executeOperatorList` | commands drawn, those of a pattern or a glyph each time | 5 million **steps** (`DrawnSteps`) | that of the rows below; the clock is read between two steps |
| 10933 | `CanvasGraphics.fill` | pieces of an outline, and how far they reach | list bytes | 0.7 µs a piece, and for each row an edge crosses 0.06 µs, or 0.8 µs with the even-odd rule; 7 ns for every two pieces that begin in one row; **5 s** at the most |
| 12226 | `CanvasGraphics.consumePath` | the same as a clip | the same | the same |
| 10902 | `CanvasGraphics.stroke` | the same as a line, and its dashes | the same | 4 µs a piece (0.15 µs for a hairline), 1 µs a dash, 5 µs a dash on a curve; for each row a piece or dash fills, as high as the line is wide, 0.04 to 1.6 µs by how many are in it; up to 7 ns, by how sharp the corners are, for every two that begin in one row; the rows a sharp corner's spike reaches, on the side it points to; **5 s** at the most |
| 11553 | `CanvasGraphics.shadingFill` | a shading over the whole clip | steps | that of the mesh, or one canvas |
| 11251 | `CanvasGraphics.showText` | letters | 1 step each, 50 when their outlines are kept as a clip | 1 µs a letter; the clock is read at each one |
| 11034 | `CanvasGraphics.endText` | outlines joined into one clip | through the letters, 100,000 | 0.7 µs a piece of an outline and 0.06 µs a row it crosses, **5 s** at the most |
| 11426 | `CanvasGraphics.showType3Text` | glyphs that are drawings | the steps of the glyph for each letter | that of each step of the glyph |
| 10296 | `CanvasGraphics.setGState` | entries of a graphics state | steps; long dashes count for each part, each time | small; a dash costs where a line is drawn with it |
| 10811 | `CanvasGraphics.save` | levels open at once | steps, at most one a command | small |
| 11613 | `CanvasGraphics.beginGroup` | the same | the same | one canvas |
| 12206 | `CanvasGraphics.beginMarkedContentProps` | the same | the same | small |
| 12343 | `CanvasGraphics.isContentVisible` | the same | the same | small |
| 11970 | `CanvasGraphics.paintImageMaskXObjectRepeat` | places of one picture | list bytes | one picture for each place, the clock is read at each |
| 11996 | `CanvasGraphics.paintImageMaskXObjectGroup` | the same | the same | the same |
| 12044 | `CanvasGraphics.paintImageXObjectRepeat` | the same | the same | the same |
| 12149 | `CanvasGraphics.paintInlineImageXObjectGroup` | the same | the same | the same |
| 10110 | `CanvasGraphics._scaleImage` | halvings of a picture | its size, so under 20; canvases | one picture |
| 10448 | `CanvasGraphics._bakeSMaskCanvas` | masks and groups | canvases | one canvas |
| 10525 | `CanvasGraphics.#createKnockoutMaskCanvas` | the same | the same | one canvas |
| 9436 | `TilingPattern.createPatternCanvas` | size of a pattern, triangles of a mesh | canvases; list bytes; time | that of each step of the pattern, the clock is read at each |
| 9229 | `MeshShadingPattern._createMeshCanvas` | the same | the same | 0.012 µs a point of each triangle, 0.1 µs a line of it, **5 s** at the most |
| 9116 | `drawTriangle` | the same | the same | the same |
| 9000 | `RadialAxialShadingPattern._createGradient` | color stops | fixed by the worker half | small |
| 9713 | `putBinaryImageData` | lines of a picture | its size | one picture |
| 9771 | `putBinaryImageMask` | the same | the same | one picture |
| 14606 | `PDFObjects.resolve` | fonts, pictures and paths sent by the worker half | list bytes, 2 KB at least for each | nothing is drawn |
| 14417 | `FontInfo.#readArray` | the same, unpacked | list bytes | nothing is drawn |
| 14507 | `PatternInfo.getIR` | the same | the same | nothing is drawn |
| 1050 | `makePathFromDrawOPS` | the same | the same | nothing is drawn |
| 14811 | `OptionalContentConfig.constructor` | layers | those the worker half let through; time | nothing is drawn |
| 14881 | `OptionalContentConfig.isVisible` | the same | the same | nothing is drawn |
| 14845 | `OptionalContentConfig.#evaluateVisibilityExpression` | the same | the same | nothing is drawn |
| 15065 | `PagesMapper.#ensureInit` | pages | 10,000 | nothing is drawn |

## Still open

None of these loses work: it is kept before a file is read. The times and sizes are from
the Linux builds of the three browsers that the tests use, not from Safari itself.

### Very large pictures on a phone

The worker half reads one picture after the other (`pictureTurn` in `pdfBudget.ts`, around
`PDFImage.buildImage` in our patch): pdf.js began the next before the last was done.
Two color pictures of 33 megapixels on a page, stored as PNG does it, then opened in
WebKit on Linux at 1.5 GB, but were refused on an iPhone. Safari there makes no canvas
over 16 megapixels, so pdf.js made the pictures smaller another way: read whole, then
written once more as a BMP file for the browser to shrink. That took the second picture
past the 448 MB of the worker half. Read at the size they are drawn at, the same page
opens in WebKit at 550 to 630 MB, with the iPhone's canvas limit imitated too, and in
Chromium and Firefox at 360 to 400 MB, from 0.9 to 1.0 GB.

A JPEG is still unpacked whole before it is made smaller, by pdf.js's own decoder. A
letter page scanned at 600 dots an inch takes 1.4 s of its 1.9 s for that in WebKit on
Linux, and about six times as long on a phone. The browser's own decoder would be faster,
but it is not the same in every browser. To do: both checked on a real iPhone.

### The cost of a step is an estimate

For the worst kind of line, 600 points wide with 10,000 short pieces in one place and
round corners, the estimate is 4.6 s. It took 4.1 to 4.4 s in Chromium, 4.2 to 4.3 s in
Firefox and 4.9 s in WebKit. An earlier check found 30 s and more in Firefox and WebKit,
on a computer that was busy with other work at the time: the estimate cannot know how
fast the computer is, and a slow phone takes longer. For most other kinds it is two to
ten times higher than the time taken. The same line with sharp corners is still
estimated four to five times too high, so 10,000 such pieces are refused although they
take less than 2 s. On Linux the three test browsers seem to draw lines with the same
library (Skia), as their times are almost the same, and Safari draws with another. Lower
numbers would need a measurement in Safari itself.
