#!/usr/bin/env bash
# Uploads the build to Cloudflare Pages.
#
#   deploy/cloudflare/deploy.sh <dist> <project> <branch>
#
# The project's production branch goes live; any other branch is a preview.
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, and "npm ci" run once in
# this folder.
set -euo pipefail
[[ $# -eq 3 ]] || { echo "usage: deploy.sh <dist> <project> <branch>" >&2; exit 2; }
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dist="$(cd "$1" && pwd)"

# Wrangler looks for a functions folder in the current directory. Starting in an
# empty one means there can never be server code in a deployment.
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp -R "$dist" "$work/site"
# Cloudflare compresses by itself and would offer our packed copies as files.
find "$work/site" -type f \( -name '*.br' -o -name '*.gz' \) -delete
cd "$work"
WRANGLER_SEND_METRICS=false "$here/node_modules/.bin/wrangler" pages deploy site \
  --project-name "$2" --branch "$3" --commit-dirty=true
