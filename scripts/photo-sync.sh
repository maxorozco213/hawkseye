#!/usr/bin/env bash
set -euo pipefail

script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
config_file="$script_directory/photo-sync.conf"
dry_run=0
delete_remote=0

usage() {
  cat >&2 <<'EOF'
Usage: photo-sync.sh [--config FILE] [--dry-run] [--delete]

Copy the configured photo directory to the production import directory over SSH.

  --config FILE  Use FILE instead of scripts/photo-sync.conf
  --dry-run      Show changes without copying files
  --delete       Delete remote files missing from the source directory
  -h, --help     Show this help
EOF
}

while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --config)
      if [[ "$#" -lt 2 ]]; then
        echo "--config requires a file path" >&2
        exit 2
      fi
      config_file=$2
      shift 2
      ;;
    --dry-run)
      dry_run=1
      shift
      ;;
    --delete)
      delete_remote=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage
      exit 2
      ;;
  esac
done

if [[ ! -r "$config_file" ]]; then
  echo "Missing photo sync config: $config_file" >&2
  echo "Copy scripts/photo-sync.conf.example to that path and edit it." >&2
  exit 2
fi

# The config is intentionally a shell file so paths with spaces and a simple
# array of excluded directories can be written without another parser.
# shellcheck source=/dev/null
source "$config_file"

: "${SSH_TARGET:?SSH_TARGET is required in $config_file}"
: "${SOURCE_DIRECTORY:?SOURCE_DIRECTORY is required in $config_file}"
: "${REMOTE_IMPORT_DIRECTORY:?REMOTE_IMPORT_DIRECTORY is required in $config_file}"

SSH_PORT="${SSH_PORT:-22}"
SSH_IDENTITY_FILE="${SSH_IDENTITY_FILE:-}"
if ! declare -p EXCLUDED_DIRECTORIES >/dev/null 2>&1; then
  EXCLUDED_DIRECTORIES=()
fi

if ! command -v rsync >/dev/null 2>&1; then
  echo "rsync is required" >&2
  exit 1
fi
if ! command -v ssh >/dev/null 2>&1; then
  echo "ssh is required" >&2
  exit 1
fi
if [[ ! -d "$SOURCE_DIRECTORY" ]]; then
  echo "Source directory does not exist: $SOURCE_DIRECTORY" >&2
  exit 1
fi
if [[ ! "$SSH_PORT" =~ ^[0-9]+$ ]]; then
  echo "SSH_PORT must be a number: $SSH_PORT" >&2
  exit 2
fi

ssh_args=(-p "$SSH_PORT")
if [[ -n "$SSH_IDENTITY_FILE" ]]; then
  if [[ ! -r "$SSH_IDENTITY_FILE" ]]; then
    echo "SSH identity file is not readable: $SSH_IDENTITY_FILE" >&2
    exit 1
  fi
  ssh_args+=(-i "$SSH_IDENTITY_FILE")
fi

rsync_args=(
  --archive
  --no-owner
  --no-group
  --human-readable
  --partial
  --info=progress2
  --protect-args
  -e "ssh -p $SSH_PORT${SSH_IDENTITY_FILE:+ -i '$SSH_IDENTITY_FILE'}"
)

if [[ "$dry_run" -eq 1 ]]; then
  rsync_args+=(--dry-run)
fi
if [[ "$delete_remote" -eq 1 ]]; then
  rsync_args+=(--delete-delay)
fi

for excluded_directory in "${EXCLUDED_DIRECTORIES[@]}"; do
  excluded_directory="${excluded_directory#/}"
  excluded_directory="${excluded_directory%/}"
  [[ -n "$excluded_directory" ]] || continue
  rsync_args+=(--exclude="/$excluded_directory/***")
done

if [[ "$dry_run" -eq 1 ]]; then
  echo "Dry run: $SOURCE_DIRECTORY -> $SSH_TARGET:$REMOTE_IMPORT_DIRECTORY"
else
  echo "Preparing remote import directory: $SSH_TARGET:$REMOTE_IMPORT_DIRECTORY"
  remote_directory_quoted=$(printf "'%s'" "${REMOTE_IMPORT_DIRECTORY//\'/\'\\\'\'}")
  ssh "${ssh_args[@]}" "$SSH_TARGET" "mkdir -p -- $remote_directory_quoted"
  echo "Syncing photos: $SOURCE_DIRECTORY -> $SSH_TARGET:$REMOTE_IMPORT_DIRECTORY"
fi

rsync "${rsync_args[@]}" "$SOURCE_DIRECTORY/" "$SSH_TARGET:$REMOTE_IMPORT_DIRECTORY/"
