#!/usr/bin/env bash
set -euo pipefail

script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
project_directory=$(cd -- "$script_directory/.." && pwd)
cd "$project_directory"

usage() {
  echo "Usage: $0 [--pull-backend]" >&2
}

pull_backend=0
case "${1:-}" in
  "")
    ;;
  --pull-backend)
    pull_backend=1
    shift
    ;;
  -h|--help)
    usage
    exit 0
    ;;
  *)
    usage
    exit 2
    ;;
esac

if [[ "$#" -ne 0 ]]; then
  usage
  exit 2
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Docker with the Compose plugin is required" >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "The current user cannot access the Docker daemon" >&2
  exit 1
fi

compose_files=(-f docker-compose.prod.yml)
if [[ -r /etc/os-release ]] && grep -Eq "^(ID=fedora|VARIANT_ID=coreos)$" /etc/os-release; then
  compose_files+=(-f docker-compose.prod.fedora.yml)
fi

compose() {
  docker compose "${compose_files[@]}" "$@" </dev/null
}

frontend_image=photo-portfolio-prod-frontend:local
photo_sync_image=photo-portfolio-prod-photo-sync:local
if [[ "$pull_backend" -eq 1 ]]; then
  if [[ -z "${PHOTO_PORTFOLIO_BACKEND_IMAGE:-}" ]]; then
    echo "PHOTO_PORTFOLIO_BACKEND_IMAGE is required with --pull-backend" >&2
    exit 2
  fi
  backend_image=$PHOTO_PORTFOLIO_BACKEND_IMAGE
else
  backend_image=photo-portfolio-prod-backend:local
  export PHOTO_PORTFOLIO_BACKEND_IMAGE=$backend_image
fi

# Keep generated content owned by the account performing a local deployment.
# The remote deploy runs this script as root and therefore uses root ownership.
export HOST_UID="${HOST_UID:-$(id -u)}"
export HOST_GID="${HOST_GID:-$(id -g)}"
mkdir -p frontend/src/content

compose config --quiet

if [[ "$pull_backend" -eq 1 ]]; then
  echo "Pulling backend image: $backend_image"
  compose pull backend
  compose up -d --no-build --wait --wait-timeout 180 db garage backend
else
  echo "Building the backend and starting its dependencies..."
  compose up -d --build --wait --wait-timeout 180 db garage backend
fi

echo "Building and running the photo importer..."
compose --profile tools build photo-import
compose --profile tools run --rm -T photo-import

echo "Building the frontend and photo sync service from generated content..."
compose build frontend photo-sync

docker run --rm --add-host backend:127.0.0.1 --entrypoint nginx \
  "$frontend_image" -t

asset_counts=$(docker run --rm --entrypoint sh "$frontend_image" -c '
  webp=$(find /srv/site/releases/bootstrap -type f -name "*.webp" | wc -l)
  html=$(find /srv/site/releases/bootstrap -type f -name "*.html" | wc -l)
  printf "%s %s\n" "$webp" "$html"
')
read -r frontend_webp frontend_html <<<"$asset_counts"
if [[ ! "$frontend_webp" =~ ^[0-9]+$ || "$frontend_webp" -eq 0 ]]; then
  echo "Deployment failed: the frontend image contains no generated WebP assets" >&2
  exit 1
fi
if [[ ! "$frontend_html" =~ ^[0-9]+$ || "$frontend_html" -eq 0 ]]; then
  echo "Deployment failed: the frontend image contains no generated HTML pages" >&2
  exit 1
fi

echo "Starting photo sync and waiting for the first atomic static release..."
compose up -d --no-build --wait --wait-timeout 1800 photo-sync

echo "Starting the production services..."
compose up -d --no-build --remove-orphans --wait --wait-timeout 180 \
  db garage backend photo-sync frontend cloudflared

for service in frontend backend photo-sync cloudflared; do
  container=$(compose ps -q "$service")
  if [[ -z "$container" || "$(docker inspect --format '{{.State.Running}}' "$container")" != "true" ]]; then
    echo "Deployment failed: $service is not running" >&2
    exit 1
  fi
done

frontend_container=$(compose ps -q frontend)
backend_container=$(compose ps -q backend)
photo_sync_container=$(compose ps -q photo-sync)
expected_frontend=$(docker image inspect --format '{{.Id}}' "$frontend_image")
expected_backend=$(docker image inspect --format '{{.Id}}' "$backend_image")
expected_photo_sync=$(docker image inspect --format '{{.Id}}' "$photo_sync_image")
actual_frontend=$(docker inspect --format '{{.Image}}' "$frontend_container")
actual_backend=$(docker inspect --format '{{.Image}}' "$backend_container")
actual_photo_sync=$(docker inspect --format '{{.Image}}' "$photo_sync_container")

if [[ "$expected_frontend" != "$actual_frontend" ]]; then
  echo "Deployment failed: frontend is not running the newly built image" >&2
  exit 1
fi
if [[ "$expected_backend" != "$actual_backend" ]]; then
  echo "Deployment failed: backend is not running the expected image" >&2
  exit 1
fi
if [[ "$expected_photo_sync" != "$actual_photo_sync" ]]; then
  echo "Deployment failed: photo-sync is not running the newly built image" >&2
  exit 1
fi

compose ps frontend backend photo-sync cloudflared
echo "Deployment verified: $frontend_webp WebP assets and $frontend_html HTML pages."
