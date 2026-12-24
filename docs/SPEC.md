# Product spec

What to build, tool by tool. Behaviour comes from the reference app
(`reference/itspaint/docs/FEATURES.md` and its engine source). This document
restates it for the web and marks every **deliberate web change** with
**[WEB]**. Where this file is silent, match the reference.

`Mod` means ⌘ on macOS and Ctrl on Windows/Linux.

---

## 1. Product principles (from the reference, unchanged)

1. **Nothing that matters is hidden.** All 14 tools, both loaded colours and the
   palette are on screen at all times.
2. **The rail lists jobs, and a tool's options list its variations.** 15 shapes
   sit behind one Shapes button and 4 selection modes behind one Select button.
   Such a button always looks the same, carries a small mark in its corner, and
   says in its tooltip what is behind it **[WEB]**. Enforce this with a test: the
   rail never has more than 15 buttons, and no group has more than 6.
3. **Raw pixel control is a promise.** Integer coordinates, nearest-neighbour
   display above 100%, a live footprint ring, and Bresenham for the pencil.
4. **The app never lies about what it did.** For example, Pixelate is described
   as a visual mosaic, not as secure redaction.
5. **Escape gets you out, and nothing traps you.**

Not in scope, ever: layers, vector editing, non-destructive filters, blend
modes, brush engines, accounts, cloud storage, telemetry.

---

## 2. Window layout

- A full-window editor: the canvas area, a **tool rail** (left or bottom,
  toggled with `Mod+Alt+T` and remembered in localStorage), the active tool's
  options panel expanding from its rail button, and a status line showing size,
  zoom and pointer position.
- **[WEB]** In a narrow window the options lie over the picture, so they open
  folded to the first control. **More** shows the rest.
- **[WEB]** A compact **menu bar** across the top (File, Edit, View, Image, Tools,
  Text, Help) replaces the macOS menu bar. Every command is reachable from it.
  A command is enabled only when it can actually run.
- Right-click on the canvas opens the context menu (cut, copy, paste, delete,
  select all, deselect, crop, trim, copy whole image, save, swap colours, image
  size). A right-button **drag** paints with Colour 2 instead. `Ctrl`-click always
  opens the menu.
- Transparency shows over a checkerboard.
- New asks for the width and height, 1280 × 800 at first, and offers a **clear
  background** **[WEB]**, off until chosen and then remembered. Color 2 is clear in such a
  picture, so that the eraser leaves no white, and is itself again in the next one.
- Light and dark themes follow `prefers-color-scheme`. Respect
  `prefers-reduced-motion`.

## 3. Tools (15 rail buttons, 3 groups)

| Key | Tool | Behaviour |
|---|---|---|
| **Draw** | | |
| `P` | Pencil | A hard 1px nib, drawn with Bresenham, unless a size is picked. Ignores the size of the brush and the Edges setting. **[WEB]** Its own size, 1–96 with quick stops 1/2/6/14/28, and its own tip: round, square and the two calligraphy nibs. Wider than 1px it is still hard and still goes straight from sample to sample. |
| `B` | Brush | Sizes 1–96 with quick stops 2/6/14/28. Tips: round, square, soft (fades from near its middle to nothing at its edge) [WEB], and two **calligraphy** nibs held at 45 degrees, `/` and `\` [WEB]. |
| `Y` | Spray can | **[WEB]** A tool of its own; in the reference it is the fourth tip of the brush. Scatters coverage weighted to the centre and **keeps spraying while the pointer holds still**. Its own size, 1–96, with the three round ones of the classic, 9/17/25, and flow 0.02–1. Seeded randomness, so tests are reproducible. |
| `H` | Highlighter | 4px chisel floor. Arming it raises a smaller size to 4 and restores the old size on leaving. It uses a coverage buffer so overlapping passes within one stroke **never darken**. Opacity 0.05–1. Preset inks from `ToolSettings.highlighterInks`. |
| `C` | Clone | Click to set the source, then drag to paint. The offset is **aligned** and persists across strokes until a new source is set. Reads the canvas as it was before the stroke. Out-of-canvas sources are skipped, not wrapped. Honours the selection. Opacity 0.1–1. |
| `F` | Soften | The second mode of the Clone cell. Blurs towards the pre-stroke neighbourhood, so holding still changes nothing after the first event. Strength 0.15–0.85. |
| `E` | Eraser | Paints the **background colour** (Colour 2). Right-drag inverts that. |
| **Insert** | | |
| `U` | Shapes | The 15 shapes in §4, all of them in view at the first tap, also on a phone. The button wears one icon whatever was drawn last [WEB]. `Alt+1`…`Alt+9` pick the first nine. |
| `A` | Arrow | **[WEB]** A button beside Shapes that arms it with the arrow. Shapes goes back to the shape before. |
| `T` | Text | See §6. |
| `N` | Step badge | Click to drop 1, 2, 3… in Colour 1 with an auto-contrasted numeral. Size follows brush size. The options set the next number and offer "Restart at 1". |
| `K` | Fill | Iterative scanline flood fill. The UI tolerance runs 0–32 per channel; the engine accepts 0–255. Filling with the colour already there is a no-op. |
| `I` | Eyedropper | Samples into Colour 1, or Colour 2 with the right button. **Hold `Alt` with any tool** to sample without switching. Never enters undo. |
| **Select & effects** | | |
| `M` | Select | Modes: rectangle, ellipse, lasso, **Magic wand** (Instant Alpha in the reference: select a connected colour with a tolerance; `Shift`-click adds, `Alt`-click subtracts; **Make transparent** applies it). Marching ants follow the actual pixel mask. |
| `R` | Pixelate | Mosaic with block size 4–48. Label it as obscuring, not redaction. |
| `S` | Spotlight | Drag a box and the outside dims by 10–90% (default 45%). Corner radius 10px. It **scales colour channels instead of compositing black**, so alpha survives. Drags under 8px in either dimension do nothing. |

**[WEB]** A row of icons in the options says the name of the chosen one beside its
label, and each icon has its name as a tooltip. The four modes of Select have a word
below the icon as well: Box, Oval, Lasso, Wand. The panel of the Magic wand has Make
transparent from the start, off until something is selected, and says so.

**[WEB]** When a key arms another tool or mode, its name shows over the canvas for
about a second, and a screen reader hears it once. A click on the rail does without.

**[WEB]** Until the user picks one, the size of the brush, spray can, highlighter,
eraser, outline, badge and text follows the picture that is opened or made: 2px and 36pt
up to about 1200px on the long side, and as many times more as the picture is
longer, so that a mark looks the same with all of it in view. The pencil stays at 1px.

Selections and floating content:

- **Dragging inside an existing marquee lifts it** and moves it. Lifted content
  backfills with Colour 2, and the status line says so the first time.
- While content floats: drag to move, arrow keys nudge 1px, corner and edge
  handles resize (`Shift` keeps proportions), `Enter` lands it, `Escape` discards
  it. Floating content keeps its original pixels and re-renders on resize, so
  scaling down and back up loses nothing.
- Snap to grid (`Mod+Shift+'`) with spacings 8/16/32/64. Off by default.

## 4. Shapes (15)

Line · Curve · Arrow · Rectangle · Rounded rectangle · Ellipse · Triangle · Right
triangle · Diamond · Pentagon · Hexagon · Five-point star · Six-point star ·
Speech bubble · Polygon.

- **Curve** has two steps: drag the chord, release, then drag the bend. The bend
  point lies **on** the curve.
- **Polygon** takes one corner per click and closes when the first corner is
  clicked again, or on `Enter`. Fewer than 3 corners leaves nothing behind.
- Curves and polygons are **pending** until finished: a live preview with no undo
  step. `Escape` leaves no trace, finishing records exactly one undo step, and any
  other action commits them.
- The **speech bubble** leaves a gap in its outline where the tail joins.
- Regular shapes (triangle through six-point star) come from one parametric
  generator on the ellipse inscribed in the drag rect, so they stretch with it.
- Options: stroke weight, solid/dashed/dotted, outline/fill/both, corner radius,
  and **Edges** (antialiased by default, using coverage-based rendering; "hard"
  gives full coverage only).
- Colours: Outline uses Colour 1. Outline-and-fill uses Colour 1 for the edge and
  Colour 2 for the inside. Fill alone uses Colour 1. Right-drag swaps the pair.
- `Shift` constrains: lines to 45° steps, boxes to squares, ellipses to circles.

## 5. Colour

- Colour 1 and Colour 2 shown overlapped in the rail. `X` swaps them.
- The 28-swatch palette, always visible (copy the exact hex values from
  `reference/.../Colour/Palette.swift`). The bottom bar shows all 28 and the side
  rail the first 14. Click sets Colour 1; right-click sets Colour 2.
- Picked colours that are not in the palette go into a **recent** row in the
  colour popover (`Mod+Shift+C`), which also has hex read-outs.
- **[WEB]** Use a custom HSB + hex picker instead of the system colour panel
  (`<input type=color>` has no alpha and looks different in every browser).
  Where the `EyeDropper` API exists (Chromium), offer "Pick from screen".

## 6. Text (the hardest feature: see ARCHITECTURE §7)

- Drag a box and type in place, at the size and font it will land at. A click
  instead of a drag makes a one-line box pulled back inside the canvas.
- Text stays **editable** as a retained object. Reopen it by clicking the box with
  the Text tool, or double-clicking it with Select. Mixed runs: font, size,
  colour, bold, italic and underline per range.
- Handles resize and rewrap the box. `Mod`-drag or dragging the outer edge moves it.
  `Mod+Enter` finishes. `Escape` reverts the changes since the box was opened or
  last saved. **[WEB]** One undo brings back what it threw away.
- Raster edits that touch a box bake it into pixels, and undo restores the
  editable original. Every kind of file but the project flattens all text.
- **[WEB]** Fonts: a bundled set of open-licensed fonts (self-hosted woff2), plus
  system font stacks, plus installed fonts via the Local Font Access API where
  the browser supports it and the user grants it. The `Mod+T` Fonts panel becomes
  a font control in the text options (the browser reserves `Mod+T`).
- IME composition (CJK input), dead keys and emoji must work.

## 7. Canvas and view

- Zoom ramp from 25% to 1600%. `Mod+=` and `Mod+-` step through it. Pinch and
  `Mod`-scroll zoom continuously, anchored at the pointer. `Mod+0` shows actual
  size and `Mod+9` fits. These must `preventDefault` the browser's page zoom.
- Pan by holding `Space` and dragging with any tool. Scrolling and two-finger
  trackpad scrolling also pan.
- Nearest-neighbour rendering above 100%.
- Pixel grid (`Mod+'`) appears at 4× and above.
- The footprint ring shows exactly which pixels the next stroke covers. Above 4×,
  the pixel under the pointer is outlined.
- **Escape** abandons the stroke, pending shape, text box, floating paste,
  selection or open panel, whichever is in flight. Only typed text leaves a step
  in the history, since it can be a lot of work.
- **[WEB] Canvas handles:** three small squares just outside the picture, on the
  right edge, the bottom edge and the bottom right corner, size the canvas by
  dragging (24 px to hit, 44 px on a touch screen). The top left stays where it is,
  as with Image > Canvas size, and new room is filled with Color 2. While dragging, a
  dashed outline and the status line show the new size; letting go makes it one undo
  step, `Escape` or a second finger lets go of it, and `Shift` on the corner keeps the
  shape. The size counts in canvas pixels at any zoom. During a stroke they do
  nothing. By the keyboard they come after the canvas: the arrows change the size by
  1 px (10 with `Shift`), `Enter` applies, `Escape` or leaving the button lets go.
  View > Canvas handles turns them off, and that is remembered. No handles on the left
  and top: the canvas grows and shrinks from its top left.

## 8. Image commands

Flip horizontal/vertical, rotate 90° either way or 180°, invert colours
(honours the selection), clear image, remove background, image size, crop to
selection (`Mod+K`; a lasso crops to its shape and clears the outside to
transparent), trim borders (`Mod+Shift+T`, tolerance 6/255 by default).

- **Remove Background**: flood selection seeded from all four corners (tolerance
  24), made transparent. It **declines with an explanation** when the edges are
  one region with the middle, and points the user to the Magic wand. Port it exactly
  from the reference and read `reference/.../docs/BACKGROUND_REMOVAL.md`.
- **[WEB] Closed-in areas**: parts with the background color that the corners do not
  reach (inside a letter, between crossing lines, a white shirt in a photo) stay. When
  there are any, a small panel says how many, and they are striped on the canvas:
  "Clear them too", or "Keep them", which is the default. A tap on one clears only
  that one; a drag there draws as usual. All the specks (up to 9 pixels, more on a
  large picture) count and go as one. It is one undo step together with the
  background, and the panel goes with Escape or the next change.
- **[WEB] Soft edges**: a pixel at the edge of a line that is part line and part
  background keeps the line's color and only the line's share of the opacity. Over the
  old background it looks as before, so lines get neither thinner nor jagged, and over
  any other there is no fringe. **Make transparent** does the same after the Magic wand;
  a rectangle, ellipse or lasso clears exactly its pixels. Only the 3 pixels next to
  what was cleared can change, and only where the color lies between the background and
  a clearly different, even color right behind it; a JPEG's edge, with its color less
  sharp than its light, still counts. Hard edges, shading and everything
  further in stay opaque, so a photo gets no holes.
- A size change is **one undo step**, like any other edit, and the steps before it
  survive (as in the reference).
- Maximum canvas: **33,554,432 pixels** (the reference's `Bitmap.maximumPixelCount`).
  Refuse larger images with a clear message.

## 9. Clipboard, drag and drop

- `Mod+V` pastes as floating content, centred (or at the selection's origin).
  `Mod+Shift+V` **pastes and fits**, growing the canvas instead of cropping.
  **[WEB]** The `paste` event does not report Shift, so track modifier state from
  `keydown`.
- **[WEB]** A paste that would cover the same picture exactly lands a little beside
  it, and each further one a little further, always inside the picture.
- Read pasted images from `ClipboardEvent.clipboardData` (works in every
  browser). Prefer `image/png` and files over HTML.
- Dropping an image file lands it at the pointer, growing the canvas if needed
  and never landing entirely off-canvas.
- Copy and Cut write `image/png` with `navigator.clipboard.write`. `Mod+Alt+C`
  copies the whole image.
- **[WEB]** Share uses the Web Share API with files where available, and is
  hidden where it isn't.

## 10. Signature

- Opened from a header button, from `Tools ▸ Signature…`, or with
  `Ctrl+Mod+S` (verify that each browser lets the app intercept it).
- Sign in a pad (pointer events, pressure ignored) or **Import Image…** a photo
  or scan.
- Ink is keyed to transparent using the reference's `InkExtractor` (per-tile
  paper level, interpolated, soft edges). Port it exactly, along with its tests.
- The signature arrives **floating**, at most 40% of the canvas, inset from the
  lower right. It never grows the canvas.
- The ink takes Colour 1. A light Colour 1 falls back to black.
- Nearly blank or nearly all-dark images are reported ("no signature found"),
  not keyed.
- **[WEB]** Saved signatures are stored in **IndexedDB in the user's browser**,
  one PNG each, shared across documents. Delete them from the chip's context
  menu. They never leave the browser.

## 11. Files: open and save

**Opening** happens only from the user's machine: the file picker
(`<input type=file>`), drag and drop, or paste. Decoding happens in the browser.

Formats that can be opened: PNG, JPEG, GIF (first frame), WebP, AVIF, BMP, TIFF,
ICO, PDF, `.webpaint`, and HEIC where the browser can decode it (Safari).

**Saving always downloads [WEB, hard rule].** No save-in-place, no File System
Access writes, and nothing ever goes to the server.

- **Save** (`Mod+S`, and the blue button) opens an in-app dialog, then downloads
  the file. It asks for the name, always shown with its ending, and the kind, one
  line each: Picture (PNG), Photo (JPEG), PDF, webpaint project, and the rest
  under "More kinds". `Enter` saves, `Escape` closes. **[WEB]** The reference has
  Save and Export; here they are one, so that nobody gets a file they cannot open
  elsewhere without having chosen it.
- The kind used last for this document is chosen. The first time it is PNG for a new
  or opened picture, the project for an opened project and PDF for an opened PDF.
- Scale, and quality where it applies, are under "Options". `Mod+Shift+E` opens the
  same dialog with them shown.
- Beside the scale a width or a height can be typed in pixels. The proportions stay.
- **[WEB]** A PDF has a page: the same as the picture, Letter, Legal, Tabloid, A4, A3,
  A5, or a size of one's own in inches or millimeters. On a real page the picture fits
  whole and in proportion, or has its actual size (144 pixels to the inch) and may
  lose its edges, which the dialog says. Upright or sideways, with a choice of
  margins and a small preview. The last choice is kept in this browser. A page that
  came out of a PDF goes back at its own size unless another is chosen. The
  pixels themselves are never scaled for the page.
- **[WEB]** In a picture with clear parts the line of each kind says whether they stay
  clear or are filled, and picking JPEG or BMP shows the color that fills them.
- A message then gives the file name and the kind. The first time a document with
  editable text goes out as another kind than the project, it says what is lost.

| Format | Encoder | Notes |
|---|---|---|
| PNG | `canvas.toBlob` | lossless, keeps alpha |
| JPEG | `canvas.toBlob` | no alpha: flatten onto Colour 2 first |
| WebP **[WEB, new]** | `canvas.toBlob` | lossy with quality. Offer it only if the browser actually returns `image/webp` (Safari may return PNG instead) |
| AVIF | jSquash (WASM) | quality slider |
| GIF | gifenc | 256-colour quantise, 1-bit alpha |
| TIFF | hand-written or UTIF | lossless, alpha |
| BMP | hand-written | no alpha: flatten onto Colour 2 |
| ICO | hand-written (PNG-in-ICO) | fitted and centred into the nearest legal square, 16–256 |
| PDF | pdf-lib | see below |

- Show only formats this browser can **actually encode** right now (probe once at
  startup). This is the reference's rule.
- Saving as HEIC is dropped **[WEB]**, since no browser encodes it.

**`.webpaint` documents** are a zip archive (via fflate) with the same layout as the
reference's `.itspaint` package: `canvas.png` (fully rendered), `base.png` (paint
without retained text, present only when text exists) and `document.json`
`{ formatVersion, width, height, foreground, background, palette, textObjects }`.
A document of more than one page, or of a page of a PDF, is format version 3: its
first page is where the picture always was (1 by 1 pixel when that page is as its
PDF has it), and `document.json` adds `pages` (each page's size, origin
in a PDF, turn, whether it was drawn on, and its text) and `sources` (page counts);
`pages/<n>/canvas.png` and `base.png` hold page n from the second on, and
`sources/<k>.pdf` the PDFs the pages come from. A page as its PDF has it carries no
pixels. A document of one picture is still written as version 2, so older versions
open it. Version 3 may add `shownPage` (1 is the first page; left out for the first):
the page shown when it was saved, where the document opens again. A value that is
not a page of the document, or none, opens at the first page; versions that do not
know the field open at the first page too.
Keep the field meanings identical to the reference so the format stays recoverable
with any unzip tool.

**PDF:** opening rasterises a page at 144 dpi with pdf.js (which
generates no code; scripting and XFA off, worker self-hosted) and keeps the original
bytes in memory. Saving writes
the edited pages back at their original size in points, and copies untouched pages
through unchanged with pdf-lib. A canvas that
didn't come from a PDF is saved as one page at half a point per pixel, which
opens again at the size of the canvas **[WEB]**.

**[WEB] Pages:** a document is a list of pages, each with its own canvas, size,
history, text and selection. With two pages or more a list of them shows at the
right (a row above the status bar below 720 px wide): small pictures, numbered,
"Page 3 of 12" to a screen reader. A click, Page Up and Page Down, Alt and Left or
Right, or the arrows, Home and End in the list go to a page. Large Previous and Next
buttons (at least 44 px wide, 70% of the view high) sit at the outer edges: in the
space beside the page when it is 52 px or more, else a slim translucent strip over
the page. A tap on one turns the page; a press that moves past the tap distance is a
stroke from where it began; while a stroke goes on they are hidden and take no
input. Previous is absent on the first page; Next is New page on the last (one undo
step). "Page 3 of 12" in the status bar is a button that opens a list of the pages,
small pictures, to go to one; a change of page is announced. All pages (trial, off;
not finished): only when the browser-storage flag webpaint:all-pages is exactly "on"
does the status bar offer One page / All pages, and without it no part of the column
runs or shows. Switched on, it shows every page one under another (32 px
apart, the view scrolls through all of them, the zoom is that of the column); the
page shown is the canvas, the others are their held pixels or their small picture,
and a press on another one makes it the page shown without moving the column; the canvas resize handles and Image commands
act on the page shown. Undo takes back the newest step of the page shown, or of the
list (a page added, duplicated, deleted, moved or turned) when that is newer; a page
added and then drawn on gives back the drawing first, on that page. The Pages menu
adds a blank page (as large as this one, Letter or A4), duplicates, rotates a
quarter turn right, moves (Alt and an arrow, or drag in the list), deletes, and adds
every page of another PDF or a picture after the page shown, each one step to undo.
A page of a PDF is drawn when it is first shown. Memory: the page shown, every page
drawn on and the four last shown of the others keep their pixels; the others are let
go and drawn again from the PDF. History over all pages is at most 256 MB, the oldest
steps of the pages not shown going first. The list's pictures are at most 160 px on
a side, drawn only for pages in view by a worker of their own, 120 of them kept.
Saving as PDF writes every page: untouched ones copied byte for byte (a turned one
with its /Rotate changed), the others as pictures at their size in points; a size or
page chosen in the Save dialog applies to the page shown, as before, and the dialog
says so ("Page and Scale apply to page 2, the one shown"). PNG, JPEG and
the other picture kinds save the page shown only, and the dialog says so ("Page 2 of
5 only"). Help, Working with pages, says the same in short. Saving every page as files
of their own is not offered, nor a size for each page in Export size. Help > About
shows the version and the start of the build's name ("Version 0.1.6, build 1a2b3c4d").
A document of at
most 1000 pages, from at most 16 PDFs.

**[WEB] Export size:** for a PDF the Save dialog shows what the file comes to as it
is, and lets it be made smaller before it is saved: pictures as JPEG (Best, Good,
Small, Smallest) or lossless, a lower resolution (200, 150 or 100 dpi), and gray or
black and white. Each choice shows the real size of the whole file, written in a
worker before anything is saved, with what it costs in plain words. "Fit under a
size" (1, 2, 5, 10 MB or a number typed, 1 MB being 1,000,000 bytes) tries a fixed
list of steps, resolution first, then JPEG quality, then color, and takes the first
that fits or says it cannot and what the smallest is. A preview shows a part of the
page at 100%, as it is and as it will be, and can be moved. Pictures on the other
pages are made smaller too where that makes them smaller, and those of a kind that
is not read are left as they are, which the panel says. These choices never change
the page sizes in points. A page whose canvas was made larger or smaller (by the
canvas handles or Image > Canvas size) goes back at its new size, 2 px a point, and
the Save dialog says that size under Page. JPEG and WebP show the real size of the file at the quality chosen,
and can fit under a size as well; the other kinds show their real size.

**[WEB] Crash recovery:** the current document autosaves to IndexedDB in the
user's own browser every few seconds while it has unsaved changes, and is
offered for restore on the next visit. This is recovery, not saving. It stays in
the browser. A save does not clear it, because a download can fail without the
page hearing of it. The copy goes when the
page is closed with nothing unsaved, when another document replaces it, when the
user discards it, or seven days after it was made. Help has an action that
removes everything kept in the browser (copies, signatures, recent colors). A copy
that was restored stays until there is a new one. When the browser has no room for a
copy, opening or placing a file says so and asks first. What was drawn while a file was
being read is asked about before the file takes its place. A
signature is kept only when the user turns that on. The page title is the app
name and the unsaved mark, never the file name.

**Unsaved-changes guard:** `beforeunload` prompts if there are changes since the
last save that kept everything. That is the project; a PNG, a TIFF or (with no clear
parts) a BMP at full size of a picture without editable text; or for an opened PDF the
PDF at 100% that lost no edges. Any other file is a copy: the header then says "Copy
saved" in place of "Not saved", and the app says what the copy does not keep (editable text, for one) when
another document is about to replace this one. The words of
the browser's own question cannot be chosen.

## 12. Keyboard

Use the reference's shortcuts (`reference/itspaint/App/MainMenuBuilder.swift`)
with `Mod` in place of ⌘, **except** where the browser reserves the key:

| Reference | Problem in a browser | Web binding |
|---|---|---|
| ⌘N New | reserved (new window) | menu and button only. `Alt+N` if every browser allows it |
| ⌘W Close | reserved | not applicable (there is one document per tab) |
| ⌘T Fonts | reserved (new tab) | font control in the text options |
| ⌘R Image Size | reload | `Mod+Alt+R`; keep `Mod+R` only if `preventDefault` works in all three browsers |
| ⌘Q, ⌘H, ⌘M | OS-level | not applicable |
| ⌃⌥⌘V / ⌃⌥⌘4 (global hotkeys) | impossible on the web | dropped |

Write a Playwright test that fires every shortcut in all three browsers and
asserts that its command ran. Any shortcut that fails anywhere gets remapped and
listed in `docs/PARITY.md`.

Single-letter tool keys fire only when focus is not in a text input.

## 13. Features dropped or changed for the web [WEB]

| Reference feature | Web |
|---|---|
| Global hotkeys, screenshot-folder watcher, macOS Services, Shortcuts intents | dropped |
| `New from Screenshot` via `screencapture` | **Capture Screen…** using `getDisplayMedia` to grab a single frame. The user picks a screen, window or tab. Late milestone, optional. |
| Save in place, autosave to file | download-only (hard rule), plus browser-local crash recovery |
| System colour panel / Fonts panel | in-app picker and font control |
| HEIC export | dropped |
| Print | `Mod+P` prints just the canvas image through a print stylesheet |
| Multiple windows | one document per browser tab |

## 14. Platforms

- Desktop Chrome/Edge, Safari and Firefox: the current and previous major
  versions. All three must pass the E2E suite.
- Installable as a PWA and fully usable offline after the first load.
- Touch and pen should work through pointer events (an iPad with a pencil is a
  bonus), but touch-first UI is out of scope for v1.
- Accessibility: every control keyboard-reachable with a visible focus ring,
  labelled for screen readers, with contrast at WCAG AA.
