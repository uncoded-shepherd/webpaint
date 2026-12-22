#!/usr/bin/env bash
# Proves the promises made about the container image.
#
#   deploy/container-test.sh <image> <dist-manifest.txt>
#   deploy/container-test.sh --running <container> <base-url> <dist-manifest.txt>
#
# The first form starts the image with the documented settings and removes it
# afterwards. The second checks a container that is already running, such as the
# one from compose.yaml. Must run on the Docker host itself: with no shell in
# the image, the evidence comes from the kernel's own view of the process.
set -euo pipefail

here="$(dirname "${BASH_SOURCE[0]}")"
failures=0
check() { # check <what> <got> <want>
  if [[ "$2" == "$3" ]]; then echo "ok   $1"; else failures=$((failures + 1)); echo "FAIL $1: got '$2', want '$3'"; fi
}

container=""
filled=""
cleanup() {
  if [[ -n "$filled" ]]; then docker rm --force "$filled" > /dev/null 2>&1 || true; fi
  if [[ -n "$container" && "$owned" == true ]]; then docker rm --force "$container" > /dev/null 2>&1 || true; fi
}
owned=false
trap cleanup EXIT

if [[ "${1:-}" == --running && $# -eq 4 ]]; then
  container="$2" base="$3" manifest="$4"
elif [[ $# -eq 2 ]]; then
  manifest="$2"
  owned=true
  container="$(docker run --detach --read-only --cap-drop=ALL \
    --security-opt=no-new-privileges --pids-limit=100 --memory=128m --memory-swap=128m \
    --publish 127.0.0.1::8080 "$1")"
  base="http://$(docker port "$container" 8080/tcp | head -n 1)"
else
  echo "usage: container-test.sh <image> <manifest> | --running <container> <base-url> <manifest>" >&2
  exit 2
fi
show() { docker inspect --format "$1" "$container"; }

for _ in $(seq 50); do
  curl --silent --fail --max-time 2 "$base/healthz" > /dev/null && break
  sleep 0.2
done

# The image: one file, no shell, no volume, a numeric user.
image="$(show '{{.Image}}')"
filled="$(docker create "$image")"
content="$(docker export "$filled" | tar -t | grep -v '/$' | grep -vxE '\.dockerenv|dev/console|etc/(hostname|hosts|resolv\.conf|mtab)' || true)"
check "the image holds one file, the server" "$content" "server"
check "no volume in the image" "$(docker image inspect --format '{{len .Config.Volumes}}' "$image")" 0
check "nothing is mounted" "$(show '{{len .Mounts}}')" 0

# The process, as the kernel sees it.
pid="$(show '{{.State.Pid}}')"
status_of() { awk -v key="$1:" '$1 == key { $1 = ""; sub(/^[ \t]+/, ""); print }' "/proc/$pid/status"; }
check "runs as uid 65532" "$(status_of Uid)" "65532 65532 65532 65532"
check "runs as gid 65532" "$(status_of Gid)" "65532 65532 65532 65532"
for set in CapInh CapPrm CapEff CapBnd CapAmb; do
  check "no capabilities ($set)" "$(status_of "$set")" "0000000000000000"
done
check "cannot gain privileges" "$(status_of NoNewPrivs)" 1
check "system calls are filtered" "$(status_of Seccomp)" 2

# The limits, as the kernel enforces them.
group="/sys/fs/cgroup$(cut -d: -f3 "/proc/$pid/cgroup" | tail -n 1)"
check "memory limit of 128 MB" "$(cat "$group/memory.max")" $((128 * 1024 * 1024))
check "limit of 100 processes" "$(cat "$group/pids.max")" 100

# The root filesystem.
check "root filesystem is read-only" "$(show '{{.HostConfig.ReadonlyRootfs}}')" true
if echo test | docker exec --interactive "$container" /bin/sh -c 'cat > /written' > /dev/null 2>&1; then
  check "no shell to run" yes no
else
  check "no shell to run" no no
fi
if docker cp "${BASH_SOURCE[0]}" "$container:/written" > /dev/null 2>&1; then
  check "a file cannot be added" added refused
else
  check "a file cannot be added" refused refused
fi

if "$here/verify.sh" "$base" "$manifest"; then check "verify.sh" passed passed; else check "verify.sh" failed passed; fi

# Many idle connections must not get the server killed.
(
  address="${base#http://}"
  # shellcheck disable=SC2034 # the open file is the point, not its number
  for _ in $(seq 400); do exec {fd}<> "/dev/tcp/${address%:*}/${address##*:}"; done
  sleep 1
) 2> /dev/null || true
check "still running" "$(show '{{.State.Running}} {{.State.OOMKilled}} {{.RestartCount}}')" "true false 0"
check "nothing on disk has changed" "$(docker diff "$container")" ""

if docker exec "$container" /server -healthcheck; then
  check "-healthcheck" healthy healthy
else
  check "-healthcheck" unhealthy healthy
fi
if [[ "$owned" == true ]]; then
  docker stop --time 10 "$container" > /dev/null
  check "stops cleanly when asked" "$(show '{{.State.ExitCode}}')" 0
fi

if [[ "$failures" -gt 0 ]]; then echo "$failures container checks failed"; exit 1; fi
echo "container checks passed"
