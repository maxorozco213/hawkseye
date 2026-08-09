#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
  echo "Usage: remote-deploy.sh DEPLOY_PATH BACKEND_IMAGE" >&2
  exit 2
fi

deploy_path=$1
backend_image=$2

# The checkout may be owned by the host provisioning account while this
# script runs as the deployment account. Trust only this explicitly supplied
# checkout for the Git commands in this deployment; do not disable Git's
# ownership check globally.
git_checkout() {
  git -c "safe.directory=$deploy_path" -C "$deploy_path" "$@"
}

if [ ! -d "$deploy_path/.git" ]; then
  echo "Deployment path is not a Git checkout: $deploy_path" >&2
  exit 2
fi

current_branch=$(git_checkout branch --show-current)
if [ "$current_branch" != "master" ]; then
  echo "Deployment checkout must be on master, found: ${current_branch:-detached HEAD}" >&2
  exit 2
fi

if ! git_checkout diff --quiet || ! git_checkout diff --cached --quiet; then
  echo "Deployment checkout has local tracked changes; refusing to pull master" >&2
  exit 2
fi

echo "Pulling origin/master into the production checkout..."
origin_url=$(git_checkout remote get-url origin)
pull_remote=$origin_url
case "$origin_url" in
  git@github-photo:*)
    # github-photo is a local SSH alias. Use GitHub's real hostname when the
    # deploy account does not have that alias in its SSH configuration.
    pull_remote="git@github.com:${origin_url#git@github-photo:}"
    echo "Using github.com for the Git pull (origin uses unavailable github-photo alias)..."
    ;;
  ssh://git@github-photo/*)
    pull_remote="ssh://git@github.com/${origin_url#ssh://git@github-photo/}"
    echo "Using github.com for the Git pull (origin uses unavailable github-photo alias)..."
    ;;
esac
git_checkout pull --ff-only "$pull_remote" master

cd "$deploy_path"

if [ ! -f docker-compose.prod.yml ]; then
  echo "docker-compose.prod.yml is missing from $deploy_path" >&2
  exit 2
fi

export DOCKER_BUILDKIT="${DOCKER_BUILDKIT:-1}"
export COMPOSE_DOCKER_CLI_BUILD="${COMPOSE_DOCKER_CLI_BUILD:-1}"
export HOST_UID="${HOST_UID:-$(id -u)}"
export HOST_GID="${HOST_GID:-$(id -g)}"
export PHOTO_PORTFOLIO_FRONTEND_IMAGE=photo-portfolio-frontend:prod-local
export PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image"
mkdir -p frontend/src/content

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

compose "$@" config --quiet

echo "Pulling backend image: $backend_image"
compose "$@" pull backend

echo "Starting production dependencies and backend..."
compose "$@" up -d --no-build --remove-orphans --wait --wait-timeout 180 db garage backend

echo "Building the photo importer and scanning the production library..."
compose "$@" --profile tools build photo-import
compose "$@" --profile tools run --rm photo-import

photo_count=$(find frontend/src/content/photos -mindepth 2 -maxdepth 2 -type f -name index.json -print | wc -l | tr -d ' ')
if [ "$photo_count" -eq 0 ]; then
  echo "Deployment failed: photo scan produced no photo records; existing site was left running" >&2
  exit 1
fi

echo "Building the frontend from scanned production content..."
compose "$@" build frontend

echo "Recreating the frontend and tunnel from the current master checkout..."
compose "$@" up -d --no-build --force-recreate --remove-orphans --wait --wait-timeout 180 frontend cloudflared

compose "$@" ps frontend backend cloudflared

runtime=$(container_runtime)
frontend_container=$(compose "$@" ps -q frontend)
backend_container=$(compose "$@" ps -q backend)
if [ -z "$frontend_container" ] || [ -z "$backend_container" ]; then
  echo "Deployment failed: Compose did not report both running containers" >&2
  exit 1
fi

expected_backend=$($runtime image inspect --format '{{.Id}}' "$backend_image")
expected_frontend=$($runtime image inspect --format '{{.Id}}' "$PHOTO_PORTFOLIO_FRONTEND_IMAGE")
actual_frontend=$($runtime inspect --format '{{.Image}}' "$frontend_container")
actual_backend=$($runtime inspect --format '{{.Image}}' "$backend_container")
if [ "$expected_frontend" != "$actual_frontend" ]; then
  echo "Deployment failed: frontend is running $actual_frontend, expected local build $expected_frontend" >&2
  exit 1
fi
if [ "$expected_backend" != "$actual_backend" ]; then
  echo "Deployment failed: backend is running $actual_backend, expected $expected_backend" >&2
  exit 1
fi
echo "Verified the running frontend local build and published backend image."
