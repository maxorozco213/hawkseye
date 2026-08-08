#!/bin/sh
set -eu

if [ "$#" -ne 4 ]; then
  echo "Usage: remote-deploy.sh DEPLOY_PATH FRONTEND_IMAGE BACKEND_IMAGE SYNC_IMAGE" >&2
  exit 2
fi

deploy_path=$1
frontend_image=$2
backend_image=$3
sync_image=$4

cd "$deploy_path"

if [ ! -f docker-compose.prod.yml ]; then
  echo "docker-compose.prod.yml is missing from $deploy_path" >&2
  exit 2
fi

compose() {
  if docker compose version >/dev/null 2>&1; then
    docker compose "$@"
  elif command -v docker-compose >/dev/null 2>&1; then
    docker-compose "$@"
  elif podman compose version >/dev/null 2>&1; then
    podman compose "$@"
  else
    echo "No working Compose command found (docker compose, docker-compose, or podman compose)" >&2
    return 127
  fi
}

set -- -f docker-compose.prod.yml
if [ -r /etc/os-release ] && grep -Eq '^(ID=fedora|VARIANT_ID=coreos)$' /etc/os-release; then
  if [ ! -f docker-compose.prod.fedora.yml ]; then
    echo "docker-compose.prod.fedora.yml is missing from $deploy_path" >&2
    exit 2
  fi
  set -- "$@" -f docker-compose.prod.fedora.yml
fi

PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image" \
PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image" \
PHOTO_PORTFOLIO_SYNC_IMAGE="$sync_image" \
  compose "$@" config --quiet

PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image" \
PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image" \
PHOTO_PORTFOLIO_SYNC_IMAGE="$sync_image" \
  compose "$@" pull frontend backend photo-sync

PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image" \
PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image" \
PHOTO_PORTFOLIO_SYNC_IMAGE="$sync_image" \
  compose "$@" up -d --no-build --remove-orphans --wait --wait-timeout 1800
