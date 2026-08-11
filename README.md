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

`photo-sync` is a long-running Node/Sharp service. The deployment wrapper also
runs the same scanner once before building its bootstrap frontend image:

```text
./imports
   |
   +--> validate and decode images
   +--> upload originals ----------> Garage
   +--> upsert catalog ------------> Postgres
   +--> generate bounded WebP input -> generated_content
                                         |
                                         +--> Astro release build
                                                   |
                                                   +--> atomic `current` switch
                                                              |
                                                              +--> Nginx
```

Astro thumbnails and page data are static. When a gallery opens a full-size
photo, the browser resolves its current URL from `GET /api/v1/photos` and the Go
backend streams the original from Garage. Garage credentials never reach the
browser.

There are no visitor accounts. Access is controlled by one `SITE_PASSWORD`.
Successful login creates a signed, HTTP-only cookie valid for 30 days or until
the site password changes.

## Requirements

- Docker Engine with the Docker Compose plugin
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

# Optional; this is the default.
PHOTO_SYNC_INTERVAL_SECONDS=10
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

The regular development stack starts `photo-sync`, Astro, Go, Postgres, and
Garage. The one-shot `photo-import` and `pgadmin` services are opt-in Compose
profiles.

### Automatic development sync

Place the complete library under `./imports`. `photo-sync` fingerprints the
library every 10 seconds by default. A change must have the same fingerprint on
two consecutive polls before it is imported, which avoids scanning files while
they are still being copied. Astro sees the generated
`frontend/src/content/` changes directly; no frontend restart is needed.

Set `PHOTO_IMPORT_DIRECTORY` to use another directory and
`PHOTO_SYNC_INTERVAL_SECONDS` to change the poll interval. Follow the worker
with:

```bash
docker compose logs -f photo-sync
```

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
`imports/featured/` folder behavior is used. Changes to imported images and
sidecar JSON are detected by `photo-sync`.

### Manual one-shot import

The automatic worker is the normal development path. To force a standalone scan
for troubleshooting, place the complete library under `./imports`, then run:

```bash
docker compose stop frontend photo-sync
docker compose --profile tools run --rm photo-import
./scripts/docker-up.sh -d photo-sync frontend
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
./scripts/prod-docker-up.sh
```

The wrapper always performs the complete staged deployment:

1. build and start Postgres, Garage, and the backend;
2. wait for the backend health check;
3. validate and import `${PHOTO_IMPORT_DIRECTORY:-./imports}`;
4. generate the bootstrap static catalog and thumbnails;
5. build the frontend and `photo-sync` images from the checked-out source;
6. start `photo-sync` and wait for its first atomic static release; and
7. start the frontend and Cloudflare Tunnel.

The staging is intentional: the backend must be healthy before the one-shot
importer can update Garage and Postgres, and the importer must finish before the
static frontend is built. The wrapper runs detached, verifies the generated
images before replacing the services, and fails unless the frontend, backend,
`photo-sync`, and tunnel are running the expected images.

The wrapper automatically applies `docker-compose.prod.fedora.yml` on Fedora and
Fedora CoreOS. Run it as the user who owns the checkout and generated content.

The production Dockerfile has separate `importer`, `sync`, and `frontend`
targets. The GitHub deployment workflow retains master's deployment model: it
publishes only the backend image, fast-forwards the production checkout to the
exact master revision, and builds the importer, frontend, and sync targets on
the deployment host from that revision. Sharp is compiled against Alpine's
system libvips so the images also run on x86-64 CoreOS VMs that expose only the
baseline SSE2 CPU feature set.

Production exposes the site through `cloudflared`; it does not publish Nginx,
the Go API, Postgres, or Garage on host ports.

### Automatic production publication

After deployment, `photo-sync` continues polling the complete import library.
For each stable change it validates and imports the library, then builds Astro
into `static_site/releases/<fingerprint>`. It fingerprints the inputs again
after scanning and after building; a mid-run change is retried instead of being
marked complete. Only a verified build is activated by atomically switching the
`static_site/current` symlink that Nginx serves.

A failed validation, import, or build leaves the previous release active. The
worker stores its last successful fingerprint in `photo_sync_state`, generated
Astro input in `generated_content`, and retains the current production release
plus two previous releases in `static_site`.

The import directory is the desired static gallery, not an upload queue. A
missing source file disappears from the next static build, but its existing
Garage object and Postgres row are not garbage-collected automatically. A
completely empty import directory preserves the current gallery as a deletion
safeguard.

## Access and network boundaries

- `/healthz` is the only unauthenticated backend route.
- `/access/login` accepts `SITE_PASSWORD` and creates the access cookie.
- Nginx checks the cookie before serving pages, assets, or API data.
- Production Nginx permits browser reads through `/api/` and blocks mutation
  methods.
- The importer and `photo-sync` reach mutation endpoints over the private
  Compose network and authenticate with `X-Portfolio-Password`.
- Development binds the backend, Postgres, Garage, and optional pgAdmin ports to
  `127.0.0.1` only.

If the password gate is enabled on a previously public deployment, purge the CDN
cache once so content cached under the old policy is removed.

## Persistence and backups

Development and production use separate Compose projects and therefore separate
named volumes:

- `auth_db_data` contains Postgres catalog data.
- `garage_data` contains Garage metadata and original image objects.
- `generated_content` contains generated Astro input in production.
- `photo_sync_state` stores the last successfully published fingerprint.
- `static_site` contains the production releases served by Nginx.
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

The deploy job waits for the backend image digest, then connects over Tailscale
SSH as the `core` user and runs `scripts/remote-deploy.sh` with non-interactive
`sudo`. The target must be a clean Git checkout on the `master` branch and
contain its `.env`, passwordless sudo for `core`, Docker access, and persistent
Postgres and Garage volumes. GitHub SSH authentication must be available at
`/home/deploy-user/.ssh/photo-deploy-key`, with GitHub's host key in
`/home/deploy-user/.ssh/known_hosts`.

The remote deploy fast-forwards the checkout and requires it to match the exact
GitHub revision that produced the backend image. It then calls the same
production wrapper used for a local deployment: pull the immutable backend,
scan the target's `./imports`, build and validate the frontend, and start the
runtime services. The job cannot succeed after an intermediate image build;
its final checks require the frontend, backend, and tunnel to be running.

## Stack

- Astro 5 static generation and image optimization
- React 19 gallery, search, and lightbox islands
- TypeScript and Sharp import tooling
- Go 1.22 HTTP API
- Postgres 16
- Garage 2.3 S3-compatible object storage
- Nginx and Cloudflare Tunnel in production
