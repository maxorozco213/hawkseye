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

docker compose -f docker-compose.yml -f docker-compose.fedora.yml up $build_flag "${extra_args[@]}"
