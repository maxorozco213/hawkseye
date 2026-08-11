#!/usr/bin/env bash
set -euo pipefail

script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
project_directory=$(cd -- "$script_directory/.." && pwd)
cd "$project_directory"

usage() {
  echo "Usage: $0 [--pull]" >&2
}

pull_images=0
case "${1:-}" in
  "") ;;
  --pull) pull_images=1 ;;
  -h|--help) usage; exit 0 ;;
  *) usage; exit 2 ;;
esac
if [[ "$#" -gt 1 ]]; then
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

if [[ "$pull_images" -eq 1 ]]; then
  : "${PHOTO_PORTFOLIO_BACKEND_IMAGE:?PHOTO_PORTFOLIO_BACKEND_IMAGE is required with --pull}"
  : "${PHOTO_PORTFOLIO_GENERATOR_IMAGE:?PHOTO_PORTFOLIO_GENERATOR_IMAGE is required with --pull}"
  : "${PHOTO_PORTFOLIO_FRONTEND_IMAGE:?PHOTO_PORTFOLIO_FRONTEND_IMAGE is required with --pull}"
else
  export PHOTO_PORTFOLIO_BACKEND_IMAGE=photo-portfolio-prod-backend:local
  export PHOTO_PORTFOLIO_GENERATOR_IMAGE=photo-portfolio-prod-generator:local
  export PHOTO_PORTFOLIO_FRONTEND_IMAGE=photo-portfolio-prod-frontend:local
fi

compose config --quiet

if [[ "$pull_images" -eq 1 ]]; then
  echo "Pulling production images..."
  compose pull backend generator frontend
else
  echo "Building production images..."
  compose build backend generator frontend
fi

echo "Starting Postgres, Garage, Go API, and Astro SSR frontend..."
compose up -d --no-build --wait --wait-timeout 180 db garage backend frontend

echo "Starting the generator in the background..."
compose up -d --no-build --no-deps --force-recreate generator

echo "Starting the tunnel..."
compose up -d --no-build --remove-orphans cloudflared

for service in backend frontend generator cloudflared; do
  container=$(compose ps -q "$service")
  if [[ -z "$container" || "$(docker inspect --format '{{.State.Running}}' "$container")" != "true" ]]; then
    echo "Deployment failed: $service is not running" >&2
    compose ps >&2 || true
    compose logs --no-color --tail 100 "$service" >&2 || true
    exit 1
  fi
done

compose ps frontend backend generator cloudflared
echo "Deployment verified: Astro SSR frontend, Go API, and Sharp generator are running."
