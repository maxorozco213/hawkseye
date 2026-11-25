#!/usr/bin/env bash
# Install the Linux x86-64 CI scanner into the supplied bin directory.
set -euo pipefail
: "${1:?Pass an installation directory}"
if [[ "$(uname -sm)" != 'Linux x86_64' ]]; then
  echo "Use the upstream TruffleHog release for this platform." >&2
  exit 1
fi
destination=$1
version=3.100.1
archive="trufflehog_${version}_linux_amd64.tar.gz"
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
curl --fail --silent --show-error --location --retry 2 \
  "https://github.com/trufflesecurity/trufflehog/releases/download/v$version/$archive" -o "$temp/$archive"
(cd "$temp" && printf '%s  %s\n' b2460688116f29ce33f1afe16d14fef3fa3db928e74ba55a6c9fed392c60ad69 "$archive" | sha256sum --check -)
tar -xzf "$temp/$archive" -C "$temp" trufflehog
mkdir -p -- "$destination"
install -m 755 "$temp/trufflehog" "$destination/trufflehog"
