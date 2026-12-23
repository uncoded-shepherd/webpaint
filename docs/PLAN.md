# Build plan

The plan the app was built from, kept as a record. M0 to M8 are built; what works, and
the test behind it, is in `docs/PARITY.md`. Of M9 the release pipeline is written, but no
release has been tagged yet.

Work the milestones in order. Each one ends with its acceptance criteria green in
CI across Chromium, WebKit and Firefox, plus a commit. Don't start a milestone
while the previous one is red. Update `docs/PARITY.md` as behaviours gain tests.

Throughput note: code generation is not the constraint here. **Verification is.**
Every milestone states how it is proven, and the later milestones need a person to
use the app and judge the feel. Raise those checkpoints as explicit questions
rather than guessing.

---

## M0: Scaffold and guard rails

- pnpm workspace with `packages/engine`, `packages/codecs`, `apps/web` and `server/`.
  Strict TS, ESLint and Prettier.
- Lint rules: the engine imports no DOM; no network APIs anywhere; no
  `showSaveFilePicker` / `FileSystemWritableFileStream`; no inline scripts.
- Vitest, Playwright (3 browsers) and `go test` wired into CI (`ci.yml`) on every
  push and PR.
- `deploy/headers.json`, plus the generator for `_headers` and the CloudFront policy.
- The Go server skeleton with all server tests from SERVER_AND_DEPLOY §2, serving
  a placeholder page. The Dockerfile builds, and the image runs read-only.
- Clone the reference into `reference/` (gitignored). Create `docs/PARITY.md`
  from SPEC.md as an unticked checklist.

**Done when:** CI is green; `docker run --read-only` serves the placeholder with
every header; the lint rules demonstrably fail on a planted violation (test that,
then remove the plant).

## M1: Engine core (port, test-first)

Port in this order, **tests first** from `reference/.../PaintKitTests/`:
`RGBA8` (premultiplied, exact rounding) → geometry → `Bitmap` → `Brush` →
`Raster` (Bresenham line, curves, ellipses, polygons, spray, iterative scanline
flood fill) → `PaintColour` / `Palette` → `RectPatch` / `UndoStack` →
`ToolSettings` (every clamp) → `PaintEngine` for pencil, brush (4 tips including
spray), eraser and fill → eyedropper.

**Done when:** every ported test for these areas passes in Node and the engine
throughput budgets pass. No UI yet.

## M2: Canvas, view and first usable build

- Image, viewport and overlay canvases; dirty-rect blits; premultiplied ↔
  straight conversion at the boundary.
- Pointer input with capture and coalesced events; right-button Colour 2;
  `Alt`-eyedropper; the spray hold-still timer.
- Zoom ramp, pointer-anchored zoom on pinch and `Mod`-scroll, `Mod+0` / `Mod+9`,
  Space-to-pan, pixel grid, footprint ring.
- Tool rail (left/bottom), colour pair and palette, minimal options panel,
  status bar, menu bar driven by `commands.ts`.
- Open (picker, drop, paste) for PNG/JPEG/WebP/GIF; **Save → download**
  `.webpaint`; Export PNG/JPEG → download.
- Undo/redo wired to the menu and keys.

**Done when:** a person can open a screenshot, draw on it with every M1 tool,
undo, and download a PNG, in all three browsers. E2E tests prove each step. The
download assertion and the no-network assertion are in the suite from here on.
**Checkpoint: ask the user to try it.**

## M3: Shapes, highlighter, badges, effects

All 15 shapes (parametric generator, dash styles, fill modes, Edges
antialiased/hard, `Shift` constraints, pending curve and polygon), highlighter
(coverage buffer, 4px floor and size hand-back), step badge, pixelate, spotlight,
clone and soften.

**Done when:** all ported tests for these pass, and each tool has the four
required tests (TESTING.md). **Checkpoint: user feel-test of brush, spray,
highlighter and shapes.**

## M4: Selection and floating content

Rectangle, ellipse, lasso and Instant Alpha (add/subtract, Make transparent);
mask-following marching ants; lift by dragging inside the marquee; floating
move, nudge, resize from the original pixels, land and discard; cut, copy,
paste, paste-and-fit, delete, select all, deselect, invert selection, crop
(including lasso crop to shape), trim borders, snap to grid. Clipboard read and
write.

**Done when:** ported selection, floating, lasso-crop-trim and clone tests pass,
and E2E tests cover paste from the OS clipboard in each browser (using the
browsers' permission handling in Playwright).

## M5: Text (highest risk, so spike first)

1. **Spike (time-boxed):** the layout engine with an injected measurer, plus a
   hidden-textarea editor for a single style run. Prove that the preview, caret and
   final raster wrap identically, and that IME composition works in all three
   browsers (Playwright's `insertText` and composition events, plus a manual check
   with a CJK input method). **Checkpoint: show the user before building the rest.**
2. Then the full set: mixed style runs, the font control (bundled fonts, system
   stacks, Local Font Access opt-in), reopen and edit, resize/rewrap, move,
   `Mod+Enter` / `Escape` semantics, baking on raster edits, undo restoring the
   editable original, and text objects in `.webpaint`.

**Done when:** the ported `RetainedTextTests` and `TextRendererTests` behaviours
pass (adapted to the injected measurer) and E2E text tests pass in all three
browsers.

## M6: Image commands, background removal, signature

Flip, rotate, invert (honours the selection), clear, image size (clears undo),
remove background (four-corner seed, declines on flat images; port it exactly),
the 33,554,432-pixel limit, signature pad and import, `InkExtractor` (port it
exactly, with its tests), saved signatures in IndexedDB, and floating signature
placement rules. Heavy operations move to the worker above 4 MP.

**Done when:** the ported tests pass, and worker and inline paths produce
byte-identical results (tested).

## M7: Files, formats and PDF

The capability probe; every export format in SPEC §11 (WebP only if it truly
encodes; AVIF via jSquash; GIF; TIFF; BMP; ICO square fitting); JPEG/BMP
flattening onto Colour 2; the export dialog with scale and quality; `.webpaint`
read/write with the reference's field meanings; PDF open (pdf.js at 144 dpi,
eval off) and save (pdf-lib, untouched pages copied through, page control,
undo cleared on page change); crash recovery in IndexedDB; the `beforeunload`
guard; print.

**Done when:** a round-trip test per format passes (encode, decode, compare pixels
within the format's tolerance), the ported `CodecTests` and `PDFCodecTests`
behaviours pass, and a multi-page PDF E2E test signs page 2 and confirms that pages 1 and 3
come out byte-identical in content streams.

## M8: Polish, accessibility, PWA

Keyboard shortcut matrix test across browsers (remap failures and record them in
PARITY.md); context menu; colour popover with recent colours and hex;
`EyeDropper` API; Web Share; optional Capture Screen (`getDisplayMedia`, one
frame); light and dark themes; reduced motion; full keyboard navigation and
screen-reader labels (axe-core scan in E2E with zero violations); PWA manifest
and precaching service worker (works offline; test it with Playwright offline
mode); icons and branding for the new name.

**Done when:** PARITY.md is fully ticked or each unticked item is explicitly
marked as deferred with a reason; the axe scan is clean; the offline test passes;
the performance budgets hold. **Checkpoint: full user acceptance pass.**

## M9: Release, both paths

Implement `release.yml` exactly as in SERVER_AND_DEPLOY §4: build once; a
multi-arch signed image with SBOM and scan; CDN preview deploys (Cloudflare Pages
and/or S3 + CloudFront, per repo variables); `deploy/verify.sh` against both;
promote; a GitHub Release with the artifacts; `deploy/ROLLBACK.md`;
`deploy/k8s/` sample manifests; `THIRD_PARTY_NOTICES.md` (including the
ItsPaint MIT notice and every runtime dependency's license).

**Done when:** a release candidate tag (`v0.1.0-rc.1`) goes through the whole
pipeline, and both deployments pass verify.sh with identical file hashes and
headers.
