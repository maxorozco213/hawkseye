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

container_runtime() {
  if command -v docker >/dev/null 2>&1; then
    printf '%s\n' docker
  elif command -v podman >/dev/null 2>&1; then
    printf '%s\n' podman
  else
    echo "No container runtime found (docker or podman)" >&2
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

echo "Pulling frontend image: $frontend_image"
echo "Pulling backend image: $backend_image"
PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image" \
PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image" \
PHOTO_PORTFOLIO_SYNC_IMAGE="$sync_image" \
  compose "$@" pull frontend backend photo-sync

echo "Recreating frontend, backend, and photo-sync from the published image digests..."
PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image" \
PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image" \
PHOTO_PORTFOLIO_SYNC_IMAGE="$sync_image" \
  compose "$@" up -d --no-build --force-recreate --remove-orphans --wait --wait-timeout 1800

PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image" \
PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image" \
PHOTO_PORTFOLIO_SYNC_IMAGE="$sync_image" \
  compose "$@" ps frontend backend photo-sync

runtime=$(container_runtime)
frontend_container=$(PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image" \
  PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image" \
  PHOTO_PORTFOLIO_SYNC_IMAGE="$sync_image" compose "$@" ps -q frontend)
backend_container=$(PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image" \
  PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image" \
  PHOTO_PORTFOLIO_SYNC_IMAGE="$sync_image" compose "$@" ps -q backend)
sync_container=$(PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image" \
  PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image" \
  PHOTO_PORTFOLIO_SYNC_IMAGE="$sync_image" compose "$@" ps -q photo-sync)
if [ -z "$frontend_container" ] || [ -z "$backend_container" ] || [ -z "$sync_container" ]; then
  echo "Deployment failed: Compose did not report all published containers" >&2
  exit 1
fi

expected_frontend=$($runtime image inspect --format '{{.Id}}' "$frontend_image")
expected_backend=$($runtime image inspect --format '{{.Id}}' "$backend_image")
expected_sync=$($runtime image inspect --format '{{.Id}}' "$sync_image")
actual_frontend=$($runtime inspect --format '{{.Image}}' "$frontend_container")
actual_backend=$($runtime inspect --format '{{.Image}}' "$backend_container")
actual_sync=$($runtime inspect --format '{{.Image}}' "$sync_container")
if [ "$expected_frontend" != "$actual_frontend" ]; then
  echo "Deployment failed: frontend is running $actual_frontend, expected $expected_frontend" >&2
  exit 1
fi
if [ "$expected_backend" != "$actual_backend" ]; then
  echo "Deployment failed: backend is running $actual_backend, expected $expected_backend" >&2
  exit 1
fi
if [ "$expected_sync" != "$actual_sync" ]; then
  echo "Deployment failed: photo-sync is running $actual_sync, expected $expected_sync" >&2
  exit 1
fi
echo "Verified running frontend, backend, and photo-sync image IDs match the published digests."
