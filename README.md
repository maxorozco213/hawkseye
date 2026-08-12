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
- A Cloudflare Tunnel token for production

Create an ignored `.env` in the repository root:

```dotenv
POSTGRES_USER=photo_portfolio
POSTGRES_PASSWORD=replace-me
POSTGRES_DB=photo_portfolio
SITE_PASSWORD=replace-me
GARAGE_ACCESS_KEY=replace-me
GARAGE_SECRET_KEY=replace-me
GARAGE_RPC_SECRET=replace-with-a-64-character-hex-secret
GARAGE_ADMIN_TOKEN=replace-me
GARAGE_METRICS_TOKEN=replace-me
CLOUDFLARE_TUNNEL_TOKEN=replace-me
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

## Import format

Folders become hierarchical albums. The reserved top-level `featured/` folder
marks photos for the home page without creating an album.

```text
imports/
├── featured/hero.jpg
├── street/night-market.jpg
└── portraits/person.jpg
```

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
  "featured": true,
  "metadata": {"camera": "Fujifilm X-T5"}
}
```

The import directory is authoritative. Added, changed, moved, and deleted
photos update only the necessary catalog rows and Garage objects. A directory
scope is published without replacing unrelated active rows. A content
fingerprint preserves an existing original and thumbnail key when a photo
moves. Changed media is uploaded under a generation staging key and old
objects are deleted only after publication.

## Production

```bash
PHOTO_PORTFOLIO_BACKEND_IMAGE=ghcr.io/maxorozco213/photo-portfolio-backend@sha256:... \
PHOTO_PORTFOLIO_GENERATOR_IMAGE=ghcr.io/maxorozco213/photo-portfolio-generator@sha256:... \
PHOTO_PORTFOLIO_FRONTEND_IMAGE=ghcr.io/maxorozco213/photo-portfolio-frontend@sha256:... \
./scripts/prod-docker-up.sh
```

Production runs Nginx in front of the Astro `frontend`, Go `backend`, Sharp `generator`,
Postgres, Garage, and Cloudflare Tunnel. The frontend is an Astro Node SSR
image behind Nginx; there is no static generation or `static_site` volume. The
frontend can render the existing active catalog immediately while
the generator reconciles the import directory.

Production Compose includes Fedora/SELinux volume labels because production
runs on Fedora CoreOS. Local Fedora development keeps its separate
`docker-compose.fedora.yml` override.

The deployment wrapper supports immutable images supplied by CI:

```bash
PHOTO_PORTFOLIO_BACKEND_IMAGE=ghcr.io/example/backend@sha256:... \
PHOTO_PORTFOLIO_GENERATOR_IMAGE=ghcr.io/example/generator@sha256:... \
PHOTO_PORTFOLIO_FRONTEND_IMAGE=ghcr.io/example/frontend@sha256:... \
./scripts/prod-docker-up.sh --pull
```

Production pulls immutable images by default. Use `./scripts/prod-docker-up.sh --build`
only for an explicit local production-image build. Put image variables in the
root `.env` for manual deployment; CI passes digest values directly.

Generator logs are structured JSON. The default `info` level reports startup,
targeted scopes, scan/generation progress, publication, and failures. Set
`GENERATOR_LOG_LEVEL=debug` in `.env` for per-photo scan, media, and staging
events, then recreate the generator container.

## Migration and rollback

The embedded Postgres migrations add source paths, original and thumbnail
keys, fingerprints, dimensions, thumbnail versions, stable photo identities,
and staged generation tables without rewriting existing Garage keys. Existing
catalog rows remain readable while the first background generation fills in
missing thumbnail state.

To roll back during migration, stop the generator and deploy the previous
backend image/checkout. The active Postgres catalog and existing Garage
originals remain usable by the old static deployment path while the staged
generation tables are ignored. Keep the database and Garage volumes intact.
The previous active catalog remains valid during rollback. Rollback means
restoring the prior repository revision and its deployment images, not
deleting data volumes.

See [docs/ssr-migration.md](docs/ssr-migration.md) for the cutover checklist,
restart guarantees, and removal notes.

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

CI also builds the Astro frontend, backend, and generator container paths. The restart test
asserts that an unchanged library performs no second original upload or
thumbnail generation. The persistent Compose migration smoke test additionally
checks authentication, SSR/media serving, restart reuse, moves, replacements,
and deletion.

## Access and media routes

All routes except `/healthz` and `/access/*` require the signed access cookie
or `X-Portfolio-Password`. Astro portfolio pages are `/`, `/albums/`, nested
`/albums/.../`, and the legacy `/search` redirect. Go serves the catalog API at
`/api/v1/portfolio/*`, browser pagination at `/api/photos`, and authenticated,
cacheable `/media/original/...` and `/media/thumbnail/...` routes; object keys
are resolved through Postgres before Garage is opened.
