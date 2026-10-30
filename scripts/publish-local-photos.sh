#!/usr/bin/env bash
set -euo pipefail

script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
project_directory=$(cd -- "$script_directory/.." && pwd)
photo_root=${LOCAL_PHOTO_ROOT:-'/mnt/c/path/to/photos'}
state_directory=${LOCAL_GENERATOR_STATE_DIRECTORY:-"$project_directory/.local/generator-state"}
directory_config_file=${LOCAL_PHOTO_DIRECTORY_FILE:-"$project_directory/.local/publisher-directories"}
exclude_config_file=${LOCAL_PHOTO_EXCLUDE_FILE:-"$project_directory/.local/publisher-excludes"}
default_target_directories=(California Family Other Travel Washington)
target_directories=()
selected_photo_paths=()
excluded_directories=()
generator_excluded_directories=''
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
  ./scripts/publish-local-photos.sh [--ui|--check|--publish|--full-sync|--publish-featured|--refresh-metadata|--sync-featured|--sync-manifest]
  ./scripts/publish-local-photos.sh --add DIRECTORY [DIRECTORY...]
  ./scripts/publish-local-photos.sh --exclude SUBFOLDER [SUBFOLDER...]
  ./scripts/publish-local-photos.sh --sync-photos PATH [PATH...]

  --ui             Open the local browser control panel.
  --check          Offline inventory compared with the cached production manifest (default).
  --publish        Append only new photos; stays connection-free when there are none.
  --full-sync      Authoritatively add, update, and remove photos in production.
  --sync-photos    Check and sync named photos or directories recursively; no removals.
  --refresh-metadata  Refresh production EXIF metadata once; resume safely on retry.
  --publish-featured  Force the local featured.json selection onto the homepage.
  --sync-manifest  Refresh the manifest, then compare it with local photos.
  --sync-featured  Import the current production featured selection locally.
  --add            Persist additional top-level folders locally without publishing.
  --exclude        Persist root-relative subfolders to remove from publication.

Quote directory names containing spaces. The five original folders always remain
configured; local additions and exclusions are stored in the ignored .local directory.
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

validate_excluded_directory() {
  local directory=$1
  local segment
  local -a segments
  if [[ -z "$directory" || "$directory" == /* || "$directory" == */ || "$directory" != */* || "$directory" == *//* || "$directory" == *\\* || "$directory" == *$'\n'* || "$directory" == *$'\r'* ]]; then
    echo "Excluded directory must be a root-relative subfolder such as Travel/Private: $directory" >&2
    return 1
  fi
  IFS='/' read -r -a segments <<< "$directory"
  for segment in "${segments[@]}"; do
    if [[ -z "$segment" || "$segment" == "." || "$segment" == ".." ]]; then
      echo "Excluded directory contains an invalid path segment: $directory" >&2
      return 1
    fi
  done
}

excluded_is_configured() {
  local candidate=$1
  local configured
  for configured in "${excluded_directories[@]}"; do
    [[ "$configured" == "$candidate" ]] && return 0
  done
  return 1
}

path_is_excluded() {
  local candidate=$1
  local excluded
  for excluded in "${excluded_directories[@]}"; do
    if [[ "$candidate" == "$excluded" || "$candidate" == "$excluded/"* ]]; then
      return 0
    fi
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

load_excluded_directories() {
  local directory top_level
  excluded_directories=()
  [[ -f "$exclude_config_file" ]] || return 0
  while IFS= read -r directory || [[ -n "$directory" ]]; do
    directory=${directory%$'\r'}
    [[ -z "$directory" ]] && continue
    if ! validate_excluded_directory "$directory"; then
      echo "Invalid entry in local exclusion configuration: $exclude_config_file" >&2
      return 1
    fi
    top_level=${directory%%/*}
    if ! target_is_configured "$top_level"; then
      echo "Excluded subfolder is outside the configured photo folders: $directory" >&2
      return 1
    fi
    if ! excluded_is_configured "$directory"; then
      excluded_directories+=("$directory")
    fi
  done < "$exclude_config_file"
}

set_generator_excluded_directories() {
  generator_excluded_directories=''
  if [[ "${#excluded_directories[@]}" -gt 0 ]]; then
    printf -v generator_excluded_directories '%s\n' "${excluded_directories[@]}"
    generator_excluded_directories=${generator_excluded_directories%$'\n'}
  fi
}

run_local_manifest_check() {
  (
    cd "$project_directory/generator"
    IMAGE_DIRECTORY=$photo_root \
    GENERATOR_STATE_DIRECTORY=$state_directory \
    GENERATOR_EXCLUDED_DIRECTORIES=$generator_excluded_directories \
      node --import tsx src/cli/check-production-manifest.ts "${target_directories[@]}"
  )
}

run_append_publish_plan() {
  (
    cd "$project_directory/generator"
    IMAGE_DIRECTORY=$photo_root \
    GENERATOR_STATE_DIRECTORY=$state_directory \
    GENERATOR_EXCLUDED_DIRECTORIES=$generator_excluded_directories \
      node --import tsx src/cli/plan-publish.ts "${target_directories[@]}"
  )
}

print_refreshed_local_comparison() {
  local directory source_directory
  if [[ ! -d "$photo_root" ]]; then
    echo "Local comparison skipped because the photo root is unavailable: $photo_root"
    return 0
  fi
  if ! load_target_directories || ! load_excluded_directories; then
    echo "Local comparison skipped because the local publisher configuration is invalid." >&2
    return 0
  fi
  for directory in "${target_directories[@]}"; do
    source_directory="$photo_root/$directory"
    if [[ ! -d "$source_directory" ]]; then
      echo "Local comparison skipped because a configured photo folder is unavailable: $source_directory" >&2
      return 0
    fi
  done
  set_generator_excluded_directories
  echo "Local comparison against the refreshed production manifest:"
  run_local_manifest_check
}

action=${1:---check}
case "$action" in
  --ui|--check|--publish|--full-sync|--publish-featured|--refresh-metadata|--sync-featured|--sync-manifest)
    if [[ "$#" -gt 1 ]]; then
      usage >&2
      exit 2
    fi
    ;;
  --add|--exclude|--sync-photos)
    shift
    if [[ "$#" -eq 0 ]]; then
      usage >&2
      exit 2
    fi
    if [[ "$action" == "--sync-photos" ]]; then
      selected_photo_paths=("$@")
    fi
    ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

trap on_exit EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ "$action" != "--sync-manifest" && "$action" != "--sync-featured" ]]; then
  load_target_directories
  load_excluded_directories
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

if [[ "$action" == "--exclude" ]]; then
  if [[ ! -d "$photo_root" ]]; then
    echo "Windows photo root is unavailable in WSL: $photo_root" >&2
    exit 1
  fi

  exclusions=()
  for directory in "$@"; do
    validate_excluded_directory "$directory"
    top_level=${directory%%/*}
    if ! target_is_configured "$top_level"; then
      echo "Cannot exclude a subfolder outside the configured photo folders: $directory" >&2
      exit 1
    fi
    if [[ ! -d "$photo_root/$directory" ]]; then
      echo "Cannot exclude missing photo subfolder: $photo_root/$directory" >&2
      exit 1
    fi
    if excluded_is_configured "$directory"; then
      echo "Already excluded: $directory"
      continue
    fi
    duplicate=false
    for exclusion in "${exclusions[@]}"; do
      if [[ "$exclusion" == "$directory" ]]; then
        duplicate=true
        break
      fi
    done
    if [[ "$duplicate" == false ]]; then
      exclusions+=("$directory")
    fi
  done

  if [[ "${#exclusions[@]}" -eq 0 ]]; then
    echo "No new subfolders were excluded. Nothing changed."
    exit 0
  fi

  mkdir -p -- "$(dirname -- "$exclude_config_file")"
  for directory in "${exclusions[@]}"; do
    printf '%s\n' "$directory" >> "$exclude_config_file"
    echo "Excluded photo subfolder: $directory"
  done
  echo "Saved locally in: $exclude_config_file"
  echo "No backend connection was made. The next publish removes these paths from production only."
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
if [[ "$action" == "--ui" ]]; then
  if [[ ! -d "$photo_root" ]]; then
    echo "Windows photo root is unavailable in WSL: $photo_root" >&2
    exit 1
  fi
  for directory in "${target_directories[@]}"; do
    if [[ ! -d "$photo_root/$directory" ]]; then
      echo "Required photo folder is missing: $photo_root/$directory" >&2
      exit 1
    fi
  done
  set_generator_excluded_directories
  printf -v publisher_included_directories '%s\n' "${target_directories[@]}"
  publisher_included_directories=${publisher_included_directories%$'\n'}
  echo "Starting local publisher UI"
  echo "  Photo root: $photo_root"
  echo "  State: $state_directory"
  IMAGE_DIRECTORY=$photo_root \
  GENERATOR_STATE_DIRECTORY=$state_directory \
  GENERATOR_EXCLUDED_DIRECTORIES=$generator_excluded_directories \
  PUBLISHER_INCLUDED_DIRECTORIES=$publisher_included_directories \
  PUBLISHER_PROJECT_DIRECTORY=$project_directory \
    pnpm --dir "$project_directory/infra/publisher-ui" start
  exit $?
fi
if [[ "$action" == "--publish-featured" || "$action" == "--refresh-metadata" || "$action" == "--sync-featured" ]]; then
  if [[ ! -d "$photo_root" ]]; then
    echo "Windows photo root is unavailable in WSL: $photo_root" >&2
    exit 1
  fi
  echo "Local ${action#--} preflight"
  echo "  Mode: $action"
  echo "  Photo root: $photo_root"
  if [[ "${#excluded_directories[@]}" -eq 0 ]]; then
    echo "  Excluded subfolders: none"
  else
    echo "  Excluded subfolders (${#excluded_directories[@]}):"
    for directory in "${excluded_directories[@]}"; do
      echo "    $directory"
    done
  fi
  set_generator_excluded_directories
fi

if [[ "$action" == "--sync-photos" ]]; then
  set_generator_excluded_directories
  for photo in "${selected_photo_paths[@]}"; do
    if [[ "$photo" == /* || "$photo" == *\\* || "$photo" == *$'\n'* || "$photo" == *$'\r'* || "$photo" == *//* || "$photo" == .* || "$photo" == */.* ]]; then
      echo "Invalid root-relative photo path: $photo" >&2
      exit 1
    fi
    selected_path=${photo%/}
    if ! target_is_configured "${selected_path%%/*}" || path_is_excluded "$selected_path"; then
      echo "Photo is outside the included folders or is excluded: $photo" >&2
      exit 1
    fi
    if [[ -d "$photo_root/$photo" ]]; then
      continue
    fi
    case "${photo,,}" in
      *.jpg|*.jpeg|*.png|*.webp|*.avif|*.gif) ;;
      *) echo "Unsupported photo path: $photo" >&2; exit 1 ;;
    esac
    if [[ ! -f "$photo_root/$photo" ]]; then
      echo "Photo file or directory is missing: $photo_root/$photo" >&2
      exit 1
    fi
  done
  printf 'Selected photo or directory: %s\n' "${selected_photo_paths[@]}"
fi

if [[ "$action" != "--sync-manifest" && "$action" != "--sync-featured" && "$action" != "--publish-featured" && "$action" != "--refresh-metadata" && "$action" != "--ui" && "$action" != "--sync-photos" ]]; then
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
  if [[ "${#excluded_directories[@]}" -eq 0 ]]; then
    echo "  Excluded subfolders: none"
  else
    echo "  Excluded subfolders (${#excluded_directories[@]}):"
    for directory in "${excluded_directories[@]}"; do
      echo "    $directory"
    done
  fi
  echo "  Unconfigured top-level folders are also excluded"

  set_generator_excluded_directories

  for directory in "${target_directories[@]}"; do
    source_directory="$photo_root/$directory"
    if [[ ! -d "$source_directory" ]]; then
      echo "Required photo folder is missing: $source_directory" >&2
      exit 1
    fi
  done

  if [[ "$action" == "--check" ]]; then
    run_local_manifest_check
    echo "Read-only check complete. No backend connection was made and nothing was changed."
    exit 0
  fi

  total=0
  for directory in "${target_directories[@]}"; do
    source_directory="$photo_root/$directory"
    count=0
    while IFS= read -r -d '' source_file; do
      relative_file=${source_file#"$photo_root/"}
      if path_is_excluded "$relative_file"; then
        continue
      fi
      count=$((count + 1))
    done < <(find "$source_directory" -type f \( \
      -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.png' -o \
      -iname '*.webp' -o -iname '*.avif' -o -iname '*.gif' \
    \) -print0)
    total=$((total + count))
    printf '  %-12s %5d supported photos\n' "$directory" "$count"
  done
  echo "  Total: $total supported photos"

  if [[ "$action" == "--publish" ]]; then
    plan_output=$(run_append_publish_plan)
    printf '%s\n' "$plan_output"
    new_count=$(printf '%s\n' "$plan_output" | awk -F= '/^PUBLISH_NEW_COUNT=/{print $2}')
    if [[ "$new_count" == "0" ]]; then
      echo "No new photos to publish. No backend connection was made."
      exit 0
    fi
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
  for command in ssh; do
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
export GENERATOR_EXCLUDED_DIRECTORIES=$generator_excluded_directories
export GENERATOR_BACKEND_URL
export GENERATOR_LOG_LEVEL=${GENERATOR_LOG_LEVEL:-debug}
export SITE_PASSWORD
export VIPS_NOVECTOR=1

if [[ "$action" == "--sync-manifest" ]]; then
  echo "Refreshing the local production manifest from the authoritative catalog."
  pnpm --dir "$project_directory/generator" run sync-manifest
  echo "Local production manifest refreshed."
  print_refreshed_local_comparison
  exit 0
fi

if [[ "$action" == "--sync-featured" ]]; then
  export IMAGE_DIRECTORY=$photo_root
  echo "Importing the current production featured selection."
  pnpm --dir "$project_directory/generator" run sync-featured
  echo "Current production featured selection saved to $photo_root/featured.json"
  exit 0
fi

if [[ "$action" == "--refresh-metadata" ]]; then
  export IMAGE_DIRECTORY=$photo_root
  pnpm --dir "$project_directory/generator" run refresh-metadata
  pnpm --dir "$project_directory/generator" run sync-manifest
  exit 0
fi

if [[ "$action" == "--publish-featured" ]]; then
  unset GENERATOR_PUBLISH_MODE
  echo "Starting forced homepage featured publication from featured.json."
  export IMAGE_DIRECTORY=$photo_root
  pnpm --dir "$project_directory/generator" run publish-featured
  publication_succeeded=1
  manifest_synchronized=1
  echo "Homepage featured settings updated from featured.json."
  exit 0
elif [[ "$action" == "--publish" ]]; then
  GENERATOR_PUBLISH_MODE=append
  echo "Starting append publication for new photos only."
elif [[ "$action" == "--sync-photos" ]]; then
  GENERATOR_PUBLISH_MODE=photos
  target_directories=("${selected_photo_paths[@]}")
  echo "Starting synchronization of selected photos only."
else
  GENERATOR_PUBLISH_MODE=full
  echo "Starting full authoritative synchronization (add, update, remove)."
fi
export GENERATOR_PUBLISH_MODE
export IMAGE_DIRECTORY=$photo_root

pnpm --dir "$project_directory/generator" run publish "${target_directories[@]}"
publication_succeeded=1
manifest_synchronized=1
echo "Local production manifest updated from the delta response."
