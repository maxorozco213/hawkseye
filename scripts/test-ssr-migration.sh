#!/usr/bin/env bash
set -euo pipefail

script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
project_directory=$(cd -- "$script_directory/.." && pwd)
cd "$project_directory"

for command in docker curl python3; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "$command is required for the SSR migration smoke test" >&2
    exit 1
  fi
done

import_directory=$(mktemp -d "${TMPDIR:-/tmp}/photo-portfolio-ssr-import.XXXXXX")
fixture_directory=$(mktemp -d "${TMPDIR:-/tmp}/photo-portfolio-ssr-fixture.XXXXXX")
project_name="photo-portfolio-ssr-smoke-$$"
base_port=$((18000 + ($$ % 1000)))
base_url=http://127.0.0.1:$base_port
backend_port=$((base_port + 1))
backend_url=http://127.0.0.1:$backend_port
password=ssr-smoke-password

export COMPOSE_PROJECT_NAME=$project_name
export SSR_SMOKE_PORT=$base_port
export SSR_SMOKE_BACKEND_PORT=$backend_port
export PHOTO_IMPORT_DIRECTORY=$import_directory
export POSTGRES_PASSWORD=ssr-smoke-postgres
export SITE_PASSWORD=$password
export GARAGE_ACCESS_KEY=ssr-smoke-access
export GARAGE_SECRET_KEY=ssr-smoke-secret
export GARAGE_RPC_SECRET=0123456789012345678901234567890101234567890123456789012345678901
export GARAGE_ADMIN_TOKEN=ssr-smoke-admin
export GARAGE_METRICS_TOKEN=ssr-smoke-metrics

compose() {
  docker compose -f docker-compose.yml -f docker-compose.test.yml "$@"
}

cleanup() {
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$import_directory"
  rm -rf -- "$fixture_directory"
}
trap cleanup EXIT

wait_for() {
  local description=$1
  shift
  local deadline=$((SECONDS + 120))
  while (( SECONDS < deadline )); do
    if "$@"; then
      return 0
    fi
    sleep 2
  done
  echo "Timed out waiting for $description" >&2
  compose ps >&2 || true
  compose logs --no-color --tail 100 frontend backend generator >&2 || true
  return 1
}

catalog_json() {
  curl --fail --silent --show-error \
    -H "X-Portfolio-Password: $password" \
    "$backend_url/private/v1/catalog/photos"
}

first_photo_field() {
  local field=$1
  python3 -c 'import json, sys; print(json.load(sys.stdin)["photos"][0].get(sys.argv[1], ""))' "$field"
}

photo_count() {
  python3 -c 'import json, sys; print(len(json.load(sys.stdin)["photos"]))'
}

catalog_source_is() {
  local expected=$1
  [[ "$(catalog_json | first_photo_field sourcePath)" == "$expected" ]]
}

catalog_is_empty() {
  [[ "$(catalog_json | photo_count)" == "0" ]]
}

state_is_published() {
  compose exec -T generator sh -c "test -f /state/generator-state.json && grep -q '\"published\": true' /state/generator-state.json"
}

catalog_fingerprint_differs() {
  local current
  current=$(catalog_json)
  [[ "$(first_photo_field fingerprint <<<"$current")" != "$before_fingerprint" ]]
}

echo "Building the Astro frontend, backend, and Sharp generator images..."
compose build frontend backend generator

echo "Creating an isolated image import..."
mkdir "$import_directory/albums"
compose run --rm --no-deps --volume "$fixture_directory:/output" generator \
  node --input-type=module -e \
  'import sharp from "sharp"; await sharp({ create: { width: 80, height: 60, channels: 3, background: "#336699" } }).jpeg().toFile("/output/photo.jpg")'
mv "$fixture_directory/photo.jpg" "$import_directory/albums/photo.jpg"
printf '["albums/photo.jpg"]\n' > "$import_directory/featured.json"

echo "Starting Postgres, Garage, Go, and Astro..."
compose up -d --no-build --wait --wait-timeout 180 db garage backend frontend
echo "Starting the generator..."
compose up -d --no-build --wait --wait-timeout 180 generator
wait_for "the initial generator publication" state_is_published

if [[ "$(curl --silent --output /dev/null --write-out '%{http_code}' "$base_url/api/v1/portfolio/home")" != "401" ]]; then
  echo "The Astro-to-Go portfolio API did not require authentication" >&2
  exit 1
fi
curl --fail --silent --show-error -H "X-Portfolio-Password: $password" "$base_url/" | grep -q 'site-header'
thumbnail_url=$(curl --fail --silent --show-error -H "X-Portfolio-Password: $password" "$base_url/" | sed -n 's/.*src="\(\/media\/thumbnail\/[^\"]*\)".*/\1/p' | head -n 1)
if [[ -z "$thumbnail_url" ]]; then
  echo "The SSR home page did not render a thumbnail URL" >&2
  exit 1
fi
curl --fail --silent --show-error -H "X-Portfolio-Password: $password" "$base_url$thumbnail_url" >/dev/null
if [[ "$(curl --silent --output /dev/null --write-out '%{http_code}' "$base_url$thumbnail_url")" != "401" ]]; then
  echo "The media route did not require authentication" >&2
  exit 1
fi

before_catalog=$(catalog_json)
before_original=$(first_photo_field originalKey <<<"$before_catalog")
before_fingerprint=$(first_photo_field fingerprint <<<"$before_catalog")

echo "Restarting the generator with unchanged input..."
compose restart generator >/dev/null
compose up -d --no-build --wait --wait-timeout 180 generator >/dev/null
wait_for "the post-restart generator state" state_is_published
after_restart=$(catalog_json)
[[ "$(first_photo_field originalKey <<<"$after_restart")" == "$before_original" ]]
[[ "$(first_photo_field fingerprint <<<"$after_restart")" == "$before_fingerprint" ]]

echo "Testing a move without re-uploading the asset..."
mkdir "$import_directory/moved"
mv "$import_directory/albums/photo.jpg" "$import_directory/moved/photo.jpg"
wait_for "the moved photo" catalog_source_is moved/photo.jpg
moved_catalog=$(catalog_json)
[[ "$(first_photo_field originalKey <<<"$moved_catalog")" == "$before_original" ]]

echo "Testing a changed photo with generation-scoped replacement..."
compose run --rm --no-deps --volume "$fixture_directory:/output" generator \
  node --input-type=module -e \
  'import sharp from "sharp"; await sharp({ create: { width: 100, height: 70, channels: 3, background: "#993366" } }).jpeg().toFile("/output/replacement.jpg")'
mv "$fixture_directory/replacement.jpg" "$import_directory/moved/photo.jpg"
wait_for "the changed photo" catalog_fingerprint_differs
changed_catalog=$(catalog_json)
[[ "$(first_photo_field originalKey <<<"$changed_catalog")" != "$before_original" ]]

echo "Testing deletion after publication..."
rm -- "$import_directory/moved/photo.jpg"
wait_for "the empty published catalog" catalog_is_empty

echo "SSR migration smoke test passed."
