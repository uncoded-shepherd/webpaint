# Testing

Modelled on the reference project's protocol (`reference/itspaint/docs/TESTING.md`,
which is worth reading in full). The short version: **most coverage lives in
the engine suite, which runs in Node in milliseconds.**

## Suites

| Suite | Tool | Where | Covers |
|---|---|---|---|
| Engine | Vitest (Node) | `packages/engine/test` | pixels, tools, selection, undo, text layout, transforms, ink extraction, background removal |
| Throughput | Vitest, run alone (`pnpm test:bench`) | `packages/engine/bench` | budgets in ARCHITECTURE §11; CI also measures the previous commit on the same machine and fails when anything is over 25% slower |
| Rules | Vitest (Node) | `scripts/*.test.ts` | plants a violation of each hard rule and checks that lint catches it; builds the app and searches what ships |
| Codecs | Vitest (browser mode, Chromium) + Playwright | `packages/codecs/test` | encode/decode round trips, the capability probe, `.webpaint`, PDF |
| App unit | Vitest (jsdom) | `apps/web/test` | commands table, store, input mapping, coordinate maths |
| End to end | Playwright: Chromium, WebKit, Firefox | `apps/web/e2e` | real input, real canvas, downloads, clipboard, shortcuts, offline, accessibility |
| Accessibility | axe with Playwright | `apps/web/e2e/a11y.spec.ts` (dialogs in `polish.spec.ts`) | every screen, menu and tool on a desktop and a phone, light and dark, has names and contrast; reduced motion; the keyboard alone |
| Offline | Playwright: Chromium, WebKit, Firefox | `apps/web/e2e/offline.spec.ts`, own configuration in `e2e/offline/` | two production builds in the real server, which is stopped, swapped and broken: offline use, updates, new headers alone, two versions in two tabs, plain HTTP, the way out |
| Server | `go test` | `server/` | everything in SERVER_AND_DEPLOY §2 |
| Deploy | `deploy/verify.sh` + Playwright smoke | release pipeline | identical files and headers on the container and the CDN |

## Porting the reference tests

- The reference has **377 engine tests** in
  `reference/itspaint/Packages/PaintKit/Tests/PaintKitTests/`. Port each `@Test`
  to a Vitest `test` with the **same name and the same assertions**, keeping the
  original's failure messages.
- Tests that depend on Apple-only frameworks (CoreGraphics, ImageIO, CoreText)
  get re-expressed against the web codec or measurer. Note the change in a
  comment, but keep the behaviour being tested identical.
- Tests that don't apply on the web (macOS-specific encoders, AppKit) are listed
  in `docs/PARITY.md` under "not ported", one line each with the reason.
- The 253 app tests (`reference/itspaint/AppTests/`) are AppKit-bound. Read them
  for the behaviour they pin down (menus answerable, paste growth, drag-out
  guards, selection bar, header geometry), and cover that behaviour in app-unit
  or E2E tests.

## The rule: assert pixels, not screenshots

```ts
expect(engine.canvas.pixelAt(8, 8)).toEqual(hex('FF0000'));
```

Where an exact pixel is too brittle, assert a property instead (a uniform block,
nothing outside the nib, alpha preserved). Each assertion that could plausibly
fail carries a message saying what failing *means*.

In E2E, test builds expose a read-only hook, `window.__webpaintTest`
(`pixelAt`, `size`, `undoDepth`, `revision`). It is compiled out of production
(`import.meta.env.MODE === 'test'`), and a build test asserts that it is absent
from `dist/`. Use screenshot comparisons only for chrome layout (rail, options
panel, dialogs), with a tolerance, in Chromium only.

## What every tool needs (minimum four tests)

1. It marks the right pixels, and only those, where it has an extent.
2. Undo restores exactly the prior pixels (`expect(canvas).toEqual(before)`).
3. It is exactly one undo step, with the right name.
4. Degenerate input does nothing (a zero-size drag, a single click where a drag is
   needed, an empty string, fewer than 3 polygon corners).

Plus, where it applies: honours the selection, right-button swaps colours,
`Escape` leaves no trace, and the result is deterministic with the seeded RNG.

## Hard-rule tests (must exist by the end of M2 and never be deleted)

- **No network:** every E2E test imports `test` from `apps/web/e2e/fixtures.ts`, and so runs with a Playwright `page.on('request')`
  listener that fails the test on any request that isn't a same-origin GET for
  a file in the build manifest.
- **Saves download:** Save and every Export format produce a Playwright
  `download` event with the right filename and a valid file, and **no request**.
- **No FS writes:** the lint rule, plus a test that greps `dist/` for
  `showSaveFilePicker` and `createWritable`.
- **Test hook absent from production builds.**
- **Server:** the method, traversal and banned-API tests.

## Cross-browser specifics to test explicitly

- Clipboard paste of an image in each browser (Safari requires a user gesture).
- `Mod+=`, `Mod+-` and `Mod+0` must not trigger browser page zoom.
- The keyboard shortcut matrix: every command shortcut in every browser.
- WebP encode capability (Safari may silently return PNG).
- IME composition in text boxes.
- `devicePixelRatio` 1 and 2 rendering (Playwright `deviceScaleFactor`).
- Pointer capture when the pointer leaves the window mid-stroke.

## Before opening a pull request

`pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e` and
`go test ./...` all pass, and PARITY.md is updated for anything newly covered.
