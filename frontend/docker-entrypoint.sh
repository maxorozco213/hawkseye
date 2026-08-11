#!/bin/sh
set -eu

HOST_UID="${HOST_UID:-}"
HOST_GID="${HOST_GID:-}"

if [ "$(id -u)" = "0" ] && [ -n "$HOST_UID" ] && [ -n "$HOST_GID" ]; then
  mkdir -p /app/node_modules /app/node_modules/.astro /app/node_modules/.vite /app/.astro /app/dist /app/src/content/photos /app/src/content/featured
  if [ -n "${PHOTO_SYNC_STATE_DIRECTORY:-}" ]; then
    mkdir -p "$PHOTO_SYNC_STATE_DIRECTORY"
    chown "$HOST_UID:$HOST_GID" "$PHOTO_SYNC_STATE_DIRECTORY" 2>/dev/null || true
  fi
  CI=true pnpm install --frozen-lockfile --store-dir /tmp/pnpm-store
  chown "$HOST_UID:$HOST_GID" /app/node_modules 2>/dev/null || true
  chmod 775 /app/node_modules 2>/dev/null || true
  chown -R "$HOST_UID:$HOST_GID" /app/node_modules/.astro /app/node_modules/.vite /app/.astro /app/dist /app/src/content 2>/dev/null || true
  exec su-exec "$HOST_UID:$HOST_GID" "$@"
fi

exec "$@"
