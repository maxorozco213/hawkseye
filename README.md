# Photo Portfolio

A private photo portfolio rendered by Go at request time. Originals and
generated WebP thumbnails live in Garage; catalog and generation state live in
Postgres. A separate Node/Sharp service reconciles the import directory in the
background.

## Runtime architecture

```text
./imports ──> generator (Sharp + Chokidar)
                 ├── originals/thumbnails ──> Garage
                 ├── staged metadata ───────> Postgres
                 └── atomic generation publish

browser ──> Go SSR backend ──> Postgres catalog
                         └──> Garage media objects
```

The Go service owns the password gate, HTML templates, CSS, browser gallery
JavaScript, catalog queries, and media streaming. The generator never writes
HTML or frontend source files. A failed generation can upload unreferenced
staging objects, but the previously published catalog remains active until a
complete generation is published.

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
watches the import tree for stable changes.

Useful logs:

```bash
docker compose logs -f backend generator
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
photos update only the necessary catalog rows and Garage objects. A content
fingerprint preserves an existing original and thumbnail key when a photo
moves. Changed media is uploaded under a generation staging key and old
objects are deleted only after publication.

## Production

```bash
./scripts/prod-docker-up.sh
```

Production runs `backend`, `generator`, `db`, `garage`, and `cloudflared`; no
Astro build, Nginx, static-site volume, or frontend service is involved. The
backend can serve the existing active catalog immediately while the generator
reconciles the import directory.

The deployment wrapper supports immutable images supplied by CI:

```bash
PHOTO_PORTFOLIO_BACKEND_IMAGE=ghcr.io/example/backend@sha256:... \
PHOTO_PORTFOLIO_GENERATOR_IMAGE=ghcr.io/example/generator@sha256:... \
./scripts/prod-docker-up.sh --pull-backend --pull-generator
```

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
After the SSR deployment is verified, the old static pipeline is removed from
the repository; rollback then means restoring the prior repository revision
and its deployment artifacts, not deleting data volumes.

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

CI also builds the backend and generator container paths. The restart test
asserts that an unchanged library performs no second original upload or
thumbnail generation. The persistent Compose migration smoke test additionally
checks authentication, SSR/media serving, restart reuse, moves, replacements,
and deletion.

## Access and media routes

All routes except `/healthz` and `/access/*` require the signed access cookie
or `X-Portfolio-Password`. Portfolio pages are `/`, `/albums/`, nested
`/albums/.../`, and `/search`. Media is served through authenticated,
cacheable `/media/original/...` and `/media/thumbnail/...` routes; object keys
are resolved through Postgres before Garage is opened.
