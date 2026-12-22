#!/usr/bin/env bash
# Uploads the build to the S3 bucket behind CloudFront.
#
#   deploy/cloudfront/upload.sh <dist> <dist-manifest.txt> <bucket> <distribution-id>
#
# Each file gets its type and Cache-Control from deploy/headers.json. Old hashed
# files stay in the bucket, so pages that are still open keep working. Needs the
# aws command line tool with access to this bucket and distribution, and jq.
set -euo pipefail
[[ $# -eq 4 ]] || { echo "usage: upload.sh <dist> <manifest> <bucket> <distribution-id>" >&2; exit 2; }
dist="$1" manifest="$2" bucket="$3" distribution="$4"
policy="$(dirname "${BASH_SOURCE[0]}")/../headers.json"

upload() { # upload <name>
  local type cache
  type="$(jq -er --arg ext ".${1##*.}" '.contentTypes[$ext]' "$policy")"
  cache="$(jq -er --arg path "/$1" '.cacheControl as $c | $c[$path] // (
    [$c | keys[] | select(endswith("/*")) | select(. as $k | $path | startswith($k[:-1]))]
    | max_by(length) | $c[.])' "$policy")"
  # A missing file can exist a moment later, so its error page is not kept.
  if [[ "$1" == 404.html ]]; then cache=no-store; fi
  aws s3 cp "$dist/$1" "s3://$bucket/$1" --only-show-errors \
    --content-type "$type" --cache-control "$cache"
}

mapfile -t names < <(cut -d' ' -f3 "$manifest")
[[ "${#names[@]}" -gt 0 ]] || { echo "the manifest is empty" >&2; exit 1; }

# The page and the service worker name the other files, so they go last: nobody
# is ever told about a file that is not there yet.
last=()
for name in 404.html "${names[@]}"; do
  case "$name" in
    index.html | sw.js | manifest.webmanifest) last+=("$name") ;;
    *) upload "$name" ;;
  esac
done
for name in "${last[@]}"; do upload "$name"; done

invalidation="$(aws cloudfront create-invalidation --distribution-id "$distribution" \
  --paths / /index.html /sw.js /manifest.webmanifest /404.html \
  --query Invalidation.Id --output text)"
aws cloudfront wait invalidation-completed --distribution-id "$distribution" --id "$invalidation"
echo "uploaded $((${#names[@]} + 1)) files"
