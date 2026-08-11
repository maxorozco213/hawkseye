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

photo_sync_timeout=${PHOTO_SYNC_DEPLOY_TIMEOUT_SECONDS:-1200}
if [[ ! "$photo_sync_timeout" =~ ^[1-9][0-9]*$ ]]; then
  echo "PHOTO_SYNC_DEPLOY_TIMEOUT_SECONDS must be a positive integer" >&2
  exit 2
fi
photo_sync_run_id="deploy-$(date +%s)-$$"
export PHOTO_SYNC_RUN_ID=$photo_sync_run_id

show_photo_sync_diagnostics() {
  echo "Photo sync status:" >&2
  compose ps photo-sync >&2 || true
  echo "Recent photo sync logs:" >&2
  compose logs --no-color --tail 200 photo-sync >&2 || true
}

wait_for_photo_sync_release() {
  local container=$1
  local timeout=$2
  local run_id=$3
  local deadline=$((SECONDS + timeout))

  while (( SECONDS < deadline )); do
    local state
    state=$(docker inspect --format '{{.State.Status}}' "$container" 2>/dev/null || true)
    if [[ "$state" != "running" ]]; then
      echo "Deployment failed: photo-sync stopped before publishing a release" >&2
      show_photo_sync_diagnostics
      return 1
    fi

    local restart_count
    restart_count=$(docker inspect --format '{{.RestartCount}}' "$container" 2>/dev/null || true)
    if [[ "$restart_count" =~ ^[1-9][0-9]*$ ]]; then
      echo "Deployment failed: photo-sync restarted before publishing a release" >&2
      show_photo_sync_diagnostics
      return 1
    fi

    if docker exec "$container" sh -c \
      'test -f /state/error && [ "$(head -n 1 /state/error)" = "$1" ]' \
      sh "$run_id"; then
      echo "Deployment failed: photo-sync reported an initial reconciliation error" >&2
      docker exec "$container" sh -c 'cat /state/error' >&2 || true
      show_photo_sync_diagnostics
      return 1
    fi

    if docker exec "$container" sh -c \
      'test -f /state/ready && [ "$(head -n 1 /state/ready)" = "$1" ] && test -f /site/current/index.html' \
      sh "$run_id"; then
      return 0
    fi

    sleep 2
  done

  echo "Deployment failed: photo-sync did not publish within ${timeout} seconds" >&2
  show_photo_sync_diagnostics
  return 1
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

echo "Building the frontend and photo sync service..."
compose build frontend photo-sync

docker run --rm --add-host backend:127.0.0.1 --entrypoint nginx \
  "$frontend_image" -t

echo "Starting photo sync and waiting for the first atomic static release..."
compose up -d --no-build --no-deps --force-recreate photo-sync

photo_sync_container=$(compose ps -q photo-sync)
if [[ -z "$photo_sync_container" ]]; then
  echo "Deployment failed: photo-sync container was not created" >&2
  show_photo_sync_diagnostics
  exit 1
fi

expected_photo_sync=$(docker image inspect --format '{{.Id}}' "$photo_sync_image")
actual_photo_sync=$(docker inspect --format '{{.Image}}' "$photo_sync_container")
if [[ "$expected_photo_sync" != "$actual_photo_sync" ]]; then
  echo "Deployment failed: photo-sync is not running the newly built image" >&2
  show_photo_sync_diagnostics
  exit 1
fi

wait_for_photo_sync_release \
  "$photo_sync_container" "$photo_sync_timeout" "$photo_sync_run_id"

if ! asset_counts=$(docker exec "$photo_sync_container" sh -eu -c '
  test -d /site/current
  webp=$(find /site/current/ -type f -name "*.webp" | wc -l)
  html=$(find /site/current/ -type f -name "*.html" | wc -l)
  printf "%s %s\n" "$webp" "$html"
'); then
  echo "Deployment failed: could not inspect the generated static release" >&2
  show_photo_sync_diagnostics
  exit 1
fi
read -r frontend_webp frontend_html <<<"$asset_counts"
if [[ ! "$frontend_webp" =~ ^[0-9]+$ ]]; then
  echo "Deployment failed: could not count generated WebP assets" >&2
  exit 1
fi
if [[ ! "$frontend_html" =~ ^[0-9]+$ || "$frontend_html" -eq 0 ]]; then
  echo "Deployment failed: the static release contains no generated HTML pages" >&2
  exit 1
fi

echo "Starting the production services..."
if ! compose up -d --no-build --remove-orphans --wait --wait-timeout 180 \
  db garage backend photo-sync frontend cloudflared; then
  echo "Deployment failed while starting the production services" >&2
  compose ps >&2 || true
  show_photo_sync_diagnostics
  exit 1
fi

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
