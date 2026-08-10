# Photo Portfolio

A private, statically generated photo portfolio with responsive galleries,
folder-based albums, client-side search, and full-resolution originals stored in
Garage.

## Current architecture

The current system separates build-time frontend generation from runtime
storage and delivery:

| Component | Responsibility |
| --- | --- |
| Astro + React | Generates album pages, searchable gallery data, and responsive thumbnails. |
| Nginx | Serves the production site, enforces the access gate, and proxies read-only API requests. |
| Go backend | Handles access cookies, exposes the photo catalog, and streams originals from Garage. |
| Postgres | Stores the imported catalog, albums, tags, and metadata. |
| Garage | Stores full-resolution originals under deterministic object keys. |
| Cloudflare Tunnel | Provides production ingress without publishing host ports. |

The importer is a one-shot Node/Sharp process rather than a permanent service:

```text
./imports
   |
   +--> validate and decode images
   +--> upload originals ----------> Garage
   +--> upsert catalog ------------> Postgres
   +--> generate bounded WebP input -> frontend/src/content
                                         |
                                         +--> Astro production build
```

Astro thumbnails and page data are static. When a gallery opens a full-size
photo, the browser resolves its current URL from `GET /api/v1/photos` and the Go
backend streams the original from Garage. Garage credentials never reach the
browser.

There are no visitor accounts. Access is controlled by one `SITE_PASSWORD`.
Successful login creates a signed, HTTP-only cookie valid for 30 days or until
the site password changes.

## Requirements

- Docker Compose, `docker-compose`, or Podman Compose
- A local directory containing the images to import; `./imports` is the default
- A Cloudflare Tunnel token for the production stack
- Node.js 22 and Go 1.22 only when running checks outside containers

Create an ignored `.env` in the repository root. Development supplies defaults
for the Postgres user and database; production requires them explicitly.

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

# Required by docker-compose.prod.yml only.
CLOUDFLARE_TUNNEL_TOKEN=replace-me
```

Never commit `.env`. Use URL-safe values for the Postgres credentials because
Compose inserts them directly into `AUTH_DATABASE_URL`.

## Development

Create the default staging directory and start the development stack:

```bash
mkdir -p imports
./scripts/docker-up.sh --build -d
```

The wrapper automatically adds the SELinux Compose override on Fedora and
Fedora CoreOS. The development site is available at
`http://localhost:8080`; the backend health endpoint is bound to loopback at
`http://localhost:4000/healthz`.

The regular development stack starts Astro, Go, Postgres, and Garage. The
`photo-import` and `pgadmin` services are opt-in Compose profiles.

Astro watches the bind-mounted frontend source with polling enabled, so edits
to `frontend/src/content/featured/index.md` and other frontend files reload
without rebuilding the image or restarting the container. Set
`ASTRO_USE_POLLING=false` in `.env` if the host reliably forwards filesystem
events.

The featured Markdown file controls the page heading and can optionally curate
the photo order:

```yaml
---
title: "Featured"
subtitle: "A little bit of this, a little bit of that."
photos:
  - "washington-barclay-lake-20260712-dsc03630-bb0007a6"
  - "library/Washington/Barclay Lake/20260712-DSC03632.jpg"
---
```

Values in `photos` may be generated photo IDs or library paths. If `photos` is
omitted, the existing `featured: true` sidecar field and top-level
`imports/featured/` folder behavior is used. Changes to images or sidecar JSON
still require rerunning the one-shot `photo-import` scan.

### Import during development

Place the complete library to scan under `./imports`, then run:

```bash
docker compose stop frontend
docker compose --profile tools run --rm photo-import
./scripts/docker-up.sh -d frontend
```

On Fedora or Fedora CoreOS, include the SELinux override when invoking the tool
directly:

```bash
docker compose \
  -f docker-compose.yml \
  -f docker-compose.fedora.yml \
  --profile tools run --rm photo-import
```

Set `PHOTO_IMPORT_DIRECTORY` in `.env` or the command environment to bind a
directory other than `./imports`.

## Import library format

Folders become albums and preserve their hierarchy. A photo belongs to every
ancestor folder album. The reserved top-level `featured/` folder marks photos
for the home page without creating a `featured` album.

```text
imports/
├── featured/
│   ├── hero.jpg
│   └── hero.jpg.json
├── street/
│   ├── night-market.jpg
│   └── night-market.jpg.json
└── portraits/
    └── person.jpg
```

Supported extensions are JPG/JPEG, PNG, WebP, AVIF, and GIF. Before Garage or
Postgres is changed, the importer:

1. checks the extension allowlist;
2. detects the actual image format and requires it to match the extension; and
3. decodes pixel data with Sharp to reject corrupt or truncated files.

A validation failure stops the import and reports the file path. Files that
change while thumbnails are being generated are omitted, and the import should
be rerun after the copy finishes.

### Sidecar metadata

Add JSON beside an image as `photo.jpg.json` (preferred) or `photo.json`:

```json
{
  "title": "Night Market",
  "alt": "People walking through a night market",
  "date": "2026-07-04",
  "location": "Los Angeles, California",
  "type": "street",
  "tags": ["night", "city", "food"],
  "albums": ["california", "after-dark"],
  "featured": true,
  "camera": "Fujifilm X-T5",
  "metadata": {
    "weather": "clear",
    "people": ["Alex", "Morgan"]
  }
}
```

Supported fields:

- `title` and `alt` control display and accessibility text.
- `date`, `location`, and `type` are searchable photo facts.
- `tags` adds free-form searchable tags.
- `albums` adds the photo to additional top-level collections.
- `featured` includes the photo on the home page.
- `metadata` accepts arbitrary string or string-array values.

Unknown top-level strings, numbers, and string arrays are retained as searchable
metadata. Folder albums and explicit `albums` values are combined. For example,
`street/night/photo.jpg` with `"albums": ["california"]` appears in `street`,
`street/night`, and `california`.

Search runs in the browser over the metadata embedded in each static page.

### Import behavior and retention

Originals use deterministic keys such as `library/street/night-market.jpg`.
The scanner fingerprints paths, file sizes, timestamps, sidecars, the public API
base, and its own source. Unchanged generated content is reused, and Garage
uploads are skipped when the saved file version matches. A `HEAD` request is
used only to recover storage state when a per-file version is missing.

The scanner entry point is `frontend/src/scripts/scan-images.ts`. Its discovery
and cache, metadata, remote-library, generated-content, logging, and shared-type
code is organized under `frontend/src/scripts/image-scanner/`.

An import upserts discovered records; it does not garbage-collect Garage objects
or Postgres rows for files missing from a later staging directory. Deleting an
image is therefore a separate storage/catalog maintenance operation.

Generated build input lives in ignored `frontend/src/content/`. It contains
metadata and bounded 1600px WebP derivatives, never the full-resolution
originals. Garage is the runtime source of originals, but a clean checkout still
needs the source library to regenerate static thumbnails. Keep an independent
backup before removing files from `./imports`.

## Production build from local imports

Use the production wrapper for a library-aware build:

```bash
./scripts/prod-docker-up.sh --build -d
```

With `--build`, the wrapper performs the required staged sequence:

1. build and start Postgres, Garage, and the backend;
2. wait for the backend health check;
3. validate and import `${PHOTO_IMPORT_DIRECTORY:-./imports}`;
4. generate the current static catalog and thumbnails; and
5. build and start the frontend and Cloudflare Tunnel.

The staging is intentional: Compose builds images before starting services, so
a plain `docker compose -f docker-compose.prod.yml up --build` cannot import
through the backend before the frontend image is built.

Running the wrapper without `--build` starts the current images and does not
rescan the library:

```bash
./scripts/prod-docker-up.sh -d
```

The wrapper automatically applies `docker-compose.prod.fedora.yml` on Fedora and
Fedora CoreOS. `scripts/fedora-prod-docker-up.sh` remains as a compatible alias.
Run the wrapper as the user who owns the checkout and container volumes so the
generated frontend files retain the correct ownership.

The production frontend and importer use the production Dockerfile. Generated
Astro content is included through the normal Docker build context, so the build
works with either Docker's classic builder or BuildKit. Sharp is
compiled against Alpine's system libvips so the images also run on x86-64
CoreOS VMs that expose only the baseline SSE2 CPU feature set; the Docker build
fails if Sharp falls back to its SSE4.2 prebuilt binary or loses AVIF support.

The GitHub Actions container workflow is manually started through
`workflow_dispatch`. It publishes an immutable backend image digest. The remote
deploy script rebuilds the frontend from the deployment host's scanned content
and explicitly recreates the running services.

Production exposes the site through `cloudflared`; it does not publish Nginx,
the Go API, Postgres, or Garage on host ports.

## Access and network boundaries

- `/healthz` is the only unauthenticated backend route.
- `/access/login` accepts `SITE_PASSWORD` and creates the access cookie.
- Nginx checks the cookie before serving pages, assets, or API data.
- Production Nginx permits browser reads through `/api/` and blocks mutation
  methods.
- The importer reaches mutation endpoints over the private Compose network and
  authenticates with `X-Portfolio-Password`.
- Development binds the backend, Postgres, Garage, and optional pgAdmin ports to
  `127.0.0.1` only.

If the password gate is enabled on a previously public deployment, purge the CDN
cache once so content cached under the old policy is removed.

## Persistence and backups

Development and production use separate Compose projects and therefore separate
named volumes:

- `auth_db_data` contains Postgres catalog data.
- `garage_data` contains Garage metadata and original image objects.
- frontend, Go, and Astro cache volumes contain rebuildable dependencies or
  generated caches.

Back up both `auth_db_data` and `garage_data`. Do not run
`docker compose down -v` unless deleting the entire stored library is
intentional. Postgres
migrations run automatically when the backend connects.

Changing Postgres credentials in `.env` does not rewrite an already initialized
database volume; migrate existing credentials explicitly.

## Run without Docker

Start the backend dependencies first, then run the scanner and Astro locally:

```bash
cd frontend
corepack pnpm install --frozen-lockfile

IMAGE_DIRECTORY=/absolute/path/to/imports \
PHOTO_STORAGE_API_URL=http://localhost:4000/api \
SITE_PASSWORD=your-site-password \
PUBLIC_API_BASE_URL=/api \
corepack pnpm run scan

API_PROXY_TARGET=http://localhost:4000 corepack pnpm run dev
```

The scanner stores a fingerprint manifest under the generated content directory.
When the image tree, sidecars, scanner code, and generated content are unchanged,
subsequent scans skip image decoding, metadata processing, storage synchronization,
and thumbnail generation. When only part of the library changes, existing
thumbnails and stored originals are retained and only new or modified images are
decoded and regenerated. Images moved or renamed within the library are matched
by a path-independent sampled-content identity, preserving their generated ID,
thumbnail, and object-storage key while album metadata is updated. Run the
scanner once before a large reorganization to populate these identities. Use
`FORCE_SCAN=true corepack pnpm run scan` to bypass the cache for deliberate
revalidation or storage resynchronization.

The Go backend reads its settings from the same environment names used in
Compose. See [backend/README.md](backend/README.md) for its supported API and
verification commands.

## Verification

Frontend:

```bash
cd frontend
corepack pnpm install --frozen-lockfile
corepack pnpm run lint
corepack pnpm run typecheck
corepack pnpm test
corepack pnpm run test:coverage
SKIP_SCAN=true corepack pnpm run build
```

Backend:

```bash
cd backend
go test ./...
go build ./...
```

CI runs these checks for pushes and pull requests targeting `master`.

## Container publishing and remote deployment

The manually dispatched **Build, publish, and deploy containers** workflow
publishes the backend image to:

```text
ghcr.io/maxorozco213/photo-portfolio-backend
```

The deploy job waits for the backend image digest, then connects over Tailscale SSH
as the `core` user and runs `scripts/remote-deploy.sh` with non-interactive
`sudo`. The target must be a clean Git checkout on the `master` branch and
contain its `.env`, passwordless sudo for `core`, container-engine access, and
persistent Postgres and Garage volumes. GitHub SSH authentication must be
available at `/home/deploy-user/.ssh/photo-deploy-key`, with GitHub's host key in
`/home/deploy-user/.ssh/known_hosts`.

If the old deployment workflow left tracked Compose or Garage files modified,
review and clean those changes once before the first Git-based deployment; the
deploy script refuses to pull over a dirty checkout.

The remote deploy fast-forwards the checkout from the full GitHub SSH URL,
pulls the published backend digest, scans the target's `./imports` directory,
and builds the frontend on the deployment host from the generated content. It
then verifies that the running frontend contains generated WebP assets before
starting the tunnel. The deployment host therefore needs the source photo
library and a working container engine.

## Stack

- Astro 5 static generation and image optimization
- React 19 gallery, search, and lightbox islands
- TypeScript and Sharp import tooling
- Go 1.22 HTTP API
- Postgres 16
- Garage 2.3 S3-compatible object storage
- Nginx and Cloudflare Tunnel in production
