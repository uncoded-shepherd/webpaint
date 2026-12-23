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
  held. 512 MB for one, 1536 MB together.
- **Charged**: lines added to pdf.js by `patches/` add to the same sum as "kept", for what
  the two above cannot see. The number is about what one of them takes.
- **Steps**: 1,000,000 drawing commands.

Safari takes two to three times the memory for the same things, and a phone has less of
it. There, and in every browser of an iPhone or iPad, kept is 192 MB, live is 256 MB for
one and 448 MB together. A single picture has the same limit in pixels everywhere, 67
million: what counts is what it takes once it is unpacked, and a page scanned at 600 dots
an inch takes little.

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

In both halves:

- **Time**: 30 s, for whatever is only slow. The worker half is ended from
  outside. The drawing half stops between two commands, those inside a pattern or a
  letter too. Should that fail, the page ends its worker after 45 s.
- **The stack**: a file that nests too deep ends in an ordinary error.

## The worker half, `pdf.worker.mjs`

| Line | Where | What the file decides | Bound |
| --- | --- | --- | --- |
| | **Reading the file** | | |
| 10631 | `Lexer.getNumber` | length of a number, text or name | kept; the text in the making by the size of the file or stream |
| 10686 | `Lexer.getString` | the same | the same |
| 10788 | `Lexer.getName` | the same | the same |
| 10838 | `Lexer.getHexString` | the same | the same |
| 10873 | `Lexer.getObj` | length of one word | 4 MB **charged** per 64 K letters |
| 59992 | `PDFDocument.startXRef` | the same | the same |
| 58800 | `XRef.indexObjects` | the same | the same |
| 39078 | `XMLParserBase._parseContent` | the same | the same |
| 24393 | `Type1Parser.getToken` | the same | the same |
| 10072 | `Parser.getObj` | entries of a list or dictionary, and how deep they nest | kept; depth by the stack, which ends in an error |
| 10341 | `Parser.makeInlineImage` | the same | the same |
| 10510 | `Parser.filter` | filters of one stream | 512 **charged** each |
| 10136 | `Parser.findDefaultInlineStreamEnd` | bytes looked at for the end of a picture | time |
| 10227 | `Parser.findDCTDecodeInlineStreamEnd` | the same | the same |
| 10297 | `Parser.findASCII85DecodeInlineStreamEnd` | the same | the same |
| 10308 | `Parser.findASCIIHexDecodeInlineStreamEnd` | the same | the same |
| 1264 | `stringToPDFString` | length of a title, name or label, each time it is read | 2 per letter **charged** |
| 873 | `Dict.getArray` | entries copied from a list or dictionary | kept, and each copy of 1 KB or more as live memory |
| 947 | `Dict.merge` | the same | the same |
| 984 | `Dict.clone` | the same | the same |
| 58649 | `XRef.readXRefTable` | objects in the table | 64 **charged** each |
| 58731 | `XRef.readXRefStream` | the same | the same |
| 59035 | `XRef.readXRef` | tables, one naming the next | kept (a table is read once) |
| 59195 | `XRef.fetchCompressed` | objects in an object stream | kept; 32 MB for the stream (`pdfGuard.ts`) |
| 3800 | `DecodeStream.ensureBuffer` | bytes a stream unpacks to | live, and 512 MB in small pieces; before that 256 MB a stream, 1 GB a file (`pdfGuard.ts`) |
| 3852 | `DecodeStream.asyncGetBytesFromDecompressionStream` | the same | the same |
| 1030 | `RefSet.constructor` | objects remembered as seen | kept |
| 1084 | `RefMap.clear` | the same | the same |
| 42430 | `ObjectLoader.load` | objects loaded ahead for a page | kept |
| 42445 | `ObjectLoader.#walk` | the same | the same |
| | **The document** | | |
| 41617 | `Catalog.getPageDict` | pages, and how they nest | 10,000 pages (`pdfGuard.ts`); kept |
| 40989 | `Catalog.optionalContentConfig` | layers, even one layer named many times | 2 KB **charged** each |
| 41077 | `Catalog.#readOptionalContentConfig` | lists of layers that are on, off, locked or in order | kept; 10 levels |
| 60359 | `PDFDocument.documentInfo` | entries of the document information | kept |
| 39495 | `MetadataParser._parse` | parts of the description | kept; 64 **charged** an attribute, through its text |
| 39151 | `XMLParserBase.parseXml` | the same | the same |
| 60584 | `PDFDocument.#collectFieldObjects` | form fields | each field once (a `Set`), kept |
| 59441 | `Page.getContentStream` | pieces of the page's drawing commands | kept |
| 3927 | `StreamsSequenceStream.constructor` | the same | the same |
| | **Drawing commands** | | |
| 35320 | `PartialEvaluator.getOperatorList` | commands of a page, its forms, patterns, glyphs and annotations | 1,000,000 **steps** |
| 38294 | `EvaluatorPreprocessor.read` | the same | the same |
| 5905 | `OperatorList.addOp` | the lists made of them | steps; kept |
| 5940 | `OperatorList.addDependencies` | the same | the same |
| 5945 | `OperatorList.addOpList` | the same | the same |
| 34932 | `PartialEvaluator.setGState` | entries of a graphics state | kept |
| 34830 | `PartialEvaluator.handleTransferFunction` | the same | the same |
| 34360 | `PartialEvaluator.hasBlendModes` | forms and states looked through | each once (a `Set`), kept |
| 34910 | `PartialEvaluator.handleText` | letters of a text | kept |
| 4047 | `ColorSpaceUtils.#parse` | color spaces read, one naming the next | 512 **charged** each |
| 2132 | `ColorSpace.getColorMap` | colors of a palette | live; 256 used |
| 2279 | `IndexedCS.constructor` | the same | the same |
| 33194 | `PDFImage.constructor` | picture size and components | 67 million pixels (`maxImageSize`; pdf.js would leave a larger one out, and our patch has it refuse the page), 320 MB a page (`pdf.ts`); live |
| 33523 | `PDFImage.decodeBuffer` | the same | the same |
| 33544 | `PDFImage.getComponents` | the same | the same |
| 33874 | `PDFImage.fillGrayBuffer` | the same | the same |
| 33433 | `PDFImage.createMask` | the same | the same |
| 31877 | `GlobalImageCache.#byteSize` | pictures kept between pages | its own 50 MB; live |
| | **Functions and shadings** | | |
| 32117 | `PDFFunction.parse` | functions read | 1 KB **charged** each |
| 32094 | `PDFFunction.getSampleArray` | samples, inputs, outputs, parts | kept |
| 32154 | `PDFFunction.constructSampled` | the same | the same |
| 32267 | `PDFFunction.constructStitched` | the same | the same |
| 29211 | `lexer_Lexer.next` | words of a small program | kept |
| 29389 | `ast_Parser._parseBlock` | the same | the same |
| 31571 | `PsWasmCompiler.compile` | the same | the same |
| 30909 | `PSStackBasedInterpreter.build` | the same | the same |
| 27874 | `Pattern.parseShading` | shadings read | 1 KB **charged** each |
| 27909 | `RadialAxialShading.constructor` | samples | fixed by pdf.js |
| 28121 | `FunctionBasedShading.constructor` | the same | the same |
| 28380 | `MeshShading._decodeType4Shading` | corners and patches of a mesh | kept; live |
| 28421 | `MeshShading._decodeType5Shading` | the same | the same |
| 28439 | `MeshShading._decodeType6Shading` | the same | the same |
| 28556 | `MeshShading._decodeType7Shading` | the same | the same |
| 28681 | `MeshShading._buildFigureFromPatch` | the same | the same |
| | **Fonts** | | |
| 37211 | `PartialEvaluator.preEvaluateFont` | fonts read | 16 KB **charged** each |
| 37648 | `TranslatedFont.loadType3Data` | glyphs that are drawings | steps, for each glyph |
| 11076 | `CMap.mapCidRange` | characters in a range | kept; the text of each **charged** |
| 11082 | `CMap.mapBfRange` | the same | the same |
| 11096 | `CMap.mapBfRangeToArray` | the same | the same |
| 11318 | `parseCodespaceRange` | the same | the same |
| 6324 | `CharCodeMap.forEach` | characters of a map | no more than were kept |
| 6333 | `CharCodeMap.charCodeOf` | the same | the same |
| 11405 | `extendCMap` | the same | the same |
| 6153 | `BinaryCMapReader.process` | characters of a map from our own files | ours, not the file's |
| 36979 | `PartialEvaluator.readToUnicode` | characters, and names of characters | kept |
| 36938 | `PartialEvaluator.buildToUnicode` | characters of a composite font: two maps from our own files are read again for each such font, up to 30,000 characters | kept, what the reading makes included |
| 37037 | `PartialEvaluator.readCidToGidMap` | the same | the same |
| 36735 | `PartialEvaluator.extractDataStructures` | the same | the same |
| 37049 | `PartialEvaluator.extractWidths` | widths, which may be ranges of any size | 24 **charged** each, 96 for a vertical one |
| 37199 | `PartialEvaluator.buildCharCodeToWidth` | the same | the same |
| 26101 | `Font.checkAndRepair` | glyphs, tables, characters and instructions of a TrueType font | 65,535 glyphs and 65,535 tables by the format; characters and instructions kept |
| 25403 | `adjustMapping` | the same in the font written for the browser | no more than were read |
| 25459 | `getRanges` | the same | the same |
| 25507 | `createCmapTable` | the same | the same |
| 25790 | `createNameTable` | the same | the same |
| 16898 | `CFFParser.parseIndex` | entries of a CFF font | 65,535 by the format; kept |
| 16834 | `CFFParser.parseDict` | the same | the same |
| 17118 | `CFFParser.parseCharStrings` | the same | the same |
| 17281 | `CFFParser.parseCharsets` | the same | the same |
| 17330 | `CFFParser.parseEncoding` | the same | the same |
| 17388 | `CFFParser.parseFDSelect` | the same | the same |
| 18021 | `CFFCompiler.compileIndex` | the same in the font written for the browser | no more than were read; kept |
| 17958 | `CFFCompiler.compileCharset` | the same | the same |
| 24362 | `Type1Parser.readNumberArray` | entries of a Type 1 font | kept |
| 24429 | `Type1Parser.extractFontProgram` | the same | the same |
| 24565 | `Type1Parser.extractCidKeyedFontProgram` | the same | the same |
| 24773 | `Type1Parser.extractFontHeader` | the same | the same |
| 24073 | `Type1CharString.convert` | the same | the same |
| 19108 | `GlyfTable.constructor` | glyphs, outlines and points | 65,535 by the format; kept |
| 19299 | `SimpleGlyph.parse` | the same | the same |
| 19619 | `pruneCompositeGlyphCycles` | the same | the same |
| 20150 | `parseCmap` | outlines asked for as paths | kept; depth by the stack |
| 20253 | `compileGlyf` | the same | the same |
| 20425 | `compileCharString` | the same | the same |
| 20783 | `Commands.add` | the same | the same |
| | **Annotations** | | |
| 59800 | `Page._parsedAnnotations` | annotations of a page, even one annotation named many times | 4 KB **charged** each |
| 59583 | `Page.getOperatorList` | their drawings | steps |
| 59754 | `Page.getAnnotationsData` | the same | the same |
| 53390 | `getQuadPoints` | points | kept |
| 56136 | `PolylineAnnotation.constructor` | the same | the same |
| 56199 | `InkAnnotation.constructor` | the same | the same |
| 53991 | `AnnotationBorderStyle.setDashArray` | parts of a dash | no more than were read |
| 53437 | `Annotation.constructor` | parts of a name, one field naming the next | kept |
| 53888 | `Annotation._constructFieldName` | the same | the same |
| 55488 | `ChoiceWidgetAnnotation.constructor` | choices and lines | kept; the text **charged** |
| 54908 | `TextWidgetAnnotation._getMultilineAppearance` | the same | the same |
| 54499 | `WidgetAnnotation._getAppearance` | the same | the same |
| | **Pictures pdf.js unpacks itself** | | |
| 4896 | `JpegImage.parse` | size, components, blocks | refused over 64 million pixels before (`pdfGuard.ts`); live |
| 4285 | `decodeScan` | the same | the same |
| 5260 | `JpegImage.getData` | the same | the same |
| 9080 | `FlateStream.#readBlock` | bytes | live, as for any stream |
| 9709 | `LZWStream.readBlock` | the same | the same |
| 9881 | `PredictorStream.readBlockPng` | the same | the same |
| 9809 | `PredictorStream.readBlockTiff` | the same | the same |
| 6377 | `Ascii85Stream.readBlock` | the same | the same |
| 6439 | `AsciiHexStream.readBlock` | the same | the same |
| 9977 | `RunLengthStream.readBlock` | the same | the same |
| 8419 | `BrotliStream.readBlock` | bytes, all at once | refused before (`pdfGuard.ts`), whatever it says |
| 8912 | `CCITTFaxStream.decodeImage` | size of a fax picture; the module has its own memory | refused by size before (`pdfGuard.ts`); live, once copied out |
| 9250 | `Jbig2Stream.decodeImage` | size of a JBIG2 picture. The module makes a page of the size the PDF says; another size inside the data changes nothing | the same |
| 9607 | `JpxImage.parseImageProperties` | size of a JPEG 2000 picture; the module has its own memory | refused by size before (`pdfGuard.ts`); live, once copied out |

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
| 10902 | `CanvasGraphics.stroke` | the same as a line, and its dashes | the same | 4 µs a piece (0.15 µs for a hairline), 1 µs a dash, 5 µs a dash on a curve; for each row a piece or dash fills, as high as the line is wide, 0.04 to 1.6 µs by how many are in it; up to 7 ns, by how sharp the corners are, for every two that begin in one row; **5 s** at the most |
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

### Two very large pictures on one page take almost 2 GB in WebKit

Two color pictures of 33 megapixels each fit the sum for a page, and the largest process
gets to 1.7 to 1.9 GB. Six photos of 12 megapixels get to 1.6 GB, so a lower sum would
refuse ordinary pages first. Two changes would help, in trials best together:

- Decode one picture after the other. The worker half starts the next before the last is
  done: `PDFImage.buildImage` needs an `await` in our patch. Six photos then took 1.3 GB.
- Halve `canvasMaxAreaInBytes` in WebKit, so that pdf.js makes large pictures smaller in
  its worker. The two pictures were then refused at 0.6 GB, or at 1.1 to 1.3 GB with both
  changes, and single ones of 33 megapixels still opened.

To do first: compare how sharp large pages are with the smaller area.

### The cost of a step can be far too low

A line 600 points wide of 10,000 short pieces in one place is estimated at just under 5 s.
It took 4 s in Chromium and 30 s in Firefox, and WebKit was stopped after 42 s. The
estimate can be about eight times too low, and differs by browser and computer. To do:
numbers for each browser, or a lower limit for lines that are wide and crowded, without
refusing maps and plans.

### Many small shapes in one fill are slow in Chromium

50,000 small closed squares filled in one step took 12 to 19 s there, and 100,000 were
stopped at 45 s. WebKit and Firefox need less than 3 s. The app itself stays quick
meanwhile. To do: find what Chromium does with them, and count it, or draw such an area in
parts. Parts must not change what overlapping shapes look like.
