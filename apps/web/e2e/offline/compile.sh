#!/usr/bin/env bash
# Puts each build that prepare.mjs made into the real server. Needs Go, no network.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp -r "$here/../../../../server" "$work/server"
for build in "$here"/dist-test/*/; do
  rm -rf "$work/server/dist"
  cp -r "${build}dist" "$work/server/dist"
  headers="$here/../../../../deploy/headers.json"
  if [ -f "${build}headers.json" ]; then headers="${build}headers.json"; fi
  cp "$headers" "$work/server/headers.json"
  (cd "$work/server" && CGO_ENABLED=0 go build -trimpath -buildvcs=false -o "${build}server" .)
done
