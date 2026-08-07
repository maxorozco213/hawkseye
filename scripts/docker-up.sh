#!/usr/bin/env bash
set -euo pipefail

if docker compose version >/dev/null 2>&1; then
  compose=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  compose=(docker-compose)
else
  echo "Docker Compose is not installed" >&2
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

is_fedora=0
if [[ -r /etc/os-release ]]; then
  if grep -q "^ID=fedora$" /etc/os-release; then
    is_fedora=1
  fi
fi

if [[ "$is_fedora" -eq 1 ]]; then
  "${compose[@]}" -f docker-compose.yml -f docker-compose.fedora.yml \
    up "${build_args[@]}" "${extra_args[@]}"
else
  "${compose[@]}" up "${build_args[@]}" "${extra_args[@]}"
fi
