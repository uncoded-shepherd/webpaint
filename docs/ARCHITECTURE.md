# Architecture

## 1. The one structural rule

```
apps/web  ──▶  packages/codecs  ──▶  packages/engine
   └──────────────────────────────▶  packages/engine
```

`packages/engine` is pure TypeScript: no DOM, no `window`, no `document`, no
canvas, no UI framework and no dependencies. It runs in Node and in a Web Worker.
Arrows never point the other way. A lint rule (`no-restricted-globals` plus an
import boundary check) enforces this in CI.

This is the reference app's rule (PaintKit vs App), and it is what lets the
agent and CI run thousands of pixel-exact tests in seconds without a browser.

## 2. Repository layout

```
packages/engine/src/
  pixels/     rgba.ts (premultiplied RGBA8 ops), geometry.ts (PixelPoint/Rect),
              bitmap.ts, brush.ts, raster.ts (lines, curves, ellipses, polygons,
              spray, scanline flood fill), sweep.ts (the coverage of
              a tip moved along a line)
  colour/     paintColour.ts (sRGB double, hex, HSB), palette.ts (28 swatches)
  tools/      toolKind.ts, toolSettings.ts (all clamps), paintEngine.ts (the
              gesture state machine), strokePath.ts (smooths the samples),
              coverageStroke.ts, selection.ts, selectionMask.ts,
              floatingSelection.ts
  text/       textModel.ts (retained objects, style runs, stable ids), layout.ts
              (line breaking via an injected measurer), see §7
  undo/       rectPatch.ts, undoStack.ts (bounded by bytes)
  image/      transform.ts (flip, rotate, scale, resize, trim), inkExtractor.ts,
              backgroundRemoval.ts, pixelate.ts, spotlight.ts
  index.ts
packages/engine/test/          ported reference tests + new ones (Vitest, Node)

packages/codecs/src/
  raster.ts      decode any image to an engine Bitmap; encode PNG/JPEG/WebP
  avif.ts gif.ts tiff.ts bmp.ts ico.ts
  pdf.ts         pdf.js import (rasterise), pdf-lib export (write page back)
  document.ts    .webpaint zip read/write (fflate)
  capabilities.ts  probe which formats this browser can actually encode

apps/web/src/
  main.tsx, App.tsx
  canvas/     CanvasView (viewport canvas + overlay canvas), input.ts (pointer,
              keyboard, wheel, pinch → engine calls), render.ts (blit the dirty rect,
              nearest-neighbour above 100%), overlays.ts (marching ants,
              footprint ring, handles, grid)
  chrome/     MenuBar, ToolRail, ToolOptions, ColourPicker, Palette, StatusBar,
              dialogs (ImageSize, Save, Signature, Rotate)
  text/       TextEditor (hidden textarea + caret/selection painter), see §7
  state/      store.ts (tiny observable over the engine; useSyncExternalStore)
  commands/   commands.ts: every command (id, label, shortcut, isEnabled, run).
              The menu bar, context menu and keyboard all read this one table
  io/         download.ts (the ONLY save path), open.ts, clipboard.ts,
              recovery.ts (IndexedDB), signatures.ts (IndexedDB)
  workers/    heavy.worker.ts (fill, background removal, big transforms,
              encode), engineProxy.ts
  pwa/        service worker (precache only, no runtime fetching), manifest
apps/web/e2e/  Playwright tests

server/        Go static server (see SERVER_AND_DEPLOY.md)
deploy/        headers.json (single source of truth), generators for
               Cloudflare _headers and the CloudFront policy
```

## 3. Pixel format

- The engine stores **premultiplied sRGB RGBA8** in a `Uint8ClampedArray`, with
  row stride `width * 4`, exactly like the reference's `RGBA8`. Keeping the
  reference's format means ported tests compare the same byte values. Port its
  rounding (`+127` style) exactly. That rounding is what stops long blend chains
  drifting darker.
- The browser's `ImageData` is **straight (unpremultiplied)** alpha. Convert
  only at the display and codec boundary (`toImageData(bitmap, rect)` and
  `fromImageData`), and only for the dirty rect. Write tests for the round trip,
  including alpha 0 and alpha 1.
- Read and write whole pixels through a `Uint32Array` view where it helps hot
  loops. Watch endianness (in practice everything is little-endian, but assert it
  at startup).

## 4. Data flow

One direction, one currency: **every mutating engine call returns the dirty
rect it touched** (or `null` for no change).

```
PointerEvent ─▶ input.ts (map client → canvas integer coords at current zoom)
                 └─▶ engine.beginStroke / continueStroke / endStroke ─▶ dirty rect
                       ├─▶ store.noteChange(dirty): revision++, mark unsaved
                       ├─▶ undo capture scoped to dirty
                       └─▶ render.invalidate(dirty): requestAnimationFrame-batched
                                                    blit of only that rect
```

- Pointer events use `setPointerCapture`. Coalesced events
  (`getCoalescedEvents`) give smooth strokes at high input rates.
- Rendering: an **image canvas** the size of the document holds the converted
  pixels, and only dirty rects are updated with `putImageData`. A **viewport
  canvas** the size of the window draws the visible part of the image canvas
  with `imageSmoothingEnabled = false` above 100%, plus the checkerboard.
  A separate **overlay canvas** draws the ants, ring, handles and grid in screen
  space, so overlays never touch document pixels. Size the viewport canvas by
  `devicePixelRatio`.
- The React chrome subscribes to the store and **never** re-renders on pointer
  moves. Keep pointer state outside React.

## 5. The gesture state machine

Port `PaintEngine` from the reference as a discriminated union:

| Gesture | Tools | Commits |
|---|---|---|
| `coverage` | pencil, brush, eraser, highlighter, clone, soften | recomposites from the pre-stroke snapshot through a coverage buffer; one undo step per stroke |
| `spray` | spray can | continuously; one undo step per stroke |
| `shape` | shape tool, pixelate, spotlight | preview rolled back and redrawn each move |
| `bend` | curve, second step | preview from the chord's snapshot |
| `region` | select rect/ellipse | marquee only |
| `lasso` | select lasso | points → mask |
| `moveFloating` / `resizeFloating` | any tool over floating content | |

Text, the step badge and multi-step shapes (polygon, curve) are driven as in the
reference (`pendingCurve`, `pendingPolygon`, `commitPendingShape()`).

**Spray while holding still** needs a timer. Run it from `requestAnimationFrame`
in the UI layer, calling `engine.continueStroke` with the same point. The engine
stays timer-free and deterministic.

## 6. Undo

- `UndoStack` holds `{ name, before: PixelPatch, after: PixelPatch, swap?,
  textBefore?, textAfter? }`, scoped to the dirty rect.
- **Bounded by bytes**: 12 canvases' worth, held between 32 MB and 256 MB as in
  the reference, with a running byte total. Never recompute it per record. The
  newest step is always kept, whatever it weighs.
- A canvas size change is a step like any other. It holds **one** whole canvas,
  the one on the other side of the step, which undo and redo trade for the live
  one. That canvas counts towards the budget.
- Undo and redo are `Mod+Z` / `Mod+Shift+Z` (also `Ctrl+Y` on Windows).
  The eyedropper and selection changes never enter undo.

## 7. Text (highest-risk area: spike it first, see PLAN M5)

Do **not** edit text in a `contenteditable` and then try to reproduce its layout
on the canvas. The two layouts drift apart, and the committed text then wraps
differently from what the user typed.

Use one layout engine for everything:

- `engine/text/layout.ts` breaks style runs into lines using an **injected
  measurer** `(text, font) => advanceWidth`. In tests, a deterministic fake
  measurer. In the browser, `OffscreenCanvasRenderingContext2D.measureText`
  with a cache.
- The **same layout output** drives the live preview while editing, caret and
  selection geometry, hit-testing, and the final raster (`fillText` per
  positioned run, then composited into the bitmap at the box origin).
- Input goes through a **hidden, focused `<textarea>`** positioned at the caret,
  so the OS IME, dead keys, emoji picker, spellcheck-off and accessibility all
  work. Handle `compositionstart/update/end` and show the composition underline.
- Editing operations: insert, delete, selection by mouse and keyboard (word and
  line motions), cut/copy/paste of plain text, per-range style changes, and
  undo of character edits inside the session. The session then lands as one
  document undo step.
- Retained text objects live in `textModel.ts` with stable ids, as in the
  reference's `document.json` version 2.
- Fonts must be **loaded** before measuring (`document.fonts.load`). Measure only
  after `document.fonts.ready`, or wrapping will change after load.

Measured for M5 in Chromium 161, WebKit 27.2 and Firefox 162, with the four
bundled fonts:

- Text drawn on an `OffscreenCanvas` is byte-identical at device pixel ratio 1
  and 2, and zoom never reaches it. So the text on screen while editing **is** the
  committed raster, drawn by the engine at canvas resolution. Only the caret,
  the selection and the box's frame are drawn on top.
- With `textRendering = 'geometricPrecision'`, widths scale with the size: over
  lines of 1,500 to 2,700 px the error is under 0.7 px in Chromium (11 to 25 px
  without it), 0.1 in WebKit and 1.9 in Firefox.
- The width of a line agrees between the browsers to 0.02%, except Source Serif 4
  in WebKit, 0.18% wider: WebKit does not kern across a space.
- Kerning across spaces moves a word by up to 3.6 px on a 72 px line, so whole
  pieces of a line are measured and drawn, never single words.
- Every browser rounds the font's ascent and descent to whole pixels.

## 8. Workers

Heavy operations (flood fill and Instant Alpha on large canvases, remove
background, rotate/scale, encoding) run in `heavy.worker.ts` when the canvas is
over about 4 MP, and inline otherwise. Transfer `ArrayBuffer`s; don't copy them.
The engine is the same module in both places. Show a progress state for
anything over 150 ms.

Files are read in a worker of their own (`io/codecs.ts`), and what the app writes comes
from two others, so a file that hangs its reader does not stop the copy of unsaved work.
That copy is written, with the stroke that is being drawn, before any file is handed to
the reader: a hostile file can still end the whole tab.

What a PDF can make pdf.js do, and the bound of each loop: [PDF_LIMITS.md](PDF_LIMITS.md).
Read it again when pdf.js is updated.

## 9. Commands

Every user-facing action is one entry in `commands.ts`:
`{ id, label, shortcut, group, isEnabled(state), run(ctx) }`. The menu bar,
context menu, keyboard handler and E2E shortcut test all read this table. A
command with no working `run` fails a unit test (the reference's "every menu item
is answerable" rule).

## 10. I/O boundary (hard rules live here)

- `io/download.ts` is the **only** module allowed to emit files: it takes a
  `Blob` and a filename and triggers a download through an `<a download>` with a
  revoked object URL. A lint rule bans `showSaveFilePicker`, `FileSystemWritableFileStream`,
  `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource` and `navigator.sendBeacon`
  everywhere in `apps/` and `packages/`, with two exceptions, for the name `fetch` only:
  - `packages/codecs/src/pdfAssets.ts`, because pdf.js asks for its bundled fonts and
    tables through a method of that name. The file maps a closed list of names to our
    own files, same origin only, and refuses all else.
  - `apps/web/src/pwa/sw.ts`, because a service worker without a kept copy has to hand
    the request on. It hands on the browser's own GET request, unchanged and to our own
    origin only. What it fetches of its own accord is the build's list, each file with
    its hash, and no message, query or document can add to that list.
- `io/open.ts` reads only `File` objects the user handed over (picker, drop,
  paste).
- IndexedDB holds only crash-recovery state and saved signatures, in the user's
  browser.
- The service worker keeps the build's own files and answers for those only (§12).

## 11. Performance budgets (enforced by tests, modelled on the reference's throughput guards)

On a 4K (3840×2160) canvas, on CI hardware:

| Operation | Budget |
|---|---|
| Brush stamp + dirty blit | < 2 ms |
| Pointer move to pixels on screen | < 16 ms (one frame) |
| Flood fill, full canvas | < 150 ms (worker) |
| Remove background | < 400 ms (worker) |
| PNG encode for save | < 1.5 s |

Benchmarks run in Vitest in Node (engine) and through a Playwright trace
(end-to-end). Regressions over 25% fail CI.

## 12. Offline use

`apps/web/src/pwa/`. The build step (`build/plugin.ts`) writes `sw.js`, the manifest
and the icons. `sw.js` holds the list of every other file in the build with its
SHA-256, so a file that changes on its way to the browser is not kept.

- **Two parts.** The core (page, code, text fonts, icons, about 3 MB) comes when the
  worker is installed, all or nothing. The rest (AVIF, the parts of pdf.js, about 8 MB)
  comes in steps after that, starting a second after the page has loaded. Where the
  browser reports a data saver or a cellular line, the rest waits for a click. Only
  Chromium reports either.
  The rest is fetched one file at a time. A file whose connection breaks is not kept
  in part, and is tried again after 15 seconds, then ever later, then on the next visit.
- **What it answers for:** the app's own address and the files in the list. Everything
  else (`/healthz`, `/index.html`, an unknown path, another origin) goes to the network
  as if there were no worker, and offline that is an error, never the app's page.
- **When kept files are missing** the request goes to the network. The page is taken
  from the cache only while the whole core is there, or it could ask a newer server
  for scripts that are gone. The next visit fills the gaps.
- **Updates.** The browser compares `sw.js` with the server's when the page is opened,
  and the page has it do so again every hour and when the person comes back to the tab
  (once a minute at most). That loads one of the app's own files, and tells the server
  nothing. The new worker takes unchanged files from the older cache and then waits.
  It takes over by itself once all its files are there and no open page has unsaved work
  (such a page holds a lock that says so). A page that is open keeps its own version
  until it is loaded again: "Reload to update" in the status bar does that, and with
  unsaved work there is no button. Only a page with nothing on it, in a tab
  nobody is looking at, is reloaded without asking.
  A new version that does not get in place, for a full disk or a broken file, changes
  nothing. The app tries again soon, and the second time the status bar says so: "Update
  failed: try again".
- **New headers.** Kept files keep the headers they came with, and `/assets/` is kept for a
  year. So the hash of `deploy/headers.json` is a folder in the address of every
  asset, and the second half of the build's name: a change of headers alone is a new
  version, with new addresses, and nothing is copied from a cache with other headers.
  Files are fetched past the browser's own cache for the same reason. A header changed
  only at a proxy or a host, without a new build, does not reach people who have the app.
- **Two versions at once.** Each build has a cache of its own, and each open page holds
  a lock with its build's name. A cache is deleted when its lock is
  free and no page is still loading, so an older
  tab can still load its later files from it after the server has dropped them.
- **The page and the worker know their build** by a hash over all the files, and one of
  the headers, which the build step writes into both.
- **Over plain HTTP** (except on localhost) browsers have no service workers. The app
  is the same without them. About then says what works and what an https address would
  add; behind a proxy with HTTPS it says nothing of it.
- **The way out:** `OFFLINE=off pnpm build` gives the same app with an `sw.js` that
  deletes the caches and the worker of everybody who has them, and a page that installs
  none. Taking `sw.js` away is not enough: on a 404 a browser keeps the worker it has.
- Only production builds register the worker. `pnpm dev` and the test builds do not.
