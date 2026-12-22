#!/usr/bin/env bash
# Checks a running deployment against the build it should be serving.
#
#   deploy/verify.sh [--cdn] <base-url> <dist-manifest.txt>
#
# --cdn accepts what differs on a CDN: its own way of refusing a write, and its
# redirect from /index.html to /. Needs bash, curl, jq and sha256sum. It only
# sends requests that must be harmless; if one is not, the check fails.
set -euo pipefail

usage() { echo "usage: verify.sh [--cdn] <base-url> <dist-manifest.txt>" >&2; exit 2; }

cdn=false
if [[ "${1:-}" == --cdn ]]; then cdn=true; shift; fi
[[ $# -eq 2 ]] || usage
base="${1%/}"
manifest="$2"
[[ "$base" =~ ^https?://[^/]+$ ]] || usage
[[ -s "$manifest" ]] || { echo "no manifest at $manifest" >&2; exit 2; }
policy="$(dirname "${BASH_SOURCE[0]}")/headers.json"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failures=0
checks=0

ok() { checks=$((checks + 1)); }
fail() { failures=$((failures + 1)); echo "FAIL $*"; }

# request <curl arguments...>: sets $status, leaves $work/head and $work/body.
request() {
  : > "$work/head"
  : > "$work/body"
  status="$(curl --silent --show-error --max-time 60 --path-as-is \
    --proto '=http,https' --output "$work/body" --dump-header "$work/head" \
    --write-out '%{http_code}' "$@")" || { status=000; }
}

# Prints every value of a header, one per line, so a doubled header shows.
header() {
  awk -v want="${1,,}" '{
    sub(/\r$/, ""); at = index($0, ":")
    if (at && tolower(substr($0, 1, at - 1)) == want) { v = substr($0, at + 1); sub(/^[ \t]+/, "", v); print v }
  }' "$work/head"
}

same() { # same <what> <got> <want>
  if [[ "$2" == "$3" ]]; then ok; else fail "$1: got '$2', want '$3'"; fi
}

security_headers() { # security_headers <what>
  local name want
  while IFS=$'\t' read -r name want; do
    same "$1: $name" "$(header "$name")" "$want"
  done < <(jq -r '.headers | to_entries[] | [.key, .value] | @tsv' "$policy")
  same "$1: Access-Control-Allow-Origin" "$(header Access-Control-Allow-Origin)" ""
  same "$1: Set-Cookie" "$(header Set-Cookie)" ""
}

cache_for() {
  jq -r --arg path "$1" '.cacheControl as $c | $c[$path] // (
    [$c | keys[] | select(endswith("/*")) | select(. as $k | $path | startswith($k[:-1]))]
    | max_by(length) | $c[.])' "$policy"
}

type_for() { jq -r --arg ext ".${1##*.}" '.contentTypes[$ext] // "missing"' "$policy"; }

body_hash() { sha256sum "$work/body" | cut -d' ' -f1; }

# 1. Every file of the build: same bytes, right headers, plain and compressed.
files=0
index_hash=""
while read -r want name; do
  [[ "$want" =~ ^[0-9a-f]{64}$ && "$name" =~ ^[A-Za-z0-9._/-]+$ ]] || { fail "bad manifest line for '$name'"; continue; }
  files=$((files + 1))
  path="/$name"
  if [[ "$name" == index.html ]]; then
    index_hash="$want"
    path=/
  fi
  request "$base$path"
  same "GET $path" "$status" 200
  same "GET $path: SHA-256" "$(body_hash)" "$want"
  security_headers "GET $path"
  same "GET $path: Cache-Control" "$(header Cache-Control)" "$(cache_for "$path")"
  type="$(header Content-Type)"
  # The older name for JavaScript is as good, and some CDNs still send it.
  type="${type/application\/javascript/text/javascript}"
  type_wanted="$(type_for "$name")"
  same "GET $path: Content-Type" "${type%%;*}" "${type_wanted%%;*}"

  request --compressed "$base$path"
  same "GET $path compressed" "$status" 200
  same "GET $path compressed: SHA-256" "$(body_hash)" "$want"

  etag="$(header ETag)"
  if [[ -n "$etag" ]]; then
    request --compressed --header "If-None-Match: $etag" "$base$path"
    same "GET $path with its ETag" "$status" 304
  elif [[ "$cdn" == false ]]; then
    fail "GET $path: no ETag"
  fi
done < "$manifest"
if [[ -n "$index_hash" ]]; then ok; else fail "the manifest has no index.html"; fi
# The licenses of what the app carries ask for their notices in every copy.
if grep -q '  notices\.txt$' "$manifest"; then ok; else fail "the manifest has no notices.txt"; fi

request "$base/index.html"
if [[ "$cdn" == true && "$status" == 30[178] ]]; then
  location="$(header Location)"
  case "$location" in
    / | "$base/") ok ;;
    *) fail "GET /index.html redirects to '$location'" ;;
  esac
else
  same "GET /index.html" "$status" 200
  same "GET /index.html: SHA-256" "$(body_hash)" "$index_hash"
fi

# 2. What does not exist is a 404, with the same protections.
largest="$(awk '$2 ~ /^assets\/.*\.js$/ { print $2; exit }' "$manifest")"
probes=(/no-such-page /assets/ /assets /../etc/passwd /%2e%2e/%2e%2e/etc/passwd
  /..%2f..%2fetc%2fpasswd /assets/..%5c..%5cetc%5cpasswd /etc/passwd /.env /.git/config)
if [[ "$cdn" == false ]]; then
  probes+=(//etc/passwd /_headers /404.html "/${largest:-none.js}.br" "/${largest:-none.js}.gz")
fi
for path in "${probes[@]}"; do
  request "$base$path"
  if [[ "$cdn" == true && "$status" == 400 ]]; then
    ok # some CDN edges refuse an odd path before looking it up
  else
    same "GET $path" "$status" 404
    security_headers "GET $path"
  fi
  if grep -q 'root:' "$work/body"; then fail "GET $path returned a system file"; fi
done

# 3. Nothing can be written.
marker="verify-$RANDOM$RANDOM"
for call in "POST /" "PUT /$marker.txt" "PATCH /" "DELETE /index.html" "OPTIONS /" "TRACE /"; do
  method="${call%% *}"
  path="${call#* }"
  if [[ "$method" == TRACE || "$method" == OPTIONS ]]; then
    request --max-time 10 --request "$method" "$base$path"
  else
    request --request "$method" --data-binary "$marker" "$base$path"
  fi
  if [[ "$cdn" == true ]]; then
    echo "note: $call answered $status"
    if [[ "$method" == OPTIONS ]]; then
      ok # reads nothing and writes nothing
    elif [[ "$method" == TRACE && "$status" == 000 ]]; then
      ok # dropped without an answer; the last request below shows the site is up
    elif [[ "$status" == 2?? || "$status" == 000 ]]; then
      fail "$call: status $status"
    else
      ok
    fi
  else
    same "$call" "$status" 405
    same "$call: Allow" "$(header Allow)" "GET, HEAD"
    security_headers "$call"
  fi
done
request "$base/$marker.txt"
same "GET /$marker.txt after the PUT" "$status" 404
request "$base/"
same "GET / after the writes: SHA-256" "$(body_hash)" "$index_hash"

if [[ "$cdn" == false ]]; then
  request "$base/healthz"
  same "GET /healthz" "$status $(cat "$work/body")" "200 ok"
fi

echo "$files files, $checks checks passed, $failures failed: $base"
[[ "$failures" -eq 0 ]]
