#!/usr/bin/env bash
set -euo pipefail

build_flag=""
extra_args=()
for arg in "$@"; do
  case "$arg" in
    --build|-b)
      build_flag="--build"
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
  docker compose -f docker-compose.yml -f docker-compose.fedora.yml up $build_flag "${extra_args[@]}"
else
  docker compose up $build_flag "${extra_args[@]}"
fi
