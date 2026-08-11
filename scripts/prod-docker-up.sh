#!/usr/bin/env bash
set -euo pipefail

script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
project_directory=$(cd -- "$script_directory/.." && pwd)
cd "$project_directory"

usage() {
  echo "Usage: $0 [--pull-backend] [--pull-generator] [--pull-frontend]" >&2
}

pull_backend=0
pull_generator=0
pull_frontend=0
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --pull-backend) pull_backend=1 ;;
    --pull-generator) pull_generator=1 ;;
    --pull-frontend) pull_frontend=1 ;;
    -h|--help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
  shift
done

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

if [[ "$pull_backend" -eq 1 && -z "${PHOTO_PORTFOLIO_BACKEND_IMAGE:-}" ]]; then
  echo "PHOTO_PORTFOLIO_BACKEND_IMAGE is required with --pull-backend" >&2
  exit 2
fi
if [[ "$pull_generator" -eq 1 && -z "${PHOTO_PORTFOLIO_GENERATOR_IMAGE:-}" ]]; then
  echo "PHOTO_PORTFOLIO_GENERATOR_IMAGE is required with --pull-generator" >&2
  exit 2
fi
if [[ "$pull_frontend" -eq 1 && -z "${PHOTO_PORTFOLIO_FRONTEND_IMAGE:-}" ]]; then
  echo "PHOTO_PORTFOLIO_FRONTEND_IMAGE is required with --pull-frontend" >&2
  exit 2
fi

if [[ "$pull_backend" -eq 1 ]]; then
  backend_image=$PHOTO_PORTFOLIO_BACKEND_IMAGE
else
  backend_image=photo-portfolio-prod-backend:local
fi
if [[ "$pull_generator" -eq 1 ]]; then
  generator_image=$PHOTO_PORTFOLIO_GENERATOR_IMAGE
else
  generator_image=photo-portfolio-prod-generator:local
fi
if [[ "$pull_frontend" -eq 1 ]]; then
  frontend_image=$PHOTO_PORTFOLIO_FRONTEND_IMAGE
else
  frontend_image=photo-portfolio-prod-frontend:local
fi
export PHOTO_PORTFOLIO_BACKEND_IMAGE=$backend_image
export PHOTO_PORTFOLIO_GENERATOR_IMAGE=$generator_image
export PHOTO_PORTFOLIO_FRONTEND_IMAGE=$frontend_image

compose config --quiet

if [[ "$pull_backend" -eq 1 ]]; then
  echo "Pulling backend image: $backend_image"
  compose pull backend
else
  echo "Building backend image..."
  compose build backend
fi

if [[ "$pull_generator" -eq 1 ]]; then
  echo "Pulling generator image: $generator_image"
  compose pull generator
else
  echo "Building generator image..."
  compose build generator
fi

if [[ "$pull_frontend" -eq 1 ]]; then
  echo "Pulling frontend image: $frontend_image"
  compose pull frontend
else
  echo "Building frontend image..."
  compose build frontend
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

expected_backend=$(docker image inspect --format '{{.Id}}' "$backend_image")
expected_generator=$(docker image inspect --format '{{.Id}}' "$generator_image")
expected_frontend=$(docker image inspect --format '{{.Id}}' "$frontend_image")
backend_container=$(compose ps -q backend)
generator_container=$(compose ps -q generator)
frontend_container=$(compose ps -q frontend)
actual_backend=$(docker inspect --format '{{.Image}}' "$backend_container")
actual_generator=$(docker inspect --format '{{.Image}}' "$generator_container")
actual_frontend=$(docker inspect --format '{{.Image}}' "$frontend_container")

if [[ "$expected_backend" != "$actual_backend" ]]; then
  echo "Deployment failed: backend is not running the expected image" >&2
  exit 1
fi
if [[ "$expected_generator" != "$actual_generator" ]]; then
  echo "Deployment failed: generator is not running the expected image" >&2
  exit 1
fi
if [[ "$expected_frontend" != "$actual_frontend" ]]; then
  echo "Deployment failed: frontend is not running the expected image" >&2
  exit 1
fi

compose ps frontend backend generator cloudflared
echo "Deployment verified: Astro SSR frontend, Go API, and Sharp generator are running."
