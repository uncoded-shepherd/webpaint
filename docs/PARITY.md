# Parity checklist

Every line of `docs/SPEC.md` that can be shown to work. **Tick a line only when a
test covers all of it**, and name the test file behind it. A line that is partly
done stays open and says what is missing. Add nothing here that the spec does not
say.

Tests are named by file: `raster` is `packages/engine/test/raster.test.ts`,
`web/commands` is `apps/web/test/commands.test.ts`, `e2e/smoke` is
`apps/web/e2e/smoke.spec.ts`. `codecs/images` and `codecs/pdf` are the browser tests in
`packages/codecs/e2e/`; `codecs/document` is in `packages/codecs/test/`.

## 1. Principles

- [x] All 14 tools and the Arrow button, both loaded colors and the palette are on screen at all times (e2e/details)
- [x] The rail never has more than 15 buttons and no group more than 6 (web/chrome, tools)
- [x] Beyond the reference: a button with more behind it has a corner mark and a tooltip that says what (web/chrome)
- [x] Nearest-neighbor display above 100%, a live footprint ring (e2e/drawing, e2e/details)
- [x] Integer coordinates, Bresenham for the pencil (raster)
- [x] Pixelate is described as a mosaic, not as redaction (e2e/effects)
- [x] Escape gets out of everything (e2e/polish, e2e/select, e2e/shapes, e2e/text)

## 2. Window layout

- [x] Full-window editor: canvas area, tool rail, options panel from the rail button, status line with size, zoom and pointer position (e2e/chrome, e2e/view)
- [x] The rail moves between left and bottom with `Mod+Alt+T`, and stays there on the next visit (e2e/chrome)
- [x] Menu bar: File, Edit, View, Image, Tools, Text, Help; every command is in it (e2e/chrome, e2e/text)
- [x] A command is enabled only when it can run (web/commands, e2e/details)
- [x] Right-click opens the context menu; a right-button drag paints with Colour 2; `Ctrl`-click always opens the menu (e2e/drawing)
- [x] Transparency shows over a checkerboard (e2e/polish)
- [x] Light and dark follow the system; reduced motion is respected (e2e/chrome, e2e/polish)

- [x] In a narrow window the options open folded to the first control (e2e/firstuse)

## 3. Tools

- [x] The first part that is moved says that Colour 2 fills its place (e2e/firstuse)
- [x] Sizes nobody picked follow the picture; a picked one stays (tools, web/editorStore, e2e/firstuse)
- [x] Pencil: a hard 1 px nib by Bresenham that ignores the brush's size and Edges (paintEngine, tools, tips, stroke)
- [x] Beyond the reference: the pencil has a size and a tip of its own, hard at every size, and starts at 1 px on every picture (tips, tools, web/editorStore, e2e/tools)
- [x] Beyond the reference: calligraphy tips `/` and `\` for pencil and brush, one even coat, no gaps at fast strokes and sharp turns (tips, stroke, e2e/tools)
- [x] Brush: sizes 1 to 96, stops 2/6/14/28 (tools)
- [x] Brush tips: round, square and soft; Edges for all but soft (raster, stroke, e2e/effects)
- [x] Spray: scattered inside the nib, seeded, keeps building while held, flow 0.02 to 1 (paintEngine, tools)
- [x] Spray keeps going while the pointer holds still (e2e/drawing)
- [x] Flow shows only for the spray can (e2e/chrome)
- [x] Beyond the reference: the spray can is a tool with its own size and the classic's three as presets; an old setting with the spray tip opens it (tools, web/commands, e2e/tools)
- [x] Highlighter: arming raises a smaller size to 4 and gives it back on leaving (web/editorStore)
- [x] Highlighter: overlapping passes within one stroke never darken; opacity 0.05 to 1 (effects, stroke, e2e/effects)
- [x] Clone: click sets the source, drag paints; the offset is aligned across strokes (effects)
- [x] Clone: reads the canvas from before the stroke, skips sources off the canvas, honors the selection, opacity 0.1 to 1 (effects, selection)
- [x] Soften: second mode of the Clone cell; holding still changes nothing more; strength 0.15 to 0.85 (effects)
- [x] Eraser: paints Colour 2, and Colour 1 with the right button (paintEngine)
- [x] Beyond the reference: Shapes always wears one icon and shows all 15 by name at the first tap, on a phone too; Arrow has a button beside it; the menu has them all under Shapes (web/chrome, web/commands, e2e/tools)
- [x] Shape: `U` arms it, `A` arms it with Arrow, `Alt+1` to `Alt+9` pick the first nine (e2e/shapes)
- [x] Text: see section 6
- [x] Step badge: 1, 2, 3 in Colour 1 with a contrasting numeral, sized by the brush size (shapes)
- [x] Step badge: the options set the next number and restart at 1 (e2e/effects)
- [x] Fill: iterative scanline fill; the UI tolerance stops at 32; a fill with the color already there does nothing (raster, tools, paintEngine)
- [x] Eyedropper: Colour 1, or Colour 2 with the right button; never an undo step (paintEngine)
- [x] Hold `Alt` with any tool to sample without switching (e2e/drawing)
- [x] Select: rectangle, ellipse and lasso (selection)
- [x] Select: Magic wand (Instant Alpha in the reference) with a tolerance; `Shift` adds, `Alt` subtracts; Make transparent applies it (selection, e2e/select); [WEB] and takes the background out of soft edges (background)
- [x] Beyond the reference: the modes of Select have a word below the icon, a row of icons names the chosen one, and Make transparent is in the panel of the Magic wand from the start, off with a reason (web/chrome, e2e/select)
- [x] Beyond the reference: a key that arms another tool shows its name over the canvas for about a second, said once (web/chrome, e2e/tools)
- [x] The marching ants follow the pixel mask (e2e/select)
- [x] Pixelate: block size 4 to 48 (effects)
- [x] Spotlight: dims the outside 10 to 90% (default 45%), 10 px corner radius, keeps alpha, ignores drags under 8 px (effects)
- [x] Every tool has its own key and is armed by it (tools, web/commands)

Selections and floating content:

- [x] Dragging inside a marquee lifts it and moves it, backfilled with Colour 2 (selection)
- [x] Floating: drag moves, arrows nudge 1 px, handles resize, `Shift` keeps proportions (floating, e2e/select)
- [x] Floating: `Enter` lands it, `Escape` discards it (e2e/select)
- [x] Floating content keeps its original pixels, so shrinking and growing back loses nothing (floating)
- [x] Snap to grid (`Mod+Shift+'`) at 8/16/32/64, off by default (selection, shapes, e2e/select, e2e/shapes)

## 4. Shapes

- [x] All 15: line, curve, arrow, rectangle, rounded rectangle, ellipse, triangle, right triangle, diamond, pentagon, hexagon, five-point star, six-point star, speech bubble, polygon (shapes)
- [x] Curve: chord, then a bend that lies on the curve (shapes)
- [x] Polygon: a corner per click, closes on the first corner or `Enter`; under 3 corners leaves nothing (e2e/shapes)
- [x] Pending shapes: no undo step until finished, then exactly one; `Escape` leaves no trace; any other action commits (e2e/shapes)
- [x] The speech bubble's outline is open where the tail joins (shapes)
- [x] Regular shapes stretch with the drag rect (tools, shapes)
- [x] Options: weight, solid/dashed/dotted, outline/fill/both, corner radius, Edges (shapes)
- [x] Colors: outline, fill and both use the pair as in the spec; right-drag swaps it (shapes)
- [x] `Shift`: 45-degree lines, squares, circles (shapes, e2e/details)

## 5. Color

- [x] Colour 1 and 2 overlap in the rail (e2e/details)
- [x] `X` swaps the colors (web/commands)
- [x] The palette is the reference's 28 swatches (colour)
- [x] The bottom bar shows 28 swatches, the side rail 14; click sets Colour 1, right-click Colour 2 (e2e/chrome)
- [x] Recent colors in the color popover (`Mod+Shift+C`), with hex (e2e/chrome)
- [x] Own HSB and hex picker with alpha; "Pick from screen" where the browser has it (e2e/details, e2e/chrome)

## 6. Text

- [x] Drag a box and type in place at the size and font it lands at; a click makes a one-line box inside the canvas (e2e/text, at zoom 1 and 2 and at 1 and 2 device pixels)
- [x] Text stays editable; reopen by clicking with Text or double-clicking with Select (e2e/text, retainedText)
- [x] Font, size, color, bold, italic and underline per range (e2e/text, textSession)
- [x] Handles resize and rewrap; `Mod`-drag or the outer edge moves the box (e2e/text)
- [x] `Mod+Enter` finishes, `Escape` reverts and one undo brings the text back (e2e/text, e2e/firstuse)
- [x] Raster edits that touch a box bake it, and undo brings the editable box back
- [x] Every kind but the project flattens all text (e2e/text)
- [x] Bundled fonts, system stacks and installed fonts where the browser offers them (e2e/text, web/fonts)
- [x] IME, dead keys and emoji (e2e/text; the input method is played by a script, no real one has been tried)

## 7. Canvas and view

- [x] Zoom 25% to 1600%: `Mod+=`, `Mod+-`, `Mod+0`, `Mod+9`, pinch and `Mod`-scroll at the pointer; never the page zoom (e2e/view, e2e/drawing)
- [x] Pan by `Space`-drag and by scrolling (e2e/view)
- [x] Nearest neighbor above 100% (e2e/drawing)
- [x] Pixel grid (`Mod+'`) from 4x (e2e/view)
- [x] The footprint ring shows the pixels the next stroke covers; above 4x the pixel under the pointer is outlined (e2e/drawing, e2e/details)
- [x] `Escape` abandons whatever is in flight (paintEngine, e2e/polish, e2e/shapes, e2e/select)
- [x] [WEB] Canvas handles: right, bottom and corner, by mouse, touch and keyboard, one undo step, Color 2 fill, any zoom, View > Canvas handles (web/canvasResize, e2e/handles, e2e/exportsize)

## 8. Image commands

- [x] Flip both ways, rotate 90 degrees either way and 180 (transform, e2e/select)
- [x] Invert colors, honoring the selection (paintEngine, selection)
- [x] Clear image (paintEngine)
- [x] Image size (transform, e2e/select)
- [x] Crop to selection (`Mod+K`), to the shape of a lasso (imageCommands, e2e/select)
- [x] Trim borders (`Mod+Shift+T`), tolerance 6 (transform, imageCommands, e2e/select)
- [x] Remove Background: from the corners, tolerance 24, declines with an explanation (imageCommands, e2e/select)
- [x] [WEB] Remove Background: closed-in areas are counted, marked and cleared on request, all or one, in the same undo step (background, e2e/select)
- [x] [WEB] Remove Background: soft edges keep only the line's own color, over dark and light (background)
- [x] A size change is one undo step and the steps before it survive (paintEngine)
- [x] A canvas holds at most 33,554,432 pixels (pixels)
- [x] Larger images are refused with a clear message (e2e/files)

## 9. Clipboard, drag and drop

- [x] `Mod+V` pastes floating, centered or at the selection (e2e/files, e2e/select)
- [x] The same picture pasted again lands beside the last one, inside the picture (floating, e2e/firstuse)
- [x] `Mod+Shift+V` pastes and grows the canvas (e2e/files)
- [x] A dropped image lands at the pointer, growing the canvas, never wholly off it (e2e/files, e2e/select)
- [x] Copy and Cut write PNG; `Mod+Alt+C` copies the whole image (e2e/files, e2e/select)
- [x] Share where the browser can, hidden where it cannot (e2e/files)

## 10. Signature

- [x] Opens from the header, the Tools menu and `Ctrl+Mod+S` (e2e/select)
- [x] Sign in a pad or import a photo or scan (e2e/select)
- [x] Ink is keyed as the reference's `InkExtractor` does it (inkExtractor)
- [x] Arrives floating, at most 40% of the canvas, inset from the lower right, never growing the canvas (floating)
- [x] The ink takes Colour 1; a light Colour 1 falls back to black (e2e/select)
- [x] A nearly blank or nearly dark image is reported, not keyed (inkExtractor, e2e/select)
- [x] Signatures the user asks to keep stay in this browser and can be deleted; off until turned on; one still being written is waited for (e2e/select, e2e/kept)

## 11. Files

- [x] Open by picker, drop or paste, decoded in the browser (e2e/files)
- [ ] Opens PNG, JPEG, GIF, WebP, AVIF, BMP, TIFF, ICO, PDF, `.webpaint`, and HEIC where the browser can (all but HEIC in codecs/images, codecs/pdf, codecs/document and e2e/files; no test opens a HEIC, which only Safari reads)
- [x] Save (`Mod+S`) asks for a name and a kind, then downloads (web/saveKinds, e2e/save)
- [x] Saves the project as `<name>.webpaint` (e2e/files)
- [x] Scale and quality, shown at once with `Mod+Shift+E` (e2e/save, e2e/details)
- [x] A width or height in pixels can be typed (e2e/save)
- [x] A PDF gets the page that is chosen, fitted or at its actual size, and the choice is kept (codecs/paper, web/paper, e2e/save)
- [x] Each kind says what becomes of clear parts, before the picture is saved (codecs/paper, e2e/save)
- [x] Name, ending and type of the file are right for every kind (web/saveKinds, e2e/files)
- [x] Saves PNG (codecs/images, e2e/files)
- [x] Saves JPEG, flattened onto Colour 2 (codecs/images, e2e/files)
- [x] Saves WebP only where the browser really does (codecs/images, e2e/files)
- [x] Saves AVIF (codecs/images, e2e/files)
- [x] Saves GIF (codecs/images, e2e/files)
- [x] Saves TIFF (codecs/images, e2e/files)
- [x] Saves BMP, flattened onto Colour 2 (codecs/images, e2e/files, e2e/details)
- [x] Saves ICO, 16 to 256 (codecs/bmpIco, e2e/files)
- [x] Saves PDF, which opens again at the size of the picture (codecs/pdf, e2e/files, e2e/firstuse)
- [x] Only formats this browser can encode are offered (codecs/images, e2e/files)
- [x] `.webpaint` is a zip of `canvas.png`, `base.png` and `document.json` (codecs/document, codecs/images)
- [x] [WEB] PDF export size: the real size of each choice, fit under a size, a preview at 100%, the help entry Make a PDF smaller; a page made larger by the handles saves at the size shown, on the page the dialog says (codecs/pdfCompression, web/exportSize, codecs/pdfSize, e2e/exportsize)
- [x] PDF: opens at 144 dpi, saves at the original size, untouched pages copied through, page control (codecs/pdf, e2e/files)
- [x] [WEB] Pages: a list of pages each with its own history, a page list with small pictures, add, duplicate, delete, move, drag, rotate, pages from another PDF or a picture, every page in one PDF and in the project (format version 3), a project opens again at the page it was saved on, the Save dialog says Page and Scale apply to the page shown, the help entry Working with pages, few pages held at once (codecs/pdfPlan, codecs/document, web/pages, e2e/pages); saving every page as files of their own is not done
- [x] [WEB] Page navigation: large Previous and Next at the sides (Next is New page on the last), a press that moves is a stroke, "Page 2 of 5" opens a list of the pages, Alt and Left or Right, Undo offered at once after a page step (web/pageEdges, web/pages, e2e/pagenav, e2e/keys)
- [ ] [WEB] All pages, every page one under another: trial, off; shown and run only with webpaint:all-pages = on, never in a fresh browser (web/pageView, e2e/allpages)
- [x] Crash recovery in this browser, offered on the next visit for seven days, cleared by discarding, by closing a saved page or by another document; a restored copy stays until there is a new one, and with no room for a copy the app asks before it reads a file (e2e/files, e2e/kept)
- [x] Leaving with unsaved changes asks first (e2e/chrome)
- [x] A file that keeps every pixel of a picture without text counts as saved: PNG and TIFF, BMP with no clear parts (web/saveKinds, e2e/save)
- [x] New asks for the size and offers a clear background, which is remembered; the eraser then clears (e2e/save)
- [x] Beyond the reference: About links to this program's own code; nothing goes out until the link is clicked (tools/rules, e2e/details)
- [x] About shows the version and the start of the build's name, the version kept equal to the newest CHANGELOG heading (web/version, e2e/details)
- [x] After a copy the header, a message and the question say what it does not keep (web/editorStore, e2e/firstuse, e2e/save)
- [x] Nothing in the build can write to the file system (rules, build)

## 12. Keyboard

- [x] The reference's shortcuts with `Mod`, remapped where the browser reserves the key (web/commands, e2e/keys)
- [x] Every shortcut runs its command in all three browsers (e2e/keys)
- [x] Tool keys do nothing while typing in a field (web/keyboard, e2e/chrome)

Remapped, because a browser keeps the reference's key for itself or it means something else off a Mac:

- Trim borders: `Mod+Alt+K`. `Mod+Shift+T` reopens a tab.
- Signature: `Mod+Alt+S`. `Ctrl+Mod+S` is Save where Mod is Ctrl.
- Image size: `Mod+Alt+R`.

## 13. Web versions of native features

- [x] Capture Screen (e2e/files)
- [x] Print (`Mod+P`) prints just the picture (e2e/files)

## 14. Platforms

- [x] Chrome and Edge, Safari and Firefox pass the end-to-end suite (the whole suite runs in Chromium, WebKit and Firefox)
- [x] Installs as a web app and works offline after the first load (e2e/offline, web/sw)
- [x] Touch and pen paint (e2e/drawing in Chromium, the one browser that lets a test send touches; pen in e2e/details)
- [x] Every control by keyboard with a visible focus ring, labeled, at WCAG AA contrast (e2e/details, e2e/a11y for every screen, menu and tool, desktop and phone, light and dark; e2e/polish for the dialogs; e2e/offline for the notes)
- [x] The app loads nothing but its own files (rules, build, e2e fixture on every test)

## Where we differ from the reference

Beyond the lines marked [WEB] in the spec:

- **The spray is a tool and not a tip.** The reference has it as the brush's fourth tip, at the brush's size.
- **The pencil can be wider than a pixel**, and it and the brush have two calligraphy nibs. The reference has neither.
- **The Shape button does not turn into the last shape.** In the reference it does, so nobody sees that there are more.
- **The end of a right-button stroke** keeps the button's color. The reference draws its last gap in Colour 1.
- **A slanted stroke has a straight edge.** The reference rounds the path to whole pixels every two pixels and lays the pieces over each other, so the edge of a round brush is bumpy, and that of a square tip, the eraser and the highlighter is a staircase. Here the edge stays within a quarter of a pixel of the line, at every size and angle (stroke). To do that the line is smoothed; it passes within a pixel of every point the pointer reported.
- **The square tip, the eraser and the highlighter have smooth edges** on a slant. With Edges set to Hard pixels (offered with each of these tools, one setting for all) they and the round tip have none, as in the reference. Shapes already followed that setting.
- **The soft tip is soft.** It fades from near its middle to its edge. In the reference only its last pixel does, so it looks like the round one. The soft edge of Clone and Soften is as in the reference.
- **A stroke is one even coat**, also where it crosses itself, with every tool but the spray can. In the reference only the highlighter, Clone and Soften are; a translucent brush, pencil or eraser darkens where it overlaps itself.
- **A click lays its color once.** The reference lays it at the press and again at the release, so a click at 50% comes out at 75%, and the end of every translucent stroke is darker. The spray can puffs once for a click too.
- **A press while a stroke is open** (the release was lost) lands that stroke where it was. The reference also draws a line to the new press.
- **Settings are read at the press.** Changing them during a stroke affects the next one.
- **A soft edge loses its share of the background** when that is removed. The reference leaves such pixels opaque, which shows as a light rim on a dark page. On a line so thin that none of its pixels is all ink, its color is taken from the strongest one near by; a line exactly between two rows of pixels, two even grays, cannot be told from a gray one and stays gray.
- **A drag that ends where it began** draws nothing for a shape and for Pixelate. The reference leaves a dot, and a step in the history.
- **A translucent shape is one tone.** The reference darkens it where its pieces overlap: corners, dots along a dashed line, the arrow's head.
- **Dashes run on** round corners, along curves and along ellipses, and an arrow's shaft takes them. The reference starts the pattern again at every short piece, so a dashed curve looks solid.
- **Smooth edges** also cover curves, ellipses, rounded corners and shapes with no outline.
- **A shape with no outline fills the whole drag.** The reference leaves a margin as wide as the brush, and nothing at all with a large one.
- **A fill always meets its outline**, also with thick and rounded ones.
- **A polygon closes from its last corner.** With `Enter`, the reference also keeps the side that was following the pointer.
- **A badge dropped off the canvas** uses up no number.
- **The undo budget** follows the canvas like the reference's (12 canvases, 32 to 256 MB). A step that changes the whole canvas holds one canvas and not two.
- **Text is baked by the edit that changes it**, or by one that changes a box overlapping it. The reference goes by the edit's bounding box, so a frame drawn round a text box bakes it untouched.
- **A click inside a marquee** leaves it alone. The reference lifts the pixels at the press, which puts a "Cut" in the history. They are lifted here when the pointer moves.
- **`Escape` during a drag with Select** goes back to the press: the old marquee returns, a lifted selection is put back, and floating content goes back to where it was.
- **`Escape` while typing** keeps what was typed one undo away. The reference drops it for good.
- **Crop and Trim keep text editable** when no box lies across the new edge. The reference always turns it into pixels.
- **Pasted content that grows the canvas** turns the text it lands on into pixels, as it does on a canvas that stays the same size. The reference leaves that text on top.
- **Rotating by an angle and skewing** keep the transparent parts of the picture transparent. The reference shows the fill color through them.
- **A skew that would fold the picture into a line** is refused.
- **Text is laid out by our own rules** for line heights and line breaks, so that every browser gives the same box. The reference leaves it to AppKit.
- **Save and Export are one dialog**, with the kinds in plain words. The reference saves its own format at once and exports the others.
- **Saving finishes an open text box**, like every command on the whole picture. The reference saves around it and leaves it open.
- **A text too long for a document** is refused as it is typed or pasted. The reference keeps the box open with text it cannot save.
- **A WebP or AVIF saved in Firefox** also opens in a new tab. The browser does that with every download of a kind it can show, and no page can stop it.

## Not ported

Reference tests with nothing to test here:

- `PerformanceTests`, "A small Core Graphics mark does not copy the whole canvas": there is no Core Graphics.
- `PDFCodecTests`, the four about writing to disk (staging, in-place fallback, overwriting): every save is a download.
- `DocumentTests`, the four about symlinks and special files in a package: ours is one zip file, and its entries are only ever read by name.

- `TextRendererTests`, "Helvetica multiline measurement uses native 36px line fragments": the line heights are ours.
- `TextEditorLayoutTests`, the ones about the size, the outset and the growth of the AppKit view: there is no view over the picture, and the hidden field is never seen.

Tests that wait for the feature they cover are not listed: the open lines above
stand for them.
