#!/usr/bin/env bash
set -euo pipefail

script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
project_directory=$(cd -- "$script_directory/.." && pwd)
cd "$project_directory"

usage() {
  echo "Usage: $0 [--pull|--build]" >&2
}

pull_images=1
case "${1:-}" in
  ""|--pull) ;;
  --build) pull_images=0 ;;
  -h|--help) usage; exit 0 ;;
  *) usage; exit 2 ;;
esac
if [[ "$#" -gt 1 ]]; then
  usage
  exit 2
fi

docker_via_sudo=0

run_docker() {
  if [[ "$docker_via_sudo" -eq 1 ]]; then
    local forwarded_env=()
    if [[ -v PHOTO_PORTFOLIO_BACKEND_IMAGE ]]; then
      forwarded_env+=("PHOTO_PORTFOLIO_BACKEND_IMAGE=$PHOTO_PORTFOLIO_BACKEND_IMAGE")
    fi
    if [[ -v PHOTO_PORTFOLIO_GENERATOR_IMAGE ]]; then
      forwarded_env+=("PHOTO_PORTFOLIO_GENERATOR_IMAGE=$PHOTO_PORTFOLIO_GENERATOR_IMAGE")
    fi
    if [[ -v PHOTO_PORTFOLIO_FRONTEND_IMAGE ]]; then
      forwarded_env+=("PHOTO_PORTFOLIO_FRONTEND_IMAGE=$PHOTO_PORTFOLIO_FRONTEND_IMAGE")
    fi
    if [[ -v LOKI_URL ]]; then
      forwarded_env+=("LOKI_URL=$LOKI_URL")
    fi
    if [[ -v LOKI_TENANT_ID ]]; then
      forwarded_env+=("LOKI_TENANT_ID=$LOKI_TENANT_ID")
    fi
    if [[ -v LOKI_HOST_LABEL ]]; then
      forwarded_env+=("LOKI_HOST_LABEL=$LOKI_HOST_LABEL")
    fi
    sudo -n env "${forwarded_env[@]}" docker "$@"
    return
  fi

  docker "$@"
}

if ! docker compose version >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  docker_via_sudo=1
fi
if ! run_docker compose version >/dev/null 2>&1; then
  echo "Docker with the Compose plugin is required" >&2
  exit 1
fi
if ! run_docker info >/dev/null 2>&1; then
  echo "The current user cannot access the Docker daemon directly or through passwordless sudo" >&2
  exit 1
fi

compose() {
  run_docker compose -f docker-compose.prod.yml "$@" </dev/null
}

if [[ "$pull_images" -eq 0 ]]; then
  export PHOTO_PORTFOLIO_BACKEND_IMAGE=photo-portfolio-prod-backend:local
  export PHOTO_PORTFOLIO_GENERATOR_IMAGE=photo-portfolio-prod-generator:local
  export PHOTO_PORTFOLIO_FRONTEND_IMAGE=photo-portfolio-prod-frontend:local
fi

compose config --quiet

if [[ "$pull_images" -eq 1 ]]; then
  echo "Pulling production images..."
  compose pull backend generator frontend astro alloy
else
  compose pull frontend alloy
  echo "Building production images..."
  compose build backend generator astro
fi

echo "Starting Postgres, Garage, Go API, Nginx, and Astro SSR frontend..."
compose up -d --no-build --wait --wait-timeout 180 db garage backend frontend

echo "Starting the generator in the background..."
compose up -d --no-build --no-deps --force-recreate generator

echo "Starting the log collector and tunnel..."
compose up -d --no-build --remove-orphans alloy cloudflared

for service in backend frontend astro generator alloy cloudflared; do
  container=$(compose ps -q "$service")
  if [[ -z "$container" || "$(run_docker inspect --format '{{.State.Running}}' "$container")" != "true" ]]; then
    echo "Deployment failed: $service is not running" >&2
    compose ps >&2 || true
    compose logs --no-color --tail 100 "$service" >&2 || true
    exit 1
  fi
done

compose ps frontend astro backend generator alloy cloudflared
echo "Deployment verified: Nginx, Astro SSR frontend, Go API, Sharp generator, Alloy, and the tunnel are running."
