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
core_home=$(getent passwd core | cut -d: -f6)
if [ -z "$core_home" ]; then
  echo "The core user does not exist on the deployment host" >&2
  exit 2
fi
git_ssh_command="ssh -i $core_home/.ssh/photo-deploy-key -o IdentitiesOnly=yes -o UserKnownHostsFile=$core_home/.ssh/known_hosts"

# The script runs as core while the checkout may be root-owned. Run Git with
# sudo, but use core's explicit deployment key for the GitHub connection.
# Trust only this explicitly supplied checkout; do not disable Git's ownership
# check globally.
git_checkout() {
  sudo -n env "GIT_SSH_COMMAND=$git_ssh_command" \
    git -c "safe.directory=$deploy_path" -C "$deploy_path" "$@"
}

if ! sudo -n test -d "$deploy_path/.git"; then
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

if ! sudo -n test -f "$deploy_path/docker-compose.prod.yml"; then
  echo "docker-compose.prod.yml is missing from $deploy_path" >&2
  exit 2
fi

export PHOTO_PORTFOLIO_FRONTEND_IMAGE="$frontend_image"
export PHOTO_PORTFOLIO_BACKEND_IMAGE="$backend_image"

compose() {
  if sudo -n docker compose version >/dev/null 2>&1; then
    sudo -n env \
      "PHOTO_PORTFOLIO_FRONTEND_IMAGE=$frontend_image" \
      "PHOTO_PORTFOLIO_BACKEND_IMAGE=$backend_image" \
      sh -c 'cd "$1" && shift && exec docker compose "$@"' \
      sh "$deploy_path" "$@"
  elif sudo -n docker-compose version >/dev/null 2>&1; then
    sudo -n env \
      "PHOTO_PORTFOLIO_FRONTEND_IMAGE=$frontend_image" \
      "PHOTO_PORTFOLIO_BACKEND_IMAGE=$backend_image" \
      sh -c 'cd "$1" && shift && exec docker-compose "$@"' \
      sh "$deploy_path" "$@"
  elif sudo -n podman compose version >/dev/null 2>&1; then
    sudo -n env \
      "PHOTO_PORTFOLIO_FRONTEND_IMAGE=$frontend_image" \
      "PHOTO_PORTFOLIO_BACKEND_IMAGE=$backend_image" \
      sh -c 'cd "$1" && shift && exec podman compose "$@"' \
      sh "$deploy_path" "$@"
  else
    echo "No working Compose command found (docker compose, docker-compose, or podman compose)" >&2
    return 127
  fi
}

container_runtime() {
  if sudo -n docker --version >/dev/null 2>&1; then
    printf '%s\n' docker
  elif sudo -n podman --version >/dev/null 2>&1; then
    printf '%s\n' podman
  else
    echo "No container runtime found (docker or podman)" >&2
    return 127
  fi
}

set -- -f docker-compose.prod.yml
if [ -r /etc/os-release ] && grep -Eq '^(ID=fedora|VARIANT_ID=coreos)$' /etc/os-release; then
  if ! sudo -n test -f "$deploy_path/docker-compose.prod.fedora.yml"; then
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

expected_frontend=$(sudo -n "$runtime" image inspect --format '{{.Id}}' "$frontend_image")
expected_backend=$(sudo -n "$runtime" image inspect --format '{{.Id}}' "$backend_image")
actual_frontend=$(sudo -n "$runtime" inspect --format '{{.Image}}' "$frontend_container")
actual_backend=$(sudo -n "$runtime" inspect --format '{{.Image}}' "$backend_container")
if [ "$expected_frontend" != "$actual_frontend" ]; then
  echo "Deployment failed: frontend is running $actual_frontend, expected published image $expected_frontend" >&2
  exit 1
fi
if [ "$expected_backend" != "$actual_backend" ]; then
  echo "Deployment failed: backend is running $actual_backend, expected $expected_backend" >&2
  exit 1
fi
echo "Verified the running published frontend and backend images."
