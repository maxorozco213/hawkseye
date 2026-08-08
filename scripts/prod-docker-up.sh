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

script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
project_directory=$(cd -- "$script_directory/.." && pwd)
cd "$project_directory"

compose_files=(-f docker-compose.prod.yml)
if [[ -r /etc/os-release ]] && grep -Eq "^(ID=fedora|VARIANT_ID=coreos)$" /etc/os-release; then
  compose_files+=(-f docker-compose.prod.fedora.yml)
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

"${compose[@]}" "${compose_files[@]}" up \
  "${build_args[@]}" "${extra_args[@]}"
