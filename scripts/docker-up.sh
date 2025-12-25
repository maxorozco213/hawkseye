#!/usr/bin/env bash
set -euo pipefail

is_fedora=0
if [[ -r /etc/os-release ]]; then
  if grep -q "^ID=fedora$" /etc/os-release; then
    is_fedora=1
  fi
fi

if [[ "$is_fedora" -eq 1 ]]; then
  docker compose -f docker-compose.yml -f docker-compose.fedora.yml up --build
else
  docker compose up --build
fi
