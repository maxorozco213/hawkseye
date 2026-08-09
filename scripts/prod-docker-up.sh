#!/usr/bin/env bash
set -euo pipefail

# The production Dockerfile uses additional build contexts and bind mounts,
# which require BuildKit. Keep direct wrapper usage self-contained while still
# allowing callers to override these settings explicitly.
export DOCKER_BUILDKIT="${DOCKER_BUILDKIT:-1}"
export COMPOSE_DOCKER_CLI_BUILD="${COMPOSE_DOCKER_CLI_BUILD:-1}"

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

# Keep scanner output owned by the user running the production build.
export HOST_UID="${HOST_UID:-$(id -u)}"
export HOST_GID="${HOST_GID:-$(id -g)}"
mkdir -p frontend/src/content

compose_files=(-f docker-compose.prod.yml)
if [[ -r /etc/os-release ]] && grep -Eq "^(ID=fedora|VARIANT_ID=coreos)$" /etc/os-release; then
  compose_files+=(-f docker-compose.prod.fedora.yml)
fi

build=0
extra_args=()
for arg in "$@"; do
  case "$arg" in
    --build|-b)
      build=1
      ;;
    *)
      extra_args+=("$arg")
      ;;
  esac
done

if [[ "$build" -eq 1 ]]; then
  # Garage and Postgres must be reachable before the scanner can synchronize
  # originals and index the catalog. The frontend is deliberately built only
  # after that scan so its generated thumbnails and album pages are current.
  "${compose[@]}" "${compose_files[@]}" up -d --build db garage backend
  "${compose[@]}" "${compose_files[@]}" --profile tools build photo-import
  "${compose[@]}" "${compose_files[@]}" --profile tools run --rm photo-import
  "${compose[@]}" "${compose_files[@]}" up --build "${extra_args[@]}"
else
  "${compose[@]}" "${compose_files[@]}" up "${extra_args[@]}"
fi
