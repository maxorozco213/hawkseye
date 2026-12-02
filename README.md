# Photo Portfolio

A private, server-rendered photo portfolio with authenticated albums and atomic
photo publication. Astro renders the site, Go protects the data, and Node/Sharp
processes the photo library.

## Runtime architecture

```text
browser -> Cloudflare Tunnel -> Nginx -> Astro SSR -> Go API -> Postgres
                                  |             |          -> Garage
                                  +-- /media/* -+

Windows photo library -> WSL one-shot publisher -> SSH tunnel -> Go API
./imports             -> Node/Sharp watch generator ----------^

Docker logs -> Alloy -> System Health Hub
```

| Component       | Responsibility                                                 |
| --------------- | -------------------------------------------------------------- |
| Nginx           | Route pages to Astro and media directly to Go                  |
| Astro and React | Render pages and provide gallery interactions                  |
| Go              | Authenticate requests and serve catalog and media APIs         |
| Postgres        | Store the catalog, generation state, and publication lease     |
| Garage          | Store originals and generated WebP thumbnails                  |
| Node and Sharp  | Scan photos, build thumbnails, and publish catalog generations |
| Alloy           | Send Docker logs to System Health Hub                          |

Photo bytes never enter the Astro build. A failed generation never replaces
the active catalog. Production uses the WSL publisher, so its watch generator
remains installed but stopped.

## Requirements

| Tool                        | Used for                                      |
| --------------------------- | --------------------------------------------- |
| Docker Engine and Compose   | Local and production services                 |
| Node.js 26 and pnpm 12      | Frontend, generator, and WSL publisher checks |
| Go 1.27                     | Backend checks outside Docker                 |
| WSL, OpenSSH, and Tailscale | Publishing the Windows photo library          |
| Cloudflare Tunnel           | Public production ingress                     |
| `rsync`                     | Optional watch-mode import transfer           |

Local development runs without an `.env` file. Compose supplies development
credentials, including the site password `local`. Use an ignored root `.env`
to override defaults. Production requires explicit values for every core variable.

| Core variable          | Local default     | Purpose                              |
| ---------------------- | ----------------- | ------------------------------------ |
| `POSTGRES_USER`        | `photo_portfolio` | Database user                        |
| `POSTGRES_PASSWORD`    | `local` | Database password                    |
| `POSTGRES_DB`          | `photo_portfolio` | Database name                        |
| `SITE_PASSWORD`        | `local` | Owner and publisher credential       |
| `ACCESS_COOKIE_SECRET` | Fixed dev value | Stable cookie secret; 32+ characters |
| `GARAGE_ACCESS_KEY`    | Fixed dev value | Garage S3 access key                 |
| `GARAGE_SECRET_KEY`    | Fixed dev value | Garage S3 secret                     |
| `GARAGE_RPC_SECRET`    | Fixed dev value | Garage RPC secret; 64 hex characters |
| `GARAGE_ADMIN_TOKEN`   | Fixed dev value | Garage administration token          |
| `GARAGE_METRICS_TOKEN` | Fixed dev value | Garage metrics token                 |

Important production variables:

| Production variable                 | Requirement                                        |
| ----------------------------------- | -------------------------------------------------- |
| `CLOUDFLARE_TUNNEL_TOKEN`           | Cloudflare Tunnel token                            |
| `SYSTEM_HEALTH_HUB_CONNECTION_URL`  | Alloy log destination                              |
| `SYSTEM_HEALTH_HUB_API_KEY`         | Alloy bearer token                                 |
| `PHOTO_PORTFOLIO_BACKEND_IMAGE`     | Backend image pinned by digest                     |
| `PHOTO_PORTFOLIO_GENERATOR_IMAGE`   | Generator image pinned by digest                   |
| `PHOTO_PORTFOLIO_FRONTEND_IMAGE`    | Astro image pinned by digest                       |
| `PHOTO_IMPORT_DIRECTORY`            | Watch import path; defaults to `./imports`         |
| `PHOTO_PORTFOLIO_BACKEND_BIND_PORT` | Private publisher port; defaults to `44000`        |
| `HOST_GID`                          | Album access file group; defaults to `1000`        |
| `GENERATOR_LOG_LEVEL`               | `info` by default; use `debug` for photo events    |
| `ALLOY_HOST_LABEL`                  | Log host label; defaults to `photo-portfolio-prod` |

CI injects the three image values. Manual deployments must set them in `.env`
or the shell environment.

For production, generate separate values for every secret. `openssl rand -hex 32` creates a
suitable cookie secret. Never commit `.env` or `config/album-access.json`.

## Development

```bash
mkdir -p imports config
./scripts/docker-up.sh --build -d
```

| Target                      | Address                         |
| --------------------------- | ------------------------------- |
| Portfolio                   | `http://localhost:8080`         |
| Backend health              | `http://localhost:4000/healthz` |
| Postgres                    | `127.0.0.1:5432`                |
| Garage S3 API               | `127.0.0.1:3900`                |
| pgAdmin (`uploads` profile) | `http://localhost:5454`         |

Log in with `local` at `/access/login` (or your overridden `SITE_PASSWORD`). The generator reconciles `./imports`,
stores progress in `generator_state`, and watches for stable changes.

Readiness is available without login at `/healthz` through the frontend and
directly on the backend. It checks PostgreSQL connectivity and access to the
Garage bucket, returning JSON service statuses with HTTP 200 when ready or
503 when degraded. The frontend also checks backend reachability. Point System
Health Hub at `http://portfolio-host:5000/healthz` (or the public `/healthz` URL), not
the homepage/login page. Deploy the matching Hub poller update to display
dependency failures as **Degraded**.

The backend exits with an error if database initialization fails. Production's
existing `restart: unless-stopped` policy retries startup, including after a
host reboot; the process no longer serves an empty fallback catalog. Database
configuration/migration failures also prevent startup and must be corrected.

Useful logs:

```bash
docker compose logs -f backend generator
```

The generator emits structured JSON. `info` reports lifecycle, targeted scope,
scan/generation progress, publication, and failures. Set
`GENERATOR_LOG_LEVEL=debug` for per-photo scan, media, and staging events.

Local Alloy log collection is opt-in so normal development does not require a
remote Loki instance. To enable it, point `SYSTEM_HEALTH_HUB_CONNECTION_URL`
at the SystemHealthHub Loki-compatible ingestion endpoint and start the
`observability` Compose profile:

```bash
SYSTEM_HEALTH_HUB_CONNECTION_URL=http://host.docker.internal:5000/api/ingest/loki \
SYSTEM_HEALTH_HUB_API_KEY=local-test-key \
COMPOSE_PROFILES=observability ./scripts/docker-up.sh --build -d
```

The local collector filters for the `photo-portfolio-dev` Compose project and
uses the System Health Hub API key as a bearer token. Its default URL targets
the hub ingestion endpoint on port `5000` of the Docker host. The hub stores
frontend, backend, generator, and other Docker services as separate streams.

Set `PORTFOLIO_SITE_NAME` in the root `.env` to customize the site header.

## Local WSL publisher

Production photos come from a one-shot publisher in WSL. The production watch
generator remains stopped while this workflow owns the catalog.

### Publisher setup

```bash
pnpm --dir generator install --frozen-lockfile
export LOCAL_PUBLISH_SSH_TARGET=deploy@portfolio-host
export LOCAL_PHOTO_ROOT="/path/to/photo-library"
ssh "$LOCAL_PUBLISH_SSH_TARGET" true
./scripts/publish-local-photos.sh --add Travel
```

The WSL shell must reach the production tailnet and resolve the configured SSH host.
The publisher uses normal OpenSSH, not the `tailscale ssh` command.

Optional alias:

```bash
alias publish-photos="$(printf '%q' "$PWD/scripts/publish-local-photos.sh")"
```

| Command                                     | Result                                              |
| ------------------------------------------- | --------------------------------------------------- |
| `publish-photos --ui`                       | Open the local visual publisher control panel       |
| `publish-photos` or `--check`               | Offline counts against the cached manifest          |
| `publish-photos --sync-manifest`            | Refresh the manifest and print a local comparison   |
| `publish-photos --sync-featured`            | Import the current production featured selection    |
| `publish-photos --publish`                  | Append only new photos; no-op offline when none     |
| `publish-photos --full-sync`                 | Authoritative additions, updates, and removals      |
| `publish-photos --publish-featured`          | Force local `featured.json` onto the homepage       |
| `publish-photos --refresh-metadata`          | Backfill production capture dates and EXIF metadata |
| `publish-photos --add Oregon "New York"`    | Add top-level folders locally                       |
| `publish-photos --exclude "Travel/Private"` | Exclude a subtree locally                           |

Select each top-level folder with `--add`. Only selected folders are included.

`publish-photos --ui` starts a control panel on `127.0.0.1` and opens it in
the default browser. Its folder tree mirrors the configured local photo
directories while hiding excluded subtrees. Select and order featured photos
from lazy thumbnails, then save `featured.json` or save and publish it. The
panel automatically imports the current production selection when no local
`featured.json` exists, and the Featured tray displays those photos as ordered
thumbnails. The import can also be run again from the panel or with
`publish-photos --sync-featured`. The
Publisher tab exposes the existing check, manifest sync, append publish, full
sync, metadata refresh, and featured publish actions. Every production write
shows a confirmation before it runs. Opening the UI alone does not connect to
production.

| Publisher variable                | Default                                               | Purpose                          |
| --------------------------------- | ----------------------------------------------------- | -------------------------------- |
| `SITE_PASSWORD`                   | Root `.env`                                           | Production owner credential      |
| `LOCAL_PHOTO_ROOT`                | Root `.env` or environment | Windows photo library            |
| `LOCAL_GENERATOR_STATE_DIRECTORY` | `.local/generator-state`                              | State and manifest directory     |
| `LOCAL_PHOTO_DIRECTORY_FILE`      | `.local/publisher-directories`                        | Added top-level folders          |
| `LOCAL_PHOTO_EXCLUDE_FILE`        | `.local/publisher-excludes`                           | Excluded subtrees                |
| `LOCAL_PUBLISH_SSH_TARGET`        | Root `.env` or environment                                    | SSH tunnel target                |
| `LOCAL_PUBLISH_LOCAL_PORT`        | `44000`                                               | Local tunnel port                |
| `LOCAL_PUBLISH_REMOTE_PORT`       | `44000`                                               | Production backend port          |
| `GENERATOR_BACKEND_URL`           | Unset                                                 | Private direct URL; bypasses SSH |
| `GENERATOR_LOG_LEVEL`             | `debug`                                               | Publisher log detail             |

Normal workflow:

```bash
publish-photos --sync-manifest
publish-photos --check
publish-photos --publish
publish-photos --check
```

`--check` never connects to production. A missing cache reports new and removal
counts as unknown. `--sync-manifest` remains read-only and skips its local
comparison when the Windows photo root is unavailable. `--publish` stages only
paths absent from the cached revision; with zero new paths it exits before
credentials, SSH, HTTP, or lease work. A path-only legacy manifest must be
refreshed before publishing.

`--full-sync` uses file size, modified/created timestamps, and sidecar metadata
signatures to avoid opening unchanged images. It stages changed/new paths and
every production path missing from the included local tree, including excluded
subtrees. Exclusions keep local files but omit them from the authoritative
local set, so full sync removes their production rows.

`--publish-featured` manually triggers the paused `featured.json` watcher
behavior. It updates only homepage featured settings; it does not scan, upload,
or remove catalog photos.

`--refresh-metadata` performs a resumable metadata-only production backfill.
It reads local EXIF, requires each local source fingerprint to match production,
and does not upload originals or thumbnails. A sidecar `date` takes precedence
over the camera capture time. Normal publications extract the same metadata for
new and changed photos automatically.

`--exclude` skips one root-relative subtree. The next full sync removes matching
catalog rows and Garage objects but never deletes local files. Remove the entry
from `.local/publisher-excludes` to include the subtree again, then run
`--full-sync`.

The local manifest is atomically merged from the successful delta response. If
that merge fails, correct the local error and run `--sync-manifest` before
retrying. The backend rejects stale revisions with a conflict.

The backend allows one publisher through a five-minute renewable lease. A
second publisher exits before uploading. Successful publication activates one
atomic delta and advances the catalog revision.

The production backend stays on host loopback port `44000`. The publisher opens
and closes its own tunnel. Never expose port `44000` or `/private/v1/*` through
public ingress.

Harmless publisher verification uses temporary files and fake local services:

```bash
pnpm --dir generator test
(cd backend && GOCACHE=/tmp/photo-portfolio-go-cache go test ./...)
pnpm --dir generator run typecheck
bash -n scripts/publish-local-photos.sh
# Requires Nginx with the auth_request module; override its path with NGINX_BINARY.
python3 -B -m unittest discover -s infra/nginx/tests -v
```

These commands do not use the deployment host, production URLs, credentials, tunnels,
or volumes.

## Watch-mode generator

Local development and optional watch mode use the import tree as their source.
This tree is not production authority while the WSL publisher is active. A
host-side transfer can copy files into `PHOTO_IMPORT_DIRECTORY` without writing
directly to Garage or Postgres.

```bash
rsync -a --no-owner --no-group --partial --protect-args --info=progress2 \
  --exclude='/private/***' --dry-run \
  /path/to/photo-library/ user@host:/path/to/photo-portfolio/imports/
```

Remove `--dry-run` to copy. Add `--delete-delay` only after reviewing the
source and excludes; it removes remote files missing from the source. The
`scripts/photo-sync.conf.example` file documents the SSH, source, destination,
and exclude values; keep populated config and any host wrapper local.

After files arrive, the generator watches `/imports`, debounces changes, and
compares per-directory metadata before opening image contents. It fingerprints
the image plus sidecar metadata, reuses media for unchanged or moved photos,
uploads changed originals/thumbnails to Garage, and stages catalog rows through
the Go/Postgres API. Each changed scope publishes atomically; until publication
the previous catalog remains active, and failures record `lastError` without
replacing it. The `generator_state` volume stores the manifest and in-progress
generation, so keep it across restarts; deleting it forces a full reconciliation.

## Import format

Folders become hierarchical albums, including a folder named `featured`. The
home page selection comes from the local-only `featured.json` file at the import
root. Selected photos appear newest capture date first, regardless of configuration
order; photos without capture dates appear last. The `/recents/` page shows the
last 100 photos first published to the catalog, newest first, across all accessible
albums. Updating existing photos does not change their first-publication time:

```text
imports/
├── featured.json
├── street/night-market.jpg
└── portraits/person.jpg
```

```json
["street/night-market.jpg", "portraits/person.jpg"]
```

Entries are source-relative image paths. Invalid or missing entries are skipped
and logged; a missing or malformed file publishes an empty home selection.

Supported extensions are JPG/JPEG, PNG, WebP, AVIF, and GIF. Sharp validates
the actual format, decodes the pixels, records dimensions, and creates a
bounded 1600px WebP thumbnail. A sidecar can be named `photo.jpg.json` or
`photo.json`:

```json
{
  "title": "Night Market",
  "alt": "People walking through a night market",
  "date": "2026-07-04",
  "location": "Example City, Example State",
  "type": "street",
  "tags": ["night", "city"],
  "albums": ["after-dark"],
  "metadata": { "camera": "Fujifilm X-T5" }
}
```

## Production

The `photo-portfolio-prod` Compose project runs Nginx, Astro, Go, Postgres,
Garage, Alloy, and Cloudflare Tunnel. The deploy wrapper keeps the generator
stopped and retains its container and state volume.

```bash
./scripts/prod-docker-up.sh --pull
```

`--pull` is the default and uses the configured image references. Use digest
references for immutable deployments. Use `--build` only to build production
images on the host.

Cloudflare sends traffic to Nginx at `frontend:4321`. Nginx sends pages to
Astro and media to Go. The private backend publisher port remains on host
loopback `44000`.

Alloy reads the Docker socket and sends only `photo-portfolio-prod` logs to
System Health Hub. Treat Docker socket access and its API key as host-level
credentials. Production includes Fedora CoreOS and SELinux volume settings.

### Automated deployment over Tailscale

Run the GitHub Actions workflow `Build, publish, and deploy containers` from
`master`. It builds three images, records their digests, joins the tailnet, and
deploys the exact revision through Tailscale SSH.

| Requirement     | Configuration                                                               |
| --------------- | --------------------------------------------------------------------------- |
| Production host | Online in the tailnet with Tailscale SSH enabled                            |
| OAuth client    | Writable `auth_keys` scope and permission for `tag:runner`                  |
| Tailnet policy  | Allow `tag:runner` to reach the host and SSH as the configured deployment user                      |
| GitHub secrets  | `TS_OAUTH_CLIENT_ID`, `TS_OAUTH_SECRET`, `TS_DEPLOY_HOST`, `TS_DEPLOY_PATH`, `TS_DEPLOY_USER` |
| Remote checkout | Clean `master` checkout at `TS_DEPLOY_PATH`                                 |
| Remote user     | `TS_DEPLOY_USER`, with Docker access or passwordless sudo                             |

Configure the deploy account’s SSH client to select its repository key for
`github.com` and verify GitHub’s host key in `~/.ssh/known_hosts`. The workflow does not run the migration smoke
test.

To return source authority to the watch generator, first synchronize
`/imports`. Then recreate the service:

```bash
docker compose -f docker-compose.prod.yml \
  up -d --no-build --no-deps --force-recreate generator
```

## Migration and rollback

Embedded Postgres migrations add immutable media keys, fingerprints, album
paths, staged generations, and the publication lease. Existing Garage keys and
active catalog rows remain readable. Migration `0007` only adds the lease
table, which older binaries ignore during rollback.

### Rollback

1. Stop the generator if its source state is suspect.
2. Deploy the previous revision with its matching three image digests.
3. Before binaries older than migration `0005`, add
   `featured BOOLEAN NOT NULL DEFAULT FALSE` to `photos` and
   `generation_photos`. Historical selections cannot be restored.
4. Keep `auth_db_data`, `garage_data`, and `generator_state`. Never delete data
   volumes to roll back code.

See [docs/ssr-migration.md](docs/ssr-migration.md) for the cutover checklist,
restart guarantees, and removal notes.

Other project documentation:

- [backend/README.md](backend/README.md) — Go API routes, authentication,
  media resolution, migrations, and backend checks.
- [docs/design-issues.md](docs/design-issues.md) — ownership and consistency
  boundaries.
- [docs/ssr-migration.md](docs/ssr-migration.md) — deployment, photo sync,
  restart, logging, rollback, and cutover runbook.

## Verification

Frontend and generator tests use Vitest and live in `frontend/tests/` and
`generator/tests/`, respectively. Frontend tests mirror the source directory
structure; shared setup and Astro declarations also live in `frontend/tests/`.
Go backend tests use `go test` alongside their packages.

Backend:

```bash
cd backend
go test ./...
go build ./...
```

Generator:

```bash
cd generator
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test
```

Frontend:

```bash
cd frontend
pnpm install --frozen-lockfile
pnpm run lint
pnpm run typecheck
pnpm test
pnpm run build
```

CI runs backend tests/builds, generator typecheck/tests, and Astro lint,
typecheck, tests, and SSR build. The generator restart tests assert that an
unchanged library performs no second original upload or thumbnail generation.

### Exposure checks

The free TruffleHog CLI scans committed file contents and commit messages with
credential verification disabled. Project checks also inspect commit emails,
private paths (including Superpowers and environment files), workstation paths,
private IPv4 addresses, SSH targets, EXIF image metadata, and production
credential settings. Findings show Git object IDs and categories. To locate
a flagged file locally, run `git ls-tree -r COMMIT | grep OBJECT_ID`.

Enable the pre-commit check in a fresh Linux x86-64 checkout:

```bash
bash scripts/install-trufflehog.sh "$HOME/.local/bin"
git config --local core.hooksPath .githooks
```

Use your GitHub noreply email for public commits. To check an outgoing range
manually, run `python3 scripts/check-exposure.py --base origin/master`.
Omit `--base` to check the entire branch before its first publication.
`--snapshot` checks the current commit only. The `pre-commit` hook runs
`--staged`, which checks files that differ from `HEAD` in the index and the
configured author and committer emails. The `commit-msg` hook runs `--message`
on the pending commit message, since it does not exist yet during pre-commit.
It also rejects AI tool attribution in that message (`Co-Authored-By: Claude`,
`Generated with [Claude Code]`, `Claude-Session:`); `.claude/settings.json`
turns that attribution off in Claude Code for every clone.

Generic patterns cannot know your own hostnames, names, or folder names. List
those in `.git/info/exposure-denylist`, one per line (case-insensitive, `#`
comments allowed). The file is inside `.git`, so it is never committed, and
both hooks block any staged file or message that contains an entry.

The check runs only locally, through these hooks, so it stops an exposure
before the commit exists. There is no CI exposure job: by the time CI runs,
a commit is already on GitHub, and on a public repository that is too late.
Enable the hooks in every clone you commit from.

## Access and media routes

All routes except `/healthz` and `/access/*` require authentication.

| Credential or grant | Access                                             |
| ------------------- | -------------------------------------------------- |
| `SITE_PASSWORD`     | Unrestricted owner, admin, and generator access    |
| `albums: ["path"]`  | One album subtree; ancestors appear for navigation |
| `homeOnly: true`    | Featured home selection without navigation         |
| `allAlbums: true`   | Read-only access to every album and media object   |

Scoped passwords live in ignored `config/album-access.json`. Every signed-in
visitor can view the featured selection. `ACCESS_COOKIE_SECRET` signs browser
cookies and must remain stable across backend restarts.

### Access data model

Album permissions use the canonical slug generated from each import directory.
The same value is stored in Postgres and compared with `grant.albums[]`; the
frontend never reads the password file or performs the authorization query.

| Layer              | Example value                                    | Role                                                                 |
| ------------------ | ------------------------------------------------ | -------------------------------------------------------------------- |
| Import directory   | `imports/client-photos/photo.jpg`                | Source folder scanned by the generator                               |
| Catalog album path | `client-photos`                                  | Normalized value in `albums.path` and `photos.filesystem_album_path` |
| Access grant       | `"albums": ["client-photos"]`                    | Album-subtree permission for a scoped password                       |
| All-albums grant   | `"allAlbums": true`                              | Portfolio-wide read/media access without admin access                |
| Runtime principal  | `albums = {"client-photos"}`                     | Backend authorization state carried by the access cookie             |
| Frontend response  | `albums`, `children`, `photos`, `showNavigation` | Already-filtered data Astro renders                                  |

```mermaid
flowchart LR
    subgraph Local["Local machine"]
        I["Photo folder tree"] -->|slugged album paths| G[Generator]
        G -->|Sharp| T["1600px WebP thumbnails<br/>reused when unchanged"]
    end
    B[Browser] -->|access cookie| SSR["Astro SSR"]
    B -->|"/media/* via Nginx"| A["Go auth middleware"]
    SSR -->|forwarded cookie| A
    G -->|"publish over SSH tunnel<br/>SITE_PASSWORD"| A
    T -->|"upload with originals"| A
    A -->|principal + scoped SQL| DB[("Postgres catalog<br/>albums.path<br/>photos.filesystem_album_path")]
    A -->|filtered JSON<br/>showNavigation / albums / photos| SSR
    SSR -->|rendered HTML| B
    A -->|"store uploads<br/>authorized lookup"| M[Garage media]
```

`albums` values are folder paths, not absolute filesystem paths, URLs, or
photo filenames. For example, `imports/client-photos/2026/photo.jpg` becomes
`client-photos/2026`; granting `client-photos` includes that descendant. If only
`client-photos/2026` is granted, `client-photos` may be returned for navigation
but its other photos and children remain hidden. Scoped ancestor counts and
covers are derived only from permitted photos. `featured.json` is separate: it
selects home-page photos and does not define album grants.

Astro portfolio pages are `/`, `/albums/`, nested `/albums/.../`, and the
legacy `/search` redirect. Go serves the filtered catalog API at
`/api/v1/portfolio/*`, browser pagination at `/api/photos`, and authenticated,
cacheable `/media/original/...` and `/media/thumbnail/...` routes; object keys
are resolved through Postgres before Garage is opened.

Production Nginx caches featured thumbnails on disk in the
`featured_thumbnail_cache` volume (1 GiB limit, one-hour freshness, eviction after
24 hours without use). Every thumbnail request still performs an authenticated
backend HEAD check before a cached response can be used. Only photos currently
marked featured are cached; album-only thumbnails and originals pass through.
The cache key includes the current backend ETag, so changed media uses a new
cache entry. Browser responses keep their existing private cache policy.
`X-Thumbnail-Cache: MISS`, `HIT`, or `BYPASS` exposes the proxy cache result.
Apply this change by rebuilding the backend image and recreating the production
frontend service with the updated Compose configuration. The development Astro
server does not use this Nginx cache.

## License

The source code is available under the [MIT License](LICENSE). The hawk artwork
and favicon in `frontend/public/` and all photographs are not covered by that
license; all rights reserved.
