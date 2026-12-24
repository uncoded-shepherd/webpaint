# Decisions

What was decided, and why.

## Product

| Decision | Choice | Why |
|---|---|---|
| Name | `webpaint`. It is final | The original's name is not ours to use. |
| Scope | Feature parity with ItsPaint 0.25.0 (commit `28cd7dd`), minus the [WEB] drops in SPEC §13 | |
| Saving | **Download only.** No File System Access writes | Nothing is written anywhere but the user's machine, via the browser's download. |
| Server | **Read-only static files.** No uploads, no APIs, no storage | The container's disk is never reachable through the app. |
| Release | **Both** a Docker image (Go server) and a CDN bundle (Cloudflare Pages and/or S3 + CloudFront) from one build | Hosting it yourself and hosting it on a CDN give the same app. |
| Browsers | Current and previous major versions of Chrome/Edge, Safari and Firefox, desktop | |
| Mobile | Works through pointer events; no touch-first UI in v1 | |
| Accounts, cloud, telemetry | Never | The original's privacy promise, kept. |

## Technical

| Decision | Choice | Why |
|---|---|---|
| Language | TypeScript, strict | The browser's native language; no WASM boundary on the hot path; best agent reliability. |
| Engine | Pure TS, premultiplied RGBA8 like the reference | Ported tests compare identical bytes. |
| UI framework | React 19 | The most widely known. The chrome is about 20% of the app, so the choice barely matters. |
| State | A small observable store + `useSyncExternalStore` | No state library needed. |
| Build | Vite, pnpm workspaces | |
| Tests | Vitest, Playwright (3 browsers), `go test` | |
| Server | Go 1.25+, stdlib only, `embed.FS`, `FROM scratch` runtime as numeric non-root UID 65532 | One small binary; minimal attack surface. |
| Base images | Debian/Ubuntu-based (glibc, not musl/Alpine) build stages; a `FROM scratch` runtime with no shell; nothing from Google or Microsoft registries (the official `golang` images are allowed) | Few suppliers to trust, and nothing in the running image to patch. |
| Text | Own layout engine + hidden textarea input | Guarantees the edited and committed text wrap identically (ARCHITECTURE §7). |
| Hot paths | TS first. A WASM module (Rust or TinyGo) only if a profile proves it necessary | |
| PDF export size | No new dependency: JPEG from the browser's own encoder (`OffscreenCanvas.convertToBlob`), lossless, gray and 1-bit pictures with fflate, all written by pdf-lib in the codec worker | A size is only shown once that file has been written whole, so the number is the file's own. The browser's JPEG differs a little between engines, so sizes do too. A gray JPEG keeps three channels, as the canvas writes them. |

## Allowed runtime dependencies

Anything not on this list needs a justification in its PR.

| Package | Purpose | License |
|---|---|---|
| `react`, `react-dom` | chrome | MIT |
| `fflate` | `.webpaint` zip | MIT |
| `pdfjs-dist` | PDF import/rasterise | Apache-2.0 |
| `pdf-lib` | PDF export | MIT |
| `@jsquash/avif` | AVIF encode | Apache-2.0 |
| `gifenc` | GIF encode | MIT |

Bundled fonts (self-hosted woff2, SIL OFL): Inter, Source Serif 4, JetBrains
Mono, and Caveat for handwriting. TIFF, BMP and ICO are read and written by our own code. Check each license at the
time of adding and record it in `THIRD_PARTY_NOTICES.md`.

Dev-only: `typescript`, `vite`, `vitest`, `@playwright/test`,
`@axe-core/playwright`, `eslint` (+ plugins), `prettier`.

## Out of scope (settled)

Layers, vector editing, non-destructive filters, blend modes, brush engines,
cloud sync, collaboration, accounts, plugins, AI features, server-side
processing of any kind.
