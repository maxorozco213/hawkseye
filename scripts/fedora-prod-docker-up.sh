#!/usr/bin/env bash
set -euo pipefail

if docker compose version >/dev/null 2>&1; then
  compose=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  compose=(docker-compose)
elif podman compose version >/dev/null 2>&1; then
  compose=(podman compose)
else
  echo "No working Compose command found (docker compose, docker-compose, or podman compose)" >&2
  exit 1
fi

build_args=()
extra_args=()
for arg in "$@"; do
  case "$arg" in
    --build|-b)
      build_args=(--build)
      ;;
    *)
      extra_args+=("$arg")
      ;;
  esac
done

"${compose[@]}" \
  -f docker-compose.prod.yml \
  -f docker-compose.prod.fedora.yml \
  up "${build_args[@]}" "${extra_args[@]}"
