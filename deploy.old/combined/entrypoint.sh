#!/bin/sh
set -eu

backend_pid=''
nginx_pid=''

stop_services() {
  trap - TERM INT
  [ -z "$backend_pid" ] || kill -TERM "$backend_pid" 2>/dev/null || true
  [ -z "$nginx_pid" ] || kill -TERM "$nginx_pid" 2>/dev/null || true
  [ -z "$backend_pid" ] || wait "$backend_pid" 2>/dev/null || true
  [ -z "$nginx_pid" ] || wait "$nginx_pid" 2>/dev/null || true
}

trap 'stop_services; exit 0' TERM INT

su-exec portfolio:portfolio /usr/local/bin/photo-portfolio-api &
backend_pid=$!

nginx -g 'daemon off;' &
nginx_pid=$!

while kill -0 "$backend_pid" 2>/dev/null && kill -0 "$nginx_pid" 2>/dev/null; do
  sleep 1
done

status=0
if ! kill -0 "$backend_pid" 2>/dev/null; then
  wait "$backend_pid" || status=$?
  echo "Go API exited with status $status" >&2
else
  wait "$nginx_pid" || status=$?
  echo "Nginx exited with status $status" >&2
fi

stop_services
exit "$status"
