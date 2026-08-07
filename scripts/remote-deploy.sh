#!/bin/sh
set -eu

deploy_path=$1
frontend_image=$2
backend_image=$3

cd "$deploy_path"

compose() {
  if docker compose version >/dev/null 2>&1; then
    docker compose "$@"
  elif command -v docker-compose >/dev/null 2>&1; then
    docker-compose "$@"
  else
    echo "Docker Compose is not installed" >&2
    return 127
  fi
}

set -- -f docker-compose.prod.yml
if [ -r /etc/os-release ] && grep -q '^ID=fedora$' /etc/os-release; then
  set -- "$@" -f docker-compose.prod.fedora.yml
fi

PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image" \
PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image" \
  compose "$@" pull frontend backend

PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image" \
PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image" \
  compose "$@" up -d --no-build --remove-orphans
