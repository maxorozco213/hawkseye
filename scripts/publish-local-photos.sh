#!/usr/bin/env bash
set -euo pipefail

script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
project_directory=$(cd -- "$script_directory/.." && pwd)
photo_root=${LOCAL_PHOTO_ROOT:-'/mnt/c/path/to/photos'}
state_directory=${LOCAL_GENERATOR_STATE_DIRECTORY:-"$project_directory/.local/generator-state"}
directory_config_file=${LOCAL_PHOTO_DIRECTORY_FILE:-"$project_directory/.local/publisher-directories"}
default_target_directories=(California Family Other Travel Washington)
target_directories=()
publication_succeeded=0
manifest_synchronized=0
partial_success_reported=0
tunnel_started=0
tunnel_socket=''
tunnel_directory=''
ssh_target=''

report_manifest_recovery() {
  if [[ "$publication_succeeded" -eq 1 && "$manifest_synchronized" -eq 0 && "$partial_success_reported" -eq 0 ]]; then
    echo "Production publication succeeded, but the local production manifest refresh failed." >&2
    echo "Correct the error, then run: publish-photos --sync-manifest" >&2
    partial_success_reported=1
  fi
}

cleanup_tunnel() {
  if [[ "$tunnel_started" -eq 1 ]]; then
    env -u SITE_PASSWORD ssh \
      -S "$tunnel_socket" \
      -o CanonicalizeHostname=no \
      -o "ProxyCommand=tailscale nc %h %p" \
      -O exit \
      "$ssh_target" >/dev/null 2>&1 || true
  fi
  [[ -z "$tunnel_socket" ]] || rm -f -- "$tunnel_socket"
  [[ -z "$tunnel_directory" ]] || rmdir -- "$tunnel_directory" 2>/dev/null || true
}

on_exit() {
  local status=$?
  trap - EXIT
  report_manifest_recovery
  cleanup_tunnel
  exit "$status"
}

usage() {
  cat <<'EOF'
Usage:
  ./scripts/publish-local-photos.sh [--check|--publish|--sync-manifest]
  ./scripts/publish-local-photos.sh --add DIRECTORY [DIRECTORY...]

  --check          Offline inventory compared with the cached production manifest (default).
  --publish        Open the production SSH tunnel and run the generator once.
  --sync-manifest  Refresh the local manifest from production without publishing.
  --add            Persist additional top-level folders locally without publishing.

Quote directory names containing spaces. The five original folders always remain
configured; --add entries are stored in the ignored .local directory.
EOF
}

validate_directory_name() {
  local directory=$1
  if [[ -z "$directory" || "$directory" == "." || "$directory" == *".."* || "$directory" == */* || "$directory" == *\\* || "$directory" == *$'\n'* || "$directory" == *$'\r'* ]]; then
    echo "Directory must be a top-level folder name without '/', '\\', or '..': $directory" >&2
    return 1
  fi
}

target_is_configured() {
  local candidate=$1
  local configured
  for configured in "${target_directories[@]}"; do
    [[ "$configured" == "$candidate" ]] && return 0
  done
  return 1
}

load_target_directories() {
  local directory
  target_directories=("${default_target_directories[@]}")
  [[ -f "$directory_config_file" ]] || return 0
  while IFS= read -r directory || [[ -n "$directory" ]]; do
    directory=${directory%$'\r'}
    [[ -z "$directory" ]] && continue
    if ! validate_directory_name "$directory"; then
      echo "Invalid entry in local folder configuration: $directory_config_file" >&2
      return 1
    fi
    if ! target_is_configured "$directory"; then
      target_directories+=("$directory")
    fi
  done < "$directory_config_file"
}

action=${1:---check}
case "$action" in
  --check|--publish|--sync-manifest)
    if [[ "$#" -gt 1 ]]; then
      usage >&2
      exit 2
    fi
    ;;
  --add)
    shift
    if [[ "$#" -eq 0 ]]; then
      usage >&2
      exit 2
    fi
    ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

trap on_exit EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ "$action" != "--sync-manifest" ]]; then
  load_target_directories
fi

if [[ "$action" == "--add" ]]; then
  if [[ ! -d "$photo_root" ]]; then
    echo "Windows photo root is unavailable in WSL: $photo_root" >&2
    exit 1
  fi

  additions=()
  for directory in "$@"; do
    validate_directory_name "$directory"
    if [[ ! -d "$photo_root/$directory" ]]; then
      echo "Cannot add missing photo folder: $photo_root/$directory" >&2
      exit 1
    fi
    if target_is_configured "$directory"; then
      echo "Already configured: $directory"
      continue
    fi
    duplicate=false
    for addition in "${additions[@]}"; do
      if [[ "$addition" == "$directory" ]]; then
        duplicate=true
        break
      fi
    done
    if [[ "$duplicate" == false ]]; then
      additions+=("$directory")
    fi
  done

  if [[ "${#additions[@]}" -eq 0 ]]; then
    echo "No new folders were added. Nothing changed."
    exit 0
  fi

  mkdir -p -- "$(dirname -- "$directory_config_file")"
  for directory in "${additions[@]}"; do
    printf '%s\n' "$directory" >> "$directory_config_file"
    echo "Added photo folder: $directory"
  done
  echo "Saved locally in: $directory_config_file"
  echo "No backend connection was made. Run publish-photos to perform a read-only check."
  exit 0
fi

for command in node pnpm; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "Required command is missing: $command" >&2
    exit 1
  fi
done
if [[ ! -x "$project_directory/generator/node_modules/.bin/tsx" ]]; then
  echo "Generator dependencies are missing. Run: cd generator && pnpm install --frozen-lockfile" >&2
  exit 1
fi
if [[ "$action" != "--sync-manifest" ]]; then
  if ! command -v find >/dev/null 2>&1; then
    echo "Required command is missing: find" >&2
    exit 1
  fi
  if [[ ! -d "$photo_root" ]]; then
    echo "Windows photo root is unavailable in WSL: $photo_root" >&2
    exit 1
  fi

  echo "Local photo publisher preflight"
  echo "  Mode: $action"
  echo "  Photo root: $photo_root"
  echo "  Included folders (${#target_directories[@]}):"
  for directory in "${target_directories[@]}"; do
    echo "    $directory"
  done
  echo "  Excluded siblings: every folder not explicitly configured"

  for directory in "${target_directories[@]}"; do
    source_directory="$photo_root/$directory"
    if [[ ! -d "$source_directory" ]]; then
      echo "Required photo folder is missing: $source_directory" >&2
      exit 1
    fi
  done

  if [[ "$action" == "--check" ]]; then
    (
      cd "$project_directory/generator"
      IMAGE_DIRECTORY=$photo_root \
      GENERATOR_STATE_DIRECTORY=$state_directory \
        node --import tsx src/check-production-manifest.ts "${target_directories[@]}"
    )
    echo "Read-only check complete. No backend connection was made and nothing was changed."
    exit 0
  fi

  total=0
  for directory in "${target_directories[@]}"; do
    source_directory="$photo_root/$directory"
    count=$(find "$source_directory" -type f \( \
      -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.png' -o \
      -iname '*.webp' -o -iname '*.avif' -o -iname '*.gif' \
    \) -printf '.' | wc -c)
    total=$((total + count))
    printf '  %-12s %5d supported photos\n' "$directory" "$count"
  done
  echo "  Total: $total supported photos"

  if [[ ${LOCAL_PUBLISH_AUTHORITY_CONFIRMED:-} != 1 ]]; then
    echo "Refusing to publish without source-authority confirmation." >&2
    echo "The production generator must be paused while this publisher owns the listed scopes." >&2
    echo "After confirming that, rerun with LOCAL_PUBLISH_AUTHORITY_CONFIRMED=1." >&2
    exit 1
  fi
fi

read_env_value() {
  local key=$1
  local line value
  [[ -f "$project_directory/.env" ]] || return 1
  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line%$'\r'}
    [[ "$line" == "$key="* ]] || continue
    value=${line#*=}
    if [[ ${#value} -ge 2 && "${value:0:1}" == '"' && "${value: -1}" == '"' ]]; then
      value=${value:1:${#value}-2}
    elif [[ ${#value} -ge 2 && "${value:0:1}" == "'" && "${value: -1}" == "'" ]]; then
      value=${value:1:${#value}-2}
    fi
    printf '%s' "$value"
    return 0
  done < "$project_directory/.env"
  return 1
}

if [[ -z ${SITE_PASSWORD:-} ]]; then
  SITE_PASSWORD=$(read_env_value SITE_PASSWORD || true)
fi
if [[ -z ${SITE_PASSWORD:-} ]]; then
  echo "SITE_PASSWORD is required in the environment or root .env" >&2
  exit 1
fi
if [[ -z ${GENERATOR_BACKEND_URL:-} ]]; then
  for command in ssh tailscale; do
    if ! command -v "$command" >/dev/null 2>&1; then
      echo "Required command is missing: $command" >&2
      exit 1
    fi
  done

  ssh_target=${LOCAL_PUBLISH_SSH_TARGET:-deploy@portfolio-host}
  local_backend_port=${LOCAL_PUBLISH_LOCAL_PORT:-44000}
  remote_backend_port=${LOCAL_PUBLISH_REMOTE_PORT:-44000}
  for port in "$local_backend_port" "$remote_backend_port"; do
    if [[ ! "$port" =~ ^[0-9]+$ ]] || ((10#$port < 1 || 10#$port > 65535)); then
      echo "Publisher SSH ports must be integers from 1 through 65535: $port" >&2
      exit 1
    fi
  done

  tunnel_directory=$(mktemp -d "${TMPDIR:-/tmp}/photo-publish-ssh.XXXXXX")
  tunnel_socket="$tunnel_directory/control"

  echo "Opening production SSH tunnel through $ssh_target"
  env -u SITE_PASSWORD ssh \
    -fNT \
    -M \
    -S "$tunnel_socket" \
    -o ControlPersist=no \
    -o CanonicalizeHostname=no \
    -o ExitOnForwardFailure=yes \
    -o "ProxyCommand=tailscale nc %h %p" \
    -o ServerAliveInterval=30 \
    -o ServerAliveCountMax=3 \
    -L "127.0.0.1:$local_backend_port:127.0.0.1:$remote_backend_port" \
    "$ssh_target"
  tunnel_started=1
  GENERATOR_BACKEND_URL="http://127.0.0.1:$local_backend_port"
  echo "Production SSH tunnel is ready and will close when this command finishes."
fi

echo "  Backend: $GENERATOR_BACKEND_URL"
echo "  State: $state_directory"
echo "  Log level: ${GENERATOR_LOG_LEVEL:-debug}"

export GENERATOR_STATE_DIRECTORY=$state_directory
export GENERATOR_BACKEND_URL
export GENERATOR_LOG_LEVEL=${GENERATOR_LOG_LEVEL:-debug}
export SITE_PASSWORD
export VIPS_NOVECTOR=1

if [[ "$action" == "--sync-manifest" ]]; then
  echo "Refreshing the local production manifest from the authoritative catalog."
  pnpm --dir "$project_directory/generator" run sync-manifest
  echo "Local production manifest refreshed."
  exit 0
fi

echo "Starting explicit publication. The remote catalog is checked for removals before any write."
export IMAGE_DIRECTORY=$photo_root

pnpm --dir "$project_directory/generator" run publish "${target_directories[@]}"
publication_succeeded=1
echo "Refreshing the local production manifest after successful publication."
if ! pnpm --dir "$project_directory/generator" run sync-manifest; then
  report_manifest_recovery
  exit 1
fi
manifest_synchronized=1
echo "Local production manifest refreshed."
