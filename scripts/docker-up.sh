#!/usr/bin/env bash
set -euo pipefail

if ! docker compose version >/dev/null 2>&1; then
  echo "Docker with the Compose plugin is required" >&2
  exit 1
fi

script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
project_directory=$(cd -- "$script_directory/.." && pwd)
cd "$project_directory"

compose_files=(-f docker-compose.yml)
if [[ -r /etc/os-release ]] && grep -Eq "^(ID=fedora|VARIANT_ID=coreos)$" /etc/os-release; then
  compose_files+=(-f docker-compose.fedora.yml)
fi

exec docker compose "${compose_files[@]}" up "$@"
