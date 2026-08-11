#!/bin/sh
set -eu

if [ "$#" -ne 5 ]; then
  echo "Usage: remote-deploy.sh DEPLOY_PATH SOURCE_REVISION BACKEND_IMAGE GENERATOR_IMAGE FRONTEND_IMAGE" >&2
  exit 2
fi

deploy_path=$1
source_revision=$2
backend_image=$3
generator_image=$4
frontend_image=$5
repository_url=git@github.com:maxorozco213/photo-portfolio.git
deploy_user=$(id -un)
deploy_home=$(getent passwd "$deploy_user" | cut -d: -f6)
if [ -z "$deploy_home" ]; then
  echo "Could not determine the home directory for $deploy_user" >&2
  exit 2
fi
git_ssh_command="ssh -i $deploy_home/.ssh/photo-deploy-key -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$deploy_home/.ssh/known_hosts"

case "$source_revision" in
  ''|*[!0-9a-fA-F]*)
    echo "Invalid source revision: $source_revision" >&2
    exit 2
    ;;
esac
if [ "${#source_revision}" -ne 40 ]; then
  echo "Source revision must be a full 40-character Git SHA" >&2
  exit 2
fi

# The checkout may be root-owned. Run Git with sudo, but use the deployment
# account's explicit key for the GitHub connection.
# Trust only this explicitly supplied checkout; do not disable Git's ownership
# check globally.
git_checkout() {
  sudo -n env "GIT_SSH_COMMAND=$git_ssh_command" \
    git -c "safe.directory=$deploy_path" -C "$deploy_path" "$@" \
    </dev/null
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

echo "Fetching master from $repository_url..."
git_checkout fetch --no-tags "$repository_url" master
git_checkout merge --ff-only "$source_revision"

if ! sudo -n test -f "$deploy_path/docker-compose.prod.yml"; then
  echo "docker-compose.prod.yml is missing from $deploy_path" >&2
  exit 2
fi

actual_revision=$(git_checkout rev-parse HEAD)
if [ "$actual_revision" != "$source_revision" ]; then
  echo "Deployment checkout is $actual_revision, expected $source_revision" >&2
  echo "Refusing to deploy backend and generator images from different revisions." >&2
  exit 1
fi

production_script=$deploy_path/scripts/prod-docker-up.sh
if ! sudo -n test -x "$production_script"; then
  echo "Production deploy script is missing or not executable: $production_script" >&2
  exit 2
fi

echo "Deploying source revision $source_revision..."
sudo -n env "PHOTO_PORTFOLIO_BACKEND_IMAGE=$backend_image" \
  "PHOTO_PORTFOLIO_GENERATOR_IMAGE=$generator_image" \
  "PHOTO_PORTFOLIO_FRONTEND_IMAGE=$frontend_image" \
  "$production_script" --pull-backend --pull-generator --pull-frontend \
  </dev/null
