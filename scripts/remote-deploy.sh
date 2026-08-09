#!/bin/sh
set -eu

if [ "$#" -ne 3 ]; then
  echo "Usage: remote-deploy.sh DEPLOY_PATH FRONTEND_IMAGE BACKEND_IMAGE" >&2
  exit 2
fi

deploy_path=$1
frontend_image=$2
backend_image=$3
repository_url=git@github.com:maxorozco213/photo-portfolio.git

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

echo "Pulling master from $repository_url into the production checkout..."
git_checkout pull --ff-only "$repository_url" master

cd "$deploy_path"

if [ ! -f docker-compose.prod.yml ]; then
  echo "docker-compose.prod.yml is missing from $deploy_path" >&2
  exit 2
fi

export PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image"
export PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image"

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

echo "Pulling frontend image: $frontend_image"
echo "Pulling backend image: $backend_image"
compose "$@" pull frontend backend

echo "Starting the published production images..."
compose "$@" up -d --no-build --force-recreate --remove-orphans --wait --wait-timeout 180 db garage frontend backend cloudflared

compose "$@" ps frontend backend cloudflared

runtime=$(container_runtime)
frontend_container=$(compose "$@" ps -q frontend)
backend_container=$(compose "$@" ps -q backend)
if [ -z "$frontend_container" ] || [ -z "$backend_container" ]; then
  echo "Deployment failed: Compose did not report both running containers" >&2
  exit 1
fi

expected_frontend=$($runtime image inspect --format '{{.Id}}' "$frontend_image")
expected_backend=$($runtime image inspect --format '{{.Id}}' "$backend_image")
actual_frontend=$($runtime inspect --format '{{.Image}}' "$frontend_container")
actual_backend=$($runtime inspect --format '{{.Image}}' "$backend_container")
if [ "$expected_frontend" != "$actual_frontend" ]; then
  echo "Deployment failed: frontend is running $actual_frontend, expected published image $expected_frontend" >&2
  exit 1
fi
if [ "$expected_backend" != "$actual_backend" ]; then
  echo "Deployment failed: backend is running $actual_backend, expected $expected_backend" >&2
  exit 1
fi
echo "Verified the running published frontend and backend images."
