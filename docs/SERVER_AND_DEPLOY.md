# Server, deployment and release

One build, released two ways from the same tag:

1. **Container image**: a Go static server with the built app embedded,
   published to the container registry. This is for self-hosting behind your own
   load balancer or ingress.
2. **CDN bundle**: the same `dist/` files, deployed to Cloudflare Pages and/or
   S3 + CloudFront with the same security headers.

Both serve **byte-identical files** with **identical headers**, and both are
checked by the same verification suite before the release counts as done.

---

## 1. Security headers (one source of truth)

`deploy/headers.json` is the only place headers are defined. The Go server embeds
it, and a build script generates the Cloudflare `_headers` file and the
CloudFront response-headers policy from it. A CI test fails if any target
drifts.

Change a header there, and build again. Browsers and the worker for offline use keep the
headers with the files. A new build puts the hash of `headers.json` in the address of
every asset, so all of them are fetched again (ARCHITECTURE §12). People who
have the app do not get a header that was changed only at a proxy or a host.

Every response:

```
Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval';
  style-src 'self'; img-src 'self' blob: data:; font-src 'self';
  connect-src 'self'; worker-src 'self'; manifest-src 'self';
  base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'
Strict-Transport-Security: max-age=63072000; includeSubDomains
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Permissions-Policy: camera=(), microphone=(), geolocation=(), usb=(), payment=(),
  display-capture=(self), local-fonts=(self), clipboard-read=(self), clipboard-write=(self)
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
```

- `connect-src 'self'` is needed so the page and service worker can load the
  app's own `.wasm` files and pdf.js worker. **The no-network rule is enforced by
  three things together:** the CSP blocks every other origin, the lint rule bans
  network APIs in source, and the server/CDN accepts only GET/HEAD for files that
  exist and stores nothing.
- No `'unsafe-inline'` and no `'unsafe-eval'`. Vite must emit no inline scripts,
  and pdf.js, which has no eval path since version 6, never needs `unsafe-eval`.
- If any library needs a looser CSP, that library is wrong for this project.
- The CSP has no line against WebRTC: Chromium and WebKit do not know the
  directive and log an error for it. The build check refuses
  `RTCPeerConnection` instead.

**The app needs a host name of its own.** Do not serve it from a path of a site
that has other pages. Every page on the same origin can read what the app keeps
in the browser (signatures the user chose to keep, and copies of unsaved
pictures) and can write records the app will later read. The build runs at any
path, so nothing else will stop you.

Caching:

| Path | Cache-Control |
|---|---|
| `/assets/<hash of headers.json>/*` (content-hashed) | `public, max-age=31536000, immutable` |
| `/index.html`, `/sw.js`, `/manifest.webmanifest`, `/` | `no-cache` |
| everything else | `public, max-age=3600` |

MIME: `.wasm` → `application/wasm`, `.webmanifest` →
`application/manifest+json`, `.js` → `text/javascript`.

---

## 2. Path A: Go static server in Docker (primary self-hosted path)

### Server requirements (`server/`)

- Go 1.25+, standard library only (`net/http`, `embed`, `io/fs`). No frameworks.
- `//go:embed all:dist` the built app. **The binary never opens a file on disk.**
  There is no `os.Open`, no `http.Dir` and no volume reads. A test greps the
  source for `os.Open`, `os.Create`, `os.WriteFile`, `http.Dir` and `ioutil` and
  fails if any appear.
- Methods: `GET` and `HEAD` only. Everything else gets `405` with
  `Allow: GET, HEAD`. The server never reads request bodies.
- Paths: clean with `path.Clean`. Serve only exact entries in the embedded FS.
  `/` maps to `index.html`. Unknown paths get `404` (no SPA fallback is needed,
  since the app has one route). No directory listings. A request for a directory
  gets `404`.
- Pre-compressed `.br` / `.gz` variants are produced at build time and embedded,
  then served according to `Accept-Encoding` with `Vary: Accept-Encoding`.
  Strong `ETag`s are computed at startup from the embedded bytes, and
  `If-None-Match` gets `304`.
- Headers come from the embedded `headers.json` (§1).
- Hardening: `ReadHeaderTimeout 5s`, `ReadTimeout 10s`, `WriteTimeout 30s`,
  `IdleTimeout 75s`, `MaxHeaderBytes 16 KB`. Graceful shutdown on SIGTERM.
- Logging: one structured line per request to stdout (method, path without
  the query string, status, bytes, duration). **Never log query strings or
  headers.**
- Endpoints besides static files: `/healthz` (200, `ok`) only. The binary also
  supports `-healthcheck`, which requests `http://127.0.0.1:8081/healthz` and
  exits 0/1, for Docker `HEALTHCHECK` (the image has no curl).
- Listens on `:8080`. Plain HTTP; TLS terminates at your load balancer or
  ingress. Optional `-addr` flag.

### Server tests (`server/*_test.go`, run in CI)

- Every file in `dist/` is served with the right MIME type and cache header.
- `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS` and `TRACE` all return 405.
- Path traversal (`/../etc/passwd`, `/%2e%2e/`, `//`, encoded slashes and
  backslashes) returns 404 and never escapes the FS.
- A directory path returns 404.
- Every response carries every header from `headers.json`.
- Brotli/gzip negotiation and `304` responses work.
- The banned-API grep described above.

### Dockerfile (multi-stage)

The shape of the image; `Dockerfile` in the repository root is the real one.

```dockerfile
# 1. build the web app
FROM node:22-bookworm-slim AS web
WORKDIR /src
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages ./packages
COPY apps ./apps
COPY deploy ./deploy
RUN pnpm install --frozen-lockfile && pnpm build   # outputs apps/web/dist (+ .br/.gz)

# 2. build the server with dist embedded
FROM golang:1.25-bookworm AS server
WORKDIR /src/server
COPY server/ ./
COPY --from=web /src/apps/web/dist ./dist
COPY deploy/headers.json ./headers.json
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/webpaint-server .

# 3. minimal runtime: no shell, no package manager, no OS files.
# The server makes no outbound TLS calls, so no CA bundle is needed.
FROM scratch
COPY --from=server /out/webpaint-server /webpaint-server
USER 65532:65532
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD ["/webpaint-server", "-healthcheck"]
ENTRYPOINT ["/webpaint-server"]
```

Pin each base image by digest in the real file (`@sha256:...`). Dependabot or
Renovate keeps the digests current.

### Required runtime settings

```bash
docker run -d --name webpaint \
  --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --pids-limit=100 --memory=128m --cpus 1 \
  --log-opt max-size=10m --log-opt max-file=3 -p 8080:8080 \
  ghcr.io/<org>/webpaint:<version>
```

Never mount a volume. The Kubernetes equivalent: `readOnlyRootFilesystem: true`,
`runAsNonRoot: true`, `allowPrivilegeEscalation: false`,
`capabilities: { drop: [ALL] }`, `seccompProfile: RuntimeDefault`. Put sample
manifests in `deploy/k8s/`.

---

## 3. Path B: CDN (Cloudflare Pages and S3 + CloudFront)

The same `apps/web/dist` output. No server code, no Workers, no Pages Functions,
no Lambda@Edge: static files only, so there is nothing on the server side that
could read or write anything.

### Cloudflare Pages

- `deploy/package-dist.mjs` writes `dist/_headers`, generated from `headers.json`.
- Deploy with `wrangler pages deploy apps/web/dist --project-name webpaint` from CI,
  using a scoped API token stored as a CI secret.
- Pages Functions stay disabled (there is no `functions/` directory, and CI
  checks that).

### S3 + CloudFront

- A private S3 bucket (Block Public Access on), reached only through CloudFront
  Origin Access Control. Versioning on.
- CloudFront: allowed methods **GET, HEAD** only, redirect HTTP to HTTPS, TLS 1.2+,
  a **response-headers policy** generated from `headers.json`, Brotli/gzip on,
  and the `index.html` default root object.
- Upload with `aws s3 sync` using the per-path `Cache-Control` values from §1,
  then invalidate `/index.html`, `/sw.js` and `/manifest.webmanifest`.
- Define the infrastructure in `deploy/cloudfront/` (Terraform or CloudFormation,
  whichever you standardise on). No click-ops.

Pick one or both. CI supports each as a separate job, enabled by a repository
variable.

---

## 4. Release pipeline (`.github/workflows/release.yml`)

Triggered by a `v*` tag on a commit that is on `main`. Copy the reference's
tag-on-main check from `reference/itspaint/.github/workflows/release.yml`.

1. **Verify:** lint, typecheck, `pnpm test`, `pnpm test:e2e` (all three browsers),
   `go test ./...`, the dependency audit (`pnpm audit --prod` + `osv-scanner`)
   and a license check (only permissive licenses allowed in runtime deps).
2. **Build once:** `pnpm build` produces `dist/`. Record its SHA-256 manifest
   (`dist-manifest.txt`). Every later step uses this exact output.
3. **Container:** build multi-arch (`linux/amd64`, `linux/arm64`) with Buildx
   from that `dist/`. Generate an SBOM (Syft) and scan it (Grype or Trivy; fail on
   high or critical). Push to the registry as `:<version>` and `:latest`, and
   **sign with cosign** (keyless OIDC) with provenance attestation.
4. **CDN:** deploy the same `dist/` to a **preview** (a Pages preview branch, or
   a staging S3 prefix behind a staging distribution).
5. **Verify both deployments** with `deploy/verify.sh <base-url>`, run against
   the container (started in CI) and the CDN preview:
   - every file in `dist-manifest.txt` downloads with the same SHA-256
   - all headers from `headers.json` are present and equal
   - `POST /` and `PUT /x` are rejected: 405 on the container. On the CDN,
     any non-2xx status passes, and a follow-up GET proves nothing changed.
     Record the CDN's actual status code in the script the first time it runs.
   - a traversal probe returns 404
   - a Playwright smoke test loads the app, draws a stroke, saves (asserting
     that a download happened) and checks that **no network request** went to
     anything except same-origin GETs of static assets
6. **Promote:** after both pass, promote the CDN preview to production. The
   container tag is already published; your deploy system rolls it out.
7. **GitHub Release:** attach `webpaint-<version>-dist.tar.gz`, `dist-manifest.txt`,
   the SBOM, and release notes with the image digest and the CDN URL.

Rollback: re-promote the previous CDN deployment, or redeploy the previous image
digest. Both are one command, documented in `deploy/ROLLBACK.md`.

---

## 5. What "never touches the container disk" means, checked

| Guarantee | Enforced by |
|---|---|
| The app cannot upload anything | CSP + lint ban on network APIs + E2E network assertion |
| Saves only download to the user | lint ban on FS Access writes + E2E download assertion |
| The server cannot write | no write code (grep test), read-only root FS, no volumes |
| The server cannot read arbitrary files | `embed.FS` only, no `os.Open`/`http.Dir` (grep test), traversal tests |
| The server accepts no input | GET/HEAD only, bodies never read, 405 test |
| The CDN cannot write | no Functions/Workers, GET/HEAD-only distribution, verify.sh probes |
