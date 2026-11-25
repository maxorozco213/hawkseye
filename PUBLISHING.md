# Photo publishing

## Overview

```text
Windows photo folders -> WSL script -> SSH tunnel -> Go API -> Postgres/Garage
                                      Node/Sharp generator
```

Production owns the catalog and a monotonic revision. The local production
manifest is a cache used for offline checks and revision-fenced writes.

## Local setup

Run in WSL:

```bash
cd /path/to/photo-portfolio
pnpm --dir generator install --frozen-lockfile
alias publish-photos="$(printf '%q' "$PWD/scripts/publish-local-photos.sh")"
```

Set `LOCAL_PHOTO_ROOT` to your photo library in the environment or the ignored
root `.env`. Select existing top-level folders with `publish-photos --add Travel`.

Publisher variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `SITE_PASSWORD` | root `.env` | Production publisher credential |
| `LOCAL_PHOTO_ROOT` | root `.env` or environment | Photo library root |
| `LOCAL_GENERATOR_STATE_DIRECTORY` | `.local/generator-state` | Local state and manifest |
| `LOCAL_PHOTO_DIRECTORY_FILE` | `.local/publisher-directories` | Added top-level folders |
| `LOCAL_PHOTO_EXCLUDE_FILE` | `.local/publisher-excludes` | Excluded subtrees |
| `LOCAL_PUBLISH_SSH_TARGET` | root `.env` or environment | SSH tunnel target |
| `LOCAL_PUBLISH_LOCAL_PORT` | `44000` | Local tunnel port |
| `LOCAL_PUBLISH_REMOTE_PORT` | `44000` | Backend port on the host |
| `GENERATOR_BACKEND_URL` | unset | Direct private URL; skips SSH |
| `GENERATOR_LOG_LEVEL` | `debug` | Generator log detail |
| `THUMBNAIL_VERSION` | `sharp-webp-v1` | Thumbnail compatibility version |

The script supplies `IMAGE_DIRECTORY`, `GENERATOR_STATE_DIRECTORY`,
`GENERATOR_EXCLUDED_DIRECTORIES`, and `GENERATOR_PUBLISH_MODE` to the Node
generator; set those only when invoking the generator directly.

Keep `.env`, the state directory, and publisher config files private. The
configured SSH target uses ordinary OpenSSH over Tailscale; it does not run
`tailscale ssh`.

## Commands

```bash
publish-photos --ui             # open the local visual control panel
publish-photos --sync-manifest  # download authoritative compact manifest
publish-photos --sync-featured  # import the production featured selection
publish-photos --check          # offline local/new/removal counts
publish-photos --publish        # append only new photos
publish-photos --full-sync      # authoritative add/update/remove
publish-photos --publish-featured # force the local featured.json selection
publish-photos --refresh-metadata # one-time EXIF refresh for the production catalog
publish-photos --add Oregon     # persist another top-level folder
publish-photos --exclude Travel/Private
```

The local control panel binds only to `127.0.0.1`. It reads originals directly
from `LOCAL_PHOTO_ROOT`, displays the configured folder hierarchy as a tree,
and creates cached WebP previews under `.local/publisher-ui`. It never moves or
copies originals. Featured selections are atomically saved to the existing
root `featured.json`. If that file is missing, the panel imports the production
selection and displays it as an ordered thumbnail tray. Production-writing actions require confirmation and run
through the same publisher commands as the CLI.

`--publish` reads the cached revision and stages only paths absent from the
manifest. With zero new paths it exits before credentials, SSH, HTTP, lease,
or database work. It never updates or deletes an existing production path.

`--full-sync` enumerates the included local tree, uses size/modified/created
metadata and sidecar signatures to skip unchanged image reads, and stages
additions, changed paths, and every production path absent locally. Exclusions
omit local files from the scan; in a full sync those omitted production paths
are removed from the catalog, while local files remain untouched.

`--publish-featured` reads the root `featured.json` and updates only the
homepage selection. It preserves the production title/subtitle and photo
catalog, but does require the normal production connection and lease. The file
is `<LOCAL_PHOTO_ROOT>/featured.json` and contains ordered source-relative paths.

`--refresh-metadata` reads EXIF from the local originals and updates only the
matching production rows. It requires an exact source fingerprint match, never
uploads image data, and preserves object keys, albums, titles, and publication
timestamps. Sidecar `date` values override EXIF `DateTimeOriginal`. The command
stores before-images in `.local/generator-state/metadata-refresh-before.jsonl`
and marks completed rows so an interrupted run can be retried safely. Focal
length values are rounded to whole millimeters; the remaining scalar EXIF tags
are stored as reported by the camera.
Missing/malformed files or invalid entries abort without changing production;
a valid empty array (`[]`) intentionally clears the selection.

`--sync-manifest` is read-only against production, writes the local manifest
atomically, and prints a local comparison when the photo root is available.
If a write succeeds but the local merge fails, correct the local error and run
`publish-photos --sync-manifest` before retrying.

Removing an exclusion means deleting its exact line from
`.local/publisher-excludes`, then running `--full-sync` (or `--publish` for
new-only additions). Exclusion values are root-relative, for example
`Travel/Private` or `Projects/Session/Raw`.

The backend allows one publication lease at a time; a second publisher fails
immediately. A stale catalog revision is rejected before delta staging and
requires `--sync-manifest`.

## Harmless verification

These commands use temporary files and fake HTTP/SSH services. They do not use
the deployment host, production URLs, credentials, tunnels, or production volumes:

```bash
pnpm --dir generator test
(cd backend && GOCACHE=/tmp/photo-portfolio-go-cache go test ./...)
pnpm --dir generator run typecheck
bash -n scripts/publish-local-photos.sh
git diff --check
```

Only run an integration database check with a separate Compose project,
test-only credentials, and a test volume. Never point `POSTGRES_TEST_URL` or
`GENERATOR_BACKEND_URL` at production.
