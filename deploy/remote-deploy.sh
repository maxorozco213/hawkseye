#!/bin/sh
set -eu

deploy_path=$1
image=$2

cd "$deploy_path"

PHOTO_PORTFOLIO_IMAGE="$image" \
  docker compose -f docker-compose.prod.yml pull app

PHOTO_PORTFOLIO_IMAGE="$image" \
  docker compose -f docker-compose.prod.yml up -d --no-build --remove-orphans
