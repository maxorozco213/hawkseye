#!/bin/sh
set -eu

HOST_UID="${HOST_UID:-}"
HOST_GID="${HOST_GID:-}"

if [ "$(id -u)" = "0" ] && [ -n "$HOST_UID" ] && [ -n "$HOST_GID" ]; then
  mkdir -p /app/node_modules /app/node_modules/.astro /app/.astro
  chown "$HOST_UID:$HOST_GID" /app/node_modules 2>/dev/null || true
  chmod 775 /app/node_modules 2>/dev/null || true
  chown -R "$HOST_UID:$HOST_GID" /app/node_modules/.astro /app/.astro 2>/dev/null || true
  exec su-exec "$HOST_UID:$HOST_GID" "$@"
fi

exec "$@"
