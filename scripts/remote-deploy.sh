#!/bin/sh
set -eu

deploy_path=$1
frontend_image=$2
backend_image=$3

cd "$deploy_path"

set -- -f docker-compose.prod.yml
if [ -r /etc/os-release ] && grep -q '^ID=fedora$' /etc/os-release; then
  set -- "$@" -f docker-compose.prod.fedora.yml
fi

PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image" \
PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image" \
  docker compose "$@" pull frontend backend

PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image" \
PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image" \
  docker compose "$@" up -d --no-build --remove-orphans
