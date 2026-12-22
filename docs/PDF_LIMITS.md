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

In the drawing half (`packages/codecs/src/pdfSteps.ts` and `pdf.ts`):

- **Steps**: 5 million, counted before a command list is drawn, with what it draws inside.
- **List bytes**: 256 MB for the lists, paths and fonts of a page. Its pictures have
  320 MB of their own.
- **Canvases**: four times the largest canvas for all helper canvases held at once.

In both halves:

- **Time**: 30 s, for whatever is only slow. The worker half is ended from
  outside. The drawing half stops between two commands, and when one command takes too
  long for that, the page ends its worker after 33 s.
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
| 59991 | `PDFDocument.startXRef` | the same | the same |
| 58799 | `XRef.indexObjects` | the same | the same |
| 39077 | `XMLParserBase._parseContent` | the same | the same |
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
| 58648 | `XRef.readXRefTable` | objects in the table | 64 **charged** each |
| 58730 | `XRef.readXRefStream` | the same | the same |
| 59034 | `XRef.readXRef` | tables, one naming the next | kept (a table is read once) |
| 59194 | `XRef.fetchCompressed` | objects in an object stream | kept; 32 MB for the stream (`pdfGuard.ts`) |
| 3800 | `DecodeStream.ensureBuffer` | bytes a stream unpacks to | live, and 512 MB in small pieces; before that 256 MB a stream, 1 GB a file (`pdfGuard.ts`) |
| 3852 | `DecodeStream.asyncGetBytesFromDecompressionStream` | the same | the same |
| 1030 | `RefSet.constructor` | objects remembered as seen | kept |
| 1084 | `RefMap.clear` | the same | the same |
| 42429 | `ObjectLoader.load` | objects loaded ahead for a page | kept |
| 42444 | `ObjectLoader.#walk` | the same | the same |
| | **The document** | | |
| 41616 | `Catalog.getPageDict` | pages, and how they nest | 10,000 pages (`pdfGuard.ts`); kept |
| 40988 | `Catalog.optionalContentConfig` | layers, even one layer named many times | 2 KB **charged** each |
| 41076 | `Catalog.#readOptionalContentConfig` | lists of layers that are on, off, locked or in order | kept; 10 levels |
| 60358 | `PDFDocument.documentInfo` | entries of the document information | kept |
| 39494 | `MetadataParser._parse` | parts of the description | kept; 64 **charged** an attribute, through its text |
| 39150 | `XMLParserBase.parseXml` | the same | the same |
| 60583 | `PDFDocument.#collectFieldObjects` | form fields | each field once (a `Set`), kept |
| 59440 | `Page.getContentStream` | pieces of the page's drawing commands | kept |
| 3927 | `StreamsSequenceStream.constructor` | the same | the same |
| | **Drawing commands** | | |
| 35319 | `PartialEvaluator.getOperatorList` | commands of a page, its forms, patterns, glyphs and annotations | 1,000,000 **steps** |
| 38293 | `EvaluatorPreprocessor.read` | the same | the same |
| 5905 | `OperatorList.addOp` | the lists made of them | steps; kept |
| 5940 | `OperatorList.addDependencies` | the same | the same |
| 5945 | `OperatorList.addOpList` | the same | the same |
| 34931 | `PartialEvaluator.setGState` | entries of a graphics state | kept |
| 34829 | `PartialEvaluator.handleTransferFunction` | the same | the same |
| 34360 | `PartialEvaluator.hasBlendModes` | forms and states looked through | each once (a `Set`), kept |
| 34909 | `PartialEvaluator.handleText` | letters of a text | kept |
| 4047 | `ColorSpaceUtils.#parse` | color spaces read, one naming the next | 512 **charged** each |
| 2132 | `ColorSpace.getColorMap` | colors of a palette | live; 256 used |
| 2279 | `IndexedCS.constructor` | the same | the same |
| 33194 | `PDFImage.constructor` | picture size and components | 64 million pixels (`maxImageSize`), five of the largest a page (`pdf.ts`); live |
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
| 37210 | `PartialEvaluator.preEvaluateFont` | fonts read | 16 KB **charged** each |
| 37647 | `TranslatedFont.loadType3Data` | glyphs that are drawings | steps, for each glyph |
| 11076 | `CMap.mapCidRange` | characters in a range | kept; the text of each **charged** |
| 11082 | `CMap.mapBfRange` | the same | the same |
| 11096 | `CMap.mapBfRangeToArray` | the same | the same |
| 11318 | `parseCodespaceRange` | the same | the same |
| 6324 | `CharCodeMap.forEach` | characters of a map | no more than were kept |
| 6333 | `CharCodeMap.charCodeOf` | the same | the same |
| 11405 | `extendCMap` | the same | the same |
| 6153 | `BinaryCMapReader.process` | characters of a map from our own files | ours, not the file's |
| 36978 | `PartialEvaluator.readToUnicode` | characters, and names of characters | kept |
| 36937 | `PartialEvaluator.buildToUnicode` | the same | the same |
| 37036 | `PartialEvaluator.readCidToGidMap` | the same | the same |
| 36734 | `PartialEvaluator.extractDataStructures` | the same | the same |
| 37048 | `PartialEvaluator.extractWidths` | widths, which may be ranges of any size | 24 **charged** each, 96 for a vertical one |
| 37198 | `PartialEvaluator.buildCharCodeToWidth` | the same | the same |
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
| 59799 | `Page._parsedAnnotations` | annotations of a page, even one annotation named many times | 4 KB **charged** each |
| 59582 | `Page.getOperatorList` | their drawings | steps |
| 59753 | `Page.getAnnotationsData` | the same | the same |
| 53389 | `getQuadPoints` | points | kept |
| 56135 | `PolylineAnnotation.constructor` | the same | the same |
| 56198 | `InkAnnotation.constructor` | the same | the same |
| 53990 | `AnnotationBorderStyle.setDashArray` | parts of a dash | no more than were read |
| 53436 | `Annotation.constructor` | parts of a name, one field naming the next | kept |
| 53887 | `Annotation._constructFieldName` | the same | the same |
| 55487 | `ChoiceWidgetAnnotation.constructor` | choices and lines | kept; the text **charged** |
| 54907 | `TextWidgetAnnotation._getMultilineAppearance` | the same | the same |
| 54498 | `WidgetAnnotation._getAppearance` | the same | the same |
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
| 9607 | `JpxImage.parseImageProperties` | size of a JPEG 2000 picture; the module has its own memory | refused by size before (`pdfGuard.ts`); live, once copied out |

Not in the table, because the app never asks for it: saving and editing (`PDFEditor`,
`writeChanges`, `StructTreeRoot`), XFA forms, signatures, text for searching
(`getTextContent`), outlines, destinations, attachments, page labels and scripts. If the
app starts to use one of them, its loops belong in the table first.

Fixed-size work (cipher rounds, Huffman tables, the 256 codes of a simple font) is not
listed either.

## The drawing half, `pdf.mjs`

| Line | Where | What the file decides | Bound |
| --- | --- | --- | --- |
| 16910 | `PDFPageProxy._renderPageChunk` | commands sent by the worker half | no more than its steps |
| 16924 | `PDFPageProxy._pumpOperatorList` | the same | the same |
| 9979 | `CanvasGraphics.executeOperatorList` | commands drawn, those of a pattern or a glyph each time | 5 million **steps** (`DrawnSteps`) |
| 11247 | `CanvasGraphics.showText` | letters | 1 step each, 50 when their outlines are kept as a clip |
| 11030 | `CanvasGraphics.endText` | outlines joined into one clip | through the letters, 100,000 |
| 11422 | `CanvasGraphics.showType3Text` | glyphs that are drawings | the steps of the glyph for each letter |
| 10292 | `CanvasGraphics.setGState` | entries of a graphics state | steps; long dashes count for each part, each time |
| 10807 | `CanvasGraphics.save` | levels open at once | steps, at most one a command |
| 11609 | `CanvasGraphics.beginGroup` | the same | the same |
| 12202 | `CanvasGraphics.beginMarkedContentProps` | the same | the same |
| 12339 | `CanvasGraphics.isContentVisible` | the same | the same |
| 11966 | `CanvasGraphics.paintImageMaskXObjectRepeat` | places of one picture | list bytes |
| 11992 | `CanvasGraphics.paintImageMaskXObjectGroup` | the same | the same |
| 12040 | `CanvasGraphics.paintImageXObjectRepeat` | the same | the same |
| 12145 | `CanvasGraphics.paintInlineImageXObjectGroup` | the same | the same |
| 10106 | `CanvasGraphics._scaleImage` | halvings of a picture | its size, so under 20; canvases |
| 10444 | `CanvasGraphics._bakeSMaskCanvas` | masks and groups | canvases |
| 10521 | `CanvasGraphics.#createKnockoutMaskCanvas` | the same | the same |
| 9432 | `TilingPattern.createPatternCanvas` | size of a pattern, triangles of a mesh | canvases; list bytes; time |
| 9226 | `MeshShadingPattern._createMeshCanvas` | the same | the same |
| 9113 | `drawTriangle` | the same | the same |
| 8997 | `RadialAxialShadingPattern._createGradient` | color stops | fixed by the worker half |
| 9709 | `putBinaryImageData` | lines of a picture | its size |
| 9767 | `putBinaryImageMask` | the same | the same |
| 14602 | `PDFObjects.resolve` | fonts, pictures and paths sent by the worker half | list bytes, 2 KB at least for each |
| 14413 | `FontInfo.#readArray` | the same, unpacked | list bytes |
| 14503 | `PatternInfo.getIR` | the same | the same |
| 1047 | `makePathFromDrawOPS` | the same | the same |
| 14807 | `OptionalContentConfig.constructor` | layers | those the worker half let through; time |
| 14877 | `OptionalContentConfig.isVisible` | the same | the same |
| 14841 | `OptionalContentConfig.#evaluateVisibilityExpression` | the same | the same |
| 15061 | `PagesMapper.#ensureInit` | pages | 10,000 |
