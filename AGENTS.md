# AGENTS.md

Working codename: **webpaint** (a placeholder; rename everywhere before launch, and
never ship under the name "ItsPaint", which belongs to the original project).

## What this is

A browser-based raster paint and screenshot-markup tool. It is a TypeScript
rewrite of the macOS app **ItsPaint** (MIT,
https://github.com/joshlin2201/itspaint), keeping its tools, behaviour and design
rules. The engine and its tests are ported from ItsPaint's code, so its MIT notice
must stay in `THIRD_PARTY_NOTICES.md`. The app runs entirely in the user's
browser. The server only serves static files.

Read these before writing code, in this order:

1. `docs/SPEC.md`: what to build, tool by tool
2. `docs/ARCHITECTURE.md`: how it is structured, and the rules that hold it together
3. `docs/PLAN.md`: milestones and acceptance criteria. Work them in order.
4. `docs/TESTING.md`: how every change is proven
5. `docs/SERVER_AND_DEPLOY.md`: the Go static server and Docker image
6. `docs/DECISIONS.md`: defaults already chosen, and what is out of scope

## The reference implementation

Clone the original once, read-only, pinned to the commit this spec was written
against:

```bash
git clone https://github.com/joshlin2201/itspaint reference/itspaint
git -C reference/itspaint checkout 28cd7dd
```

`reference/` is in `.gitignore` and is never shipped. When this spec and the
reference disagree about how a tool behaves, **the reference wins** unless
`docs/SPEC.md` marks the difference as a deliberate web change. The most useful
files:

- `reference/itspaint/docs/FEATURES.md`: behaviour of every tool
- `reference/itspaint/docs/ARCHITECTURE.md`, `PHILOSOPHY.md`, `TESTING.md`
- `reference/itspaint/Packages/PaintKit/Sources/PaintKit/`: the engine
  (Swift, about 8,150 lines). Port algorithms from here.
- `reference/itspaint/Packages/PaintKit/Tests/PaintKitTests/`: 377 engine tests.
  Port these.

Copying code or tests from the reference is allowed by its MIT license. Keep its
copyright notice in `THIRD_PARTY_NOTICES.md`. Do **not** copy its name, icon, logo,
screenshots or marketing copy.

## Hard rules (never break these)

1. **No network from the app.** No fetch/XHR/WebSocket/beacon to any host other
   than loading the app's own static assets. No analytics, telemetry, fonts from a
   CDN or error reporting. No update checks with anyone else's server: the app may
   only have the browser look at its own address for a newer version of its own
   files (`docs/ARCHITECTURE.md`, "Updates"), and that request says nothing about
   the user or the picture. One outside address may stand in the app, the one of its
   own code in Help, About (`SOURCE_CODE` in `apps/web/src/brand.ts`), and only as a
   link: nothing goes there until a person clicks it. The CSP in `docs/SERVER_AND_DEPLOY.md` enforces this.
   Never loosen it.
2. **Every save is a browser download.** Save, of every kind, and Copy-to-file
   produce a `Blob` and trigger a download to the user's machine. Do not
   use the File System Access API to write files, and never send a file to the server.
3. **The server is read-only.** It serves only files embedded in its binary at
   build time. GET and HEAD only, with no uploads, no write endpoints, no directory
   listing and no access to the container's filesystem. The container runs with a
   read-only root filesystem and no volumes.
4. **The engine stays pure.** `packages/engine` imports no DOM, no browser APIs
   and no UI code. It runs in Node, and its tests run in Node.
5. **Integer pixels end to end.** Canvas coordinates are integers. The pixel the
   user clicked is the pixel that changes, at any zoom.
6. **Every mutating engine call returns the dirty rect it touched,** and it is the
   smallest honest rect. That rect scopes both redraw and undo capture.
7. **Escape abandons whatever is in flight**, leaving no undo step for anything
   that had not committed. The one exception is typed text: one undo brings it back.
8. **Release both paths from one build:** the Docker image (Go server) and the
   CDN bundle serve byte-identical files with identical headers, as checked by
   `deploy/verify.sh`. Headers live only in `deploy/headers.json`.
9. **No new runtime dependencies** beyond those listed in `docs/DECISIONS.md`
   without saying why in the pull request. Prefer writing 200 lines over adding a
   package.

## Stack

TypeScript (strict), pnpm workspaces, Vite, React 19 for the chrome only,
Vitest for engine and unit tests, Playwright (Chromium, WebKit, Firefox) for
end-to-end tests, Go 1.25+ for the static server.

```
packages/engine/    pure TS paint engine (no DOM)
packages/codecs/    image/PDF/document encode and decode (browser APIs + WASM)
apps/web/           the UI: canvas view, chrome, input, workers, PWA
server/             Go static server with embedded dist/
```

## Commands

```bash
pnpm install
pnpm test            # engine + unit tests (Vitest). Run constantly.
pnpm test:e2e        # Playwright, all three browsers
pnpm dev             # Vite dev server
pnpm build           # production build into apps/web/dist
pnpm lint && pnpm typecheck
cd server && go test ./... && go vet ./...
docker build -t webpaint . && docker run --rm --read-only -p 8080:8080 webpaint
```

## How to work

- Work milestone by milestone from `docs/PLAN.md`. A milestone is done only
  when its acceptance criteria pass in CI, in all three browsers.
- Port engine tests **before** the engine code they cover, then make them pass.
- Assert pixels, not screenshots (see `docs/TESTING.md`).
- Every new tool needs, at minimum: a test that it marks the right pixels and only
  those, a test that undo restores exactly the prior pixels, one named undo step,
  and a test that degenerate input does nothing.
- Keep a running `docs/PARITY.md` checklist of every behaviour in `SPEC.md`, ticked
  only when a test covers it.
- Commit at each green milestone step with a message that says what changed and why.
