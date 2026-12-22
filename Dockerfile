# The app and its server in one image. Build it with: docker build -t app .
#
# A release passes the already built files in place of the first stage, so that
# the image and the CDN ship the same bytes (see .github/workflows/release.yml):
#   docker buildx build --build-context web=<folder with src/apps/web> .

# 1. Build the web app. Its output is the same for every processor type, so it
#    runs once, on the machine that builds.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS web
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=1
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile
# From here on nothing can be downloaded.
RUN --network=none pnpm build && node deploy/package-dist.mjs apps/web/dist apps/web/dist-manifest.txt

# 2. Build the server with the app inside. The tests run against the very files
#    that ship; a failure stops the image.
FROM --platform=$BUILDPLATFORM golang:1.27.5-bookworm@sha256:d545147393d9f53226bb60624f0f53a6173493c9d3eb456ec800e15b9152036e AS server
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOFLAGS=-mod=readonly
WORKDIR /src/server
COPY server/ ./
COPY deploy/headers.json ./headers.json
COPY --from=web /src/apps/web/dist ./dist
RUN --network=none IMAGE_BUILD=1 REQUIRE_DIST=1 go test ./...
ARG TARGETOS TARGETARCH
RUN --network=none GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -buildvcs=false -ldflags="-s -w" -o /out/server .

# 3. The image that runs: one file. No shell, no package manager, no system
#    files. The server makes no outbound calls, so it needs no CA bundle.
FROM scratch
COPY --from=server /out/server /server
USER 65532:65532
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD ["/server", "-healthcheck"]
ENTRYPOINT ["/server"]
