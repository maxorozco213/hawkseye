# Photo Portfolio

A private photo portfolio rendered by Astro at request time. Originals and
generated WebP thumbnails live in Garage; catalog and generation state live in
Postgres. A separate Node/Sharp service reconciles the import directory in the
background.

## Runtime architecture

```text
./imports ──> generator (Sharp + Chokidar)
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
- A directory of supported images; `./imports` is the default
- Node.js 22 and Go 1.22 only for local checks outside Docker
- `rsync` and SSH for the optional production import sync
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
```

Generate independent random values for every password, token, and secret. For
example, `openssl rand -hex 32` produces a suitable `ACCESS_COOKIE_SECRET`.
Both `.env` and `config/album-access.json` are ignored intentionally; never
commit either file or paste their real contents into issues or logs.

For manual production deployment, also set the three immutable image
references and the host path mounted into the generator:

```dotenv
PHOTO_PORTFOLIO_BACKEND_IMAGE=ghcr.io/your-org/photo-portfolio-backend@sha256:...
PHOTO_PORTFOLIO_GENERATOR_IMAGE=ghcr.io/your-org/photo-portfolio-generator@sha256:...
PHOTO_PORTFOLIO_FRONTEND_IMAGE=ghcr.io/your-org/photo-portfolio-frontend@sha256:...
PHOTO_IMPORT_DIRECTORY=/absolute/path/to/photo-portfolio/imports
GENERATOR_LOG_LEVEL=info
```

## Development

```bash
mkdir -p imports
./scripts/docker-up.sh --build -d
```

The site is available at `http://localhost:8080`. The backend, Postgres, and
Garage ports are otherwise bound to loopback. The generator performs an
initial reconciliation, stores its durable state in `generator_state`, and
watches the import tree for stable changes. Its atomic
`/state/generator-state.json` file contains a per-directory manifest of file
names, sizes, timestamps, and photo records. Startup and watcher reconciliation
compare that metadata first; Sharp opens and fingerprints only divergent
directories, and each manifest record advances after its scoped Postgres
generation is staged and published.

Useful logs:

```bash
docker compose logs -f backend generator
```

The generator emits structured JSON. `info` reports lifecycle, targeted scope,
scan/generation progress, publication, and failures. Set
`GENERATOR_LOG_LEVEL=debug` for per-photo scan, media, and staging events.

## Syncing photos to production

Create the local-only sync config and edit its paths:

```bash
cp scripts/photo-sync.conf.example scripts/photo-sync.conf
$EDITOR scripts/photo-sync.conf
```

Preview changes, then sync over SSH:

```bash
./scripts/photo-sync.sh --dry-run
./scripts/photo-sync.sh
```

`EXCLUDED_DIRECTORIES` contains paths relative to the source directory. The
normal sync never deletes remote files. Use `--delete` only when the local
directory should remove matching files from the production import directory;
excluded directories remain protected:

```bash
./scripts/photo-sync.sh --delete
```

The sync script transfers source files and, only with `--delete`, removes
non-excluded remote files. The production generator watches the remote import
directory, compares its metadata manifest, and then performs a targeted
reconciliation for changed directories. The ignored operator config is
intentionally not committed; only the example config belongs in Git.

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
  "location": "Los Angeles, California",
  "type": "street",
  "tags": ["night", "city"],
  "albums": ["after-dark"],
  "metadata": {"camera": "Fujifilm X-T5"}
}
```

The import directory is authoritative. Added, changed, moved, and deleted
photos update only the necessary catalog rows and Garage objects. A directory
scope is published without replacing unrelated active rows. A content
fingerprint preserves an existing original and thumbnail key when a photo
moves. Changed media is uploaded under a generation staging key and old
objects are deleted only after publication.

The generator stores this source-of-truth state in the `generator_state` volume.
Startup first compares directory names, file names, sizes, timestamps, and
metadata. Sharp opens image contents only for divergent directories. A fresh
state volume performs a full initial reconciliation; a restart with unchanged
input skips image reads, uploads, and thumbnail generation.

## Production

```bash
PHOTO_PORTFOLIO_BACKEND_IMAGE=ghcr.io/your-org/photo-portfolio-backend@sha256:... \
PHOTO_PORTFOLIO_GENERATOR_IMAGE=ghcr.io/your-org/photo-portfolio-generator@sha256:... \
PHOTO_PORTFOLIO_FRONTEND_IMAGE=ghcr.io/your-org/photo-portfolio-frontend@sha256:... \
./scripts/prod-docker-up.sh
```

Production runs Nginx (`frontend`) in front of the Astro Node SSR service
(`astro`), Go API (`backend`), Sharp generator, Postgres, Garage, and
Cloudflare Tunnel. Cloudflare reaches Nginx at `frontend:4321`; Nginx proxies
HTML requests to Astro at `astro:4321`. There is no static generation,
photo bundle, or `static_site` volume. Astro renders the existing active
catalog immediately while the generator reconciles the import directory.

Production Compose includes Fedora/SELinux volume labels because production
runs on Fedora CoreOS. Local Fedora development keeps its separate
`docker-compose.fedora.yml` override.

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
Each listed path grants one exact filesystem album, while parents remain
visible only for navigation and children require their own grants. Every
authenticated visitor can view and open the complete featured selection.
Set `"homeOnly": true` on a grant with no `albums` to expose only that featured
home selection and hide the portfolio navigation.

Astro portfolio pages are `/`, `/albums/`, nested `/albums/.../`, and the
legacy `/search` redirect. Go serves the filtered catalog API at
`/api/v1/portfolio/*`, browser pagination at `/api/photos`, and authenticated,
cacheable `/media/original/...` and `/media/thumbnail/...` routes; object keys
are resolved through Postgres before Garage is opened.
