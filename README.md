# Photo Portfolio

A private photo portfolio rendered by Astro at request time. Originals and
generated WebP thumbnails live in Garage; catalog and generation state live in
Postgres. A separate Node/Sharp service reconciles the import directory in the
background.

## Runtime architecture

```text
SMB client ── Tailscale ──> smb ── write ──> $PHOTO_IMPORT_DIRECTORY
                                                │ read-only
                                                ▼
                                      generator (Sharp + Chokidar)
                                         ├── originals/thumbnails ──> Garage
                                         ├── staged metadata ───────> Postgres
                                         └── atomic generation publish

browser ──> Astro SSR ──> Go JSON API ──> Postgres catalog
   │             │              └──────> Garage media objects
   └── React gallery ── /api/photos pagination and /media/*
```

Astro owns the portfolio page shell and server-side rendering. Go owns the
password gate, catalog queries, paginated JSON, and authenticated media
streaming; it renders HTML only for the access login. The browser hydrates the
existing React gallery for lightbox/search behavior and follows Go's
`/api/photos` links for later pages. Photo bytes are never copied into the
Astro build or bundled into client JavaScript. The generator never writes HTML
or frontend source files. A failed generation can upload unreferenced staging
objects, but the previously published catalog remains active until a complete
generation is published.

## Requirements

- Docker Engine with the Compose plugin
- A directory of supported images; development defaults to `./imports`, while
  production requires an existing absolute host path outside the checkout
- Node.js 22 and Go 1.26 only for local checks outside Docker
- `rsync` and SSH for the optional production import sync
- Tailscale on the production host and SMB client for private SMB uploads
- A Cloudflare Tunnel token for production

Create an ignored `.env` in the repository root:

```dotenv
POSTGRES_USER=photo_portfolio
POSTGRES_PASSWORD=replace-me
POSTGRES_DB=photo_portfolio
SITE_PASSWORD=replace-me
ACCESS_COOKIE_SECRET=replace-with-output-from-openssl-rand-hex-32
GARAGE_ACCESS_KEY=replace-me
GARAGE_SECRET_KEY=replace-me
GARAGE_RPC_SECRET=replace-with-a-64-character-hex-secret
GARAGE_ADMIN_TOKEN=replace-me
GARAGE_METRICS_TOKEN=replace-me
CLOUDFLARE_TUNNEL_TOKEN=replace-me
SMB_PASSWORD=replace-with-an-independent-random-password
```

Generate independent random values for every password, token, and secret. For
example, `openssl rand -hex 32` produces a suitable `ACCESS_COOKIE_SECRET`.
Both `.env` and `config/album-access.json` are ignored intentionally; never
commit either file or paste their real contents into issues or logs.

For manual production deployment, also set the three immutable image
references, the host path mounted into the generator, and the remote Loki push
URL:

```dotenv
PHOTO_PORTFOLIO_BACKEND_IMAGE=ghcr.io/your-org/photo-portfolio-backend@sha256:...
PHOTO_PORTFOLIO_GENERATOR_IMAGE=ghcr.io/your-org/photo-portfolio-generator@sha256:...
PHOTO_PORTFOLIO_FRONTEND_IMAGE=ghcr.io/your-org/photo-portfolio-frontend@sha256:...
PHOTO_IMPORT_DIRECTORY=/var/mnt/photo-portfolio-imports
SMB_UID=1000
GENERATOR_LOG_LEVEL=info
SYSTEM_HEALTH_HUB_CONNECTION_URL=https://health.example.com/api/ingest/loki
SYSTEM_HEALTH_HUB_API_KEY=replace-me
ALLOY_HOST_LABEL=photo-portfolio-prod
```

## Development

```bash
mkdir -p imports
./scripts/docker-up.sh --build -d
```

The site is available at `http://localhost:8080`. The backend, Postgres, and
Garage ports are otherwise bound to loopback. The generator performs an
initial reconciliation, stores durable progress in `generator_state`, and
watches the import tree for stable changes. See the [How photo sync works](#how-photo-sync-works)
section for the reconciliation and restart lifecycle.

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

## Local WSL publisher

The existing production generator remains in place, and its normal watch-mode
path is unchanged. A separate one-shot publisher can read the Windows photo
library directly through WSL. Its default top-level scopes are `California`,
`Family`, `Other`, `Travel`, and `Washington`. Other sibling folders, including
`$Temp`, are not scanned unless they are explicitly added.

The default command is read-only. It verifies the WSL path and prints a count
for every included folder:

```bash
./scripts/publish-local-photos.sh
```

Add one or more top-level folders from the command line (quote names containing
spaces):

```bash
publish-photos --add Oregon "New York"
publish-photos
```

`--add` validates that each folder exists, saves the additions in the ignored
`.local/publisher-directories` file, and exits without contacting the backend.
The following `publish-photos` command is still a read-only inventory check.
The original five scopes remain configured, duplicate additions are ignored,
and no `.bashrc` edit is needed for future folders.

The configured default root is:

```text
/mnt/c/path/to/photos
```

Override it with `LOCAL_PHOTO_ROOT` if the Windows library moves. Publisher
state is stored in the ignored `.local/generator-state` directory by default.

Publication is deliberately explicit. By default, the script opens an SSH
tunnel to `deploy@portfolio-host`, publishes, and closes the tunnel before returning:

```bash
LOCAL_PUBLISH_AUTHORITY_CONFIRMED=1 ./scripts/publish-local-photos.sh --publish
```

`SITE_PASSWORD` is read from the environment or the ignored root `.env`; it is
never printed. The publisher defaults to `GENERATOR_LOG_LEVEL=debug`, so it
reports per-scope counts and per-photo scan, upload/reuse, and staging events.
After a successful run, it also prints the original files actually uploaded,
grouped by their source directory; reused and already-present objects are omitted.
Before the first write it loads and preserves the current featured settings,
then compares each remote scope with the local files. It refuses publication if
any cataloged photo is missing locally. This local command is therefore for
insertions and non-removing updates; it does not perform removals or renames.

Only one generator may own a catalog scope. The production deployment wrapper
stops the production generator without removing its container, image, service
definition, or state volume, and leaves it stopped while WSL remains
authoritative.
Otherwise a later production reconciliation against its older `/imports` tree
could remove locally published entries. The additional
`LOCAL_PUBLISH_AUTHORITY_CONFIRMED=1` gate makes that handoff explicit; the
local publication script never stops or changes the production service itself.

Production Compose publishes the backend only on production host loopback port
`44000`; it is not reachable through public ingress. The managed SSH tunnel
forwards local loopback port `44000` to that remote loopback port. Override the
defaults with `LOCAL_PUBLISH_SSH_TARGET`, `LOCAL_PUBLISH_LOCAL_PORT`, and
`LOCAL_PUBLISH_REMOTE_PORT`. If the production port changes, set
`PHOTO_PORTFOLIO_BACKEND_BIND_PORT` in the production environment and use the
same value for `LOCAL_PUBLISH_REMOTE_PORT`. Supplying `GENERATOR_BACKEND_URL`
explicitly bypasses SSH for an already-private direct connection. Never expose
`/private/v1/*` through public ingress.

## SMB uploads over Tailscale

Production includes an authenticated `photos` SMB share backed by the same
external host directory that the retained production generator reads. The SMB
container mounts it read-write at `/shares`; the generator mounts it read-only
at `/imports`. The directory is not a Docker volume and does not live in the
Git checkout.

Create the persistent directory once on the Fedora CoreOS VM. It may also be a
mount point for attached storage, as long as it exists before Compose starts:

```bash
sudo install -d -o core -g core -m 0770 /var/mnt/photo-portfolio-imports
id -u core
```

Set `PHOTO_IMPORT_DIRECTORY` to that absolute path, set `SMB_UID` to the UID
printed by `id`, and put an independent `SMB_PASSWORD` in the ignored production
`.env`. The SMB username is fixed to `photos`. `SMB_UID` makes files created
through the share belong to the host account that owns the external directory.

`./scripts/prod-docker-up.sh` reads the VM's current address from
`tailscale ip -4`, verifies any supplied `TAILSCALE_IPV4` against the addresses
actually assigned to the host, and publishes only TCP port `445` on that
Tailscale address. NetBIOS discovery is disabled; port `139` and UDP ports
`137-138` are not published. Ensure the tailnet policy allows the intended
client to reach this VM on TCP `445`.

From Windows Explorer, connect directly with the VM's Tailscale MagicDNS name
or Tailscale IPv4 address and sign in as `photos`:

```text
\\portfolio-host\photos
\\100.x.y.z\photos
```

Copying files changes only the external import tree. It does not silently take
catalog authority away from the local WSL publisher: normal production deploys
continue to stop and retain the production generator. When the SMB tree is a
complete source of truth and local publication is paused, explicitly return
authority to the production watcher:

```bash
docker compose -f docker-compose.prod.yml \
  up -d --no-build --no-deps --force-recreate generator
```

Before publishing from WSL again, stop the production generator. Only one
generator may own a catalog scope at a time.

## How photo sync works

The import tree is the source of truth. A host-side transfer, either the SMB
share above or `rsync` over SSH, copies source files into
`PHOTO_IMPORT_DIRECTORY`; it does not write to Garage or Postgres directly.
Preserve relative paths, sidecar JSON files, and the root `featured.json`:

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
home page selection is the ordered list in the local-only `featured.json` file
at the import root:

```text
imports/
├── featured.json
├── street/night-market.jpg
└── portraits/person.jpg
```

```json
[
  "street/night-market.jpg",
  "portraits/person.jpg"
]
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
  "metadata": {"camera": "Fujifilm X-T5"}
}
```

## Production

```bash
PHOTO_PORTFOLIO_BACKEND_IMAGE=ghcr.io/your-org/photo-portfolio-backend@sha256:... \
PHOTO_PORTFOLIO_GENERATOR_IMAGE=ghcr.io/your-org/photo-portfolio-generator@sha256:... \
PHOTO_PORTFOLIO_FRONTEND_IMAGE=ghcr.io/your-org/photo-portfolio-frontend@sha256:... \
./scripts/prod-docker-up.sh
```

Production runs Nginx (`frontend`) in front of the Astro Node SSR service
(`astro`), Go API (`backend`), Postgres, Garage, the Tailscale-bound SMB service,
Grafana Alloy, and Cloudflare Tunnel. The retained Sharp generator service is
stopped while the local WSL publisher owns the catalog scopes. Cloudflare
reaches Nginx at `frontend:4321`; Nginx proxies HTML requests to Astro at
`astro:4321`. There is no static generation, photo bundle, or `static_site`
volume. Astro renders the existing active catalog, which the manually triggered
local publisher updates.

Alloy reads Docker container logs through the host Docker socket, keeps its log
positions in the `alloy_data` volume, and sends only containers from the
`photo-portfolio-prod` Compose project to the connection URL in
`SYSTEM_HEALTH_HUB_CONNECTION_URL`. Use HTTPS or a private network for the
remote endpoint. The Docker socket is equivalent to host-level Docker control,
so keep the Alloy service and its System Health Hub API key limited to this
trusted production host.

Production Compose includes Fedora/SELinux volume labels because production
runs on Fedora CoreOS. The external import directory uses the shared `z` label
because both SMB and the generator mount it; the generator's mount remains
read-only. Local Fedora development keeps its separate `docker-compose.fedora.yml`
override.

The deployment wrapper supports immutable images supplied by CI or a manual
environment:

```bash
PHOTO_PORTFOLIO_BACKEND_IMAGE=ghcr.io/example/backend@sha256:... \
PHOTO_PORTFOLIO_GENERATOR_IMAGE=ghcr.io/example/generator@sha256:... \
PHOTO_PORTFOLIO_FRONTEND_IMAGE=ghcr.io/example/frontend@sha256:... \
./scripts/prod-docker-up.sh --pull
```

Production pulls the configured images by default. They are immutable only
when the variables use `@sha256:` references; a tag such as `latest` remains
mutable. Use `./scripts/prod-docker-up.sh --build` only for an explicit local
production-image build. `--pull` reads image variables from the root `.env` or
environment and pulls them; `--build` uses local backend, generator, and Astro
image tags while still pulling the Nginx image. The production image variables
refer to the Astro `astro` service; the
public `frontend` service is the fixed Nginx proxy.

Each production deployment issues `docker compose stop generator`; this keeps
an existing generator container and the `generator_state` volume intact. To
return source authority to production later, first synchronize `/imports`, then
explicitly recreate the service:

```bash
docker compose -f docker-compose.prod.yml \
  up -d --no-build --no-deps --force-recreate generator
```

The GitHub Actions `Build, publish, and deploy containers` workflow is manual
and must run from `master`. It builds backend, generator, and Astro images,
publishes commit tags to GHCR, obtains their digests, and deploys the exact
repository revision and digests over Tailscale SSH. It does not run the
migration smoke test.

## Migration and rollback

The embedded Postgres migrations add source paths, original and thumbnail
keys, fingerprints, dimensions, thumbnail versions, stable photo identities,
and staged generation tables without rewriting existing Garage keys. Existing
catalog rows remain readable while the first background generation fills in
missing thumbnail state.

To roll back, deploy the previous repository revision together with its
matching backend, generator, and Astro image digests. Stop or disable the
generator first if its source state is suspect. Migration `0005` removes only
the obsolete photo-level selection columns; catalog rows, site settings, and
album metadata remain. Before running older binaries, manually re-add
`featured BOOLEAN NOT NULL DEFAULT FALSE` to both `photos` and
`generation_photos`; historical selections are not restored. Keep
`auth_db_data`, `garage_data`, and `generator_state` intact. Rollback means
restoring the previous revision and images, not deleting data volumes.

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

Backend:

```bash
cd backend
go test ./...
go build ./...
```

Generator:

```bash
cd generator
pnpm install --no-frozen-lockfile
pnpm run typecheck
pnpm test
```

CI runs backend tests/builds, generator typecheck/tests, and Astro lint,
typecheck, tests, and SSR build. The generator restart tests assert that an
unchanged library performs no second original upload or thumbnail generation.
Run `./scripts/test-ssr-migration.sh` manually for the persistent Compose
integration check; it additionally covers authentication, SSR/media serving,
restart reuse, moves, replacements, and deletion.

## Access and media routes

All routes except `/healthz` and `/access/*` require authentication.
`SITE_PASSWORD` provides unrestricted owner and generator access through its
signed cookie or the `X-Portfolio-Password` header. Optional scoped passwords
live only in the ignored host file `config/album-access.json`; create the
directory and file manually using the schema documented in `backend/README.md`.
Browser cookies are signed with the independent, required
`ACCESS_COOKIE_SECRET`; it must be at least 32 characters and remain stable
across backend restarts.
Each listed path grants that filesystem album and all of its descendants,
while ancestors remain visible only for navigation. Every authenticated
visitor can view and open the complete featured selection.
Set `"homeOnly": true` on a grant with no `albums` to expose only that featured
home selection and hide the portfolio navigation.
Set `"allAlbums": true` on a grant with no `albums` to create a separate
portfolio-wide viewer credential. It can read every album and media object, but
`SITE_PASSWORD` remains the only unrestricted admin and generator credential.

### Access data model

Album permissions use the canonical slug generated from each import directory.
The same value is stored in Postgres and compared with `grant.albums[]`; the
frontend never reads the password file or performs the authorization query.

| Layer | Example value | Role |
| --- | --- | --- |
| Import directory | `imports/client-photos/photo.jpg` | Source folder scanned by the generator |
| Catalog album path | `client-photos` | Normalized value in `albums.path` and `photos.filesystem_album_path` |
| Access grant | `"albums": ["client-photos"]` | Album-subtree permission for a scoped password |
| All-albums grant | `"allAlbums": true` | Portfolio-wide read/media access without admin access |
| Runtime principal | `albums = {"client-photos"}` | Backend authorization state carried by the access cookie |
| Frontend response | `albums`, `children`, `photos`, `showNavigation` | Already-filtered data Astro renders |

```mermaid
flowchart LR
    I["imports/ folder tree"] -->|slugged album paths| G[Generator]
    G -->|publishes| DB[("Postgres catalog<br/>albums.path<br/>photos.filesystem_album_path")]
    C["config/album-access.json<br/>grant.albums[] / allAlbums"] --> A["Go auth middleware"]
    P["SITE_PASSWORD or grant password"] --> A
    A -->|principal + scoped SQL| DB
    A -->|filtered JSON<br/>showNavigation / albums / photos| SSR["Astro SSR"]
    SSR --> UI[Frontend]
    A -->|authorized lookup| M[Garage media]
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
