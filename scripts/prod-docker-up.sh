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
    if [[ -v SYSTEM_HEALTH_HUB_CONNECTION_URL ]]; then
      forwarded_env+=("SYSTEM_HEALTH_HUB_CONNECTION_URL=$SYSTEM_HEALTH_HUB_CONNECTION_URL")
    fi
    if [[ -v ALLOY_HOST_LABEL ]]; then
      forwarded_env+=("ALLOY_HOST_LABEL=$ALLOY_HOST_LABEL")
    fi
    if [[ -v TAILSCALE_IPV4 ]]; then
      forwarded_env+=("TAILSCALE_IPV4=$TAILSCALE_IPV4")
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

configure_smb_bind_address() {
  if ! command -v tailscale >/dev/null 2>&1; then
    echo "Tailscale is required to bind the production SMB service privately" >&2
    exit 1
  fi

  local tailnet_addresses
  if ! tailnet_addresses=$(tailscale ip -4 2>/dev/null) || [[ -z "$tailnet_addresses" ]]; then
    echo "Could not determine this host's Tailscale IPv4 address" >&2
    exit 1
  fi

  if [[ -z ${TAILSCALE_IPV4:-} ]]; then
    TAILSCALE_IPV4=$(sed -n '1p' <<<"$tailnet_addresses")
  elif ! grep -Fxq "$TAILSCALE_IPV4" <<<"$tailnet_addresses"; then
    echo "TAILSCALE_IPV4 is not assigned to this host: $TAILSCALE_IPV4" >&2
    exit 1
  fi
  export TAILSCALE_IPV4
  echo "SMB will listen only on Tailscale address $TAILSCALE_IPV4:445."
}

if [[ "$pull_images" -eq 0 ]]; then
  export PHOTO_PORTFOLIO_BACKEND_IMAGE=photo-portfolio-prod-backend:local
  export PHOTO_PORTFOLIO_GENERATOR_IMAGE=photo-portfolio-prod-generator:local
  export PHOTO_PORTFOLIO_FRONTEND_IMAGE=photo-portfolio-prod-frontend:local
fi

configure_smb_bind_address
compose config --quiet

echo "Stopping the production generator without removing its container or state..."
compose stop generator

if [[ "$pull_images" -eq 1 ]]; then
  echo "Pulling production images..."
  compose pull backend generator frontend astro alloy smb
else
  compose pull frontend alloy smb
  echo "Building production images..."
  compose build backend generator astro
fi

echo "Starting Postgres, Garage, Go API, Nginx, Astro SSR, and the SMB import share..."
compose up -d --no-build --wait --wait-timeout 180 db garage backend frontend smb

echo "Starting the log collector and tunnel..."
compose up -d --no-build --remove-orphans alloy cloudflared

for service in backend frontend astro smb alloy cloudflared; do
  container=$(compose ps -q "$service")
  if [[ -z "$container" || "$(run_docker inspect --format '{{.State.Running}}' "$container")" != "true" ]]; then
    echo "Deployment failed: $service is not running" >&2
    compose ps >&2 || true
    compose logs --no-color --tail 100 "$service" >&2 || true
    exit 1
  fi
done

generator_container=$(compose ps -a -q generator)
if [[ -n "$generator_container" && "$(run_docker inspect --format '{{.State.Running}}' "$generator_container")" != "false" ]]; then
  echo "Deployment failed: generator is still running" >&2
  compose ps -a generator >&2 || true
  exit 1
fi

compose ps -a frontend astro backend generator smb alloy cloudflared
echo "Deployment verified: Nginx, Astro SSR frontend, Go API, SMB, Alloy, and the tunnel are running; the generator is stopped and retained."
