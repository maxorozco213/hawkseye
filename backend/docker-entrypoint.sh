#!/bin/sh
set -eu

GOMODCACHE="${GOMODCACHE:-/go/pkg/mod}"
GOCACHE="${GOCACHE:-/tmp/go-build}"

# Default to proxy-less module fetching (avoids blocked proxy.golang.org / sum.golang.org).
export GOPROXY="${GOPROXY:-direct}"
export GOSUMDB="${GOSUMDB:-off}"

HOST_UID="${HOST_UID:-}"
HOST_GID="${HOST_GID:-}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$GOMODCACHE" "$GOCACHE"

  # Seed module cache from the image so runtime doesn't need network.
  if [ -d /opt/go/pkg/mod ]; then
    if [ ! -d "$GOMODCACHE/github.com/jackc/pgx/v5@v5.5.4" ]; then
      cp -a /opt/go/pkg/mod/. "$GOMODCACHE/" 2>/dev/null || true
    fi
  fi

  if [ -n "$HOST_UID" ] && [ -n "$HOST_GID" ]; then
    chown -R "$HOST_UID:$HOST_GID" "$GOMODCACHE" "$GOCACHE" 2>/dev/null || true
    exec su-exec "$HOST_UID:$HOST_GID" "$@"
  fi
fi

exec "$@"
