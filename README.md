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

`photo-sync` is a long-running Node/Sharp service that performs the initial
reconciliation and watches for later filesystem changes:

```text
./imports
   |
   +--> validate and decode images
   +--> upload originals ----------> Garage
   +--> reconcile catalog ---------> Postgres
   +--> generate bounded WebP input -> frontend/src/content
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
Garage. The `pgadmin` service is an opt-in Compose profile.

### Automatic development sync

Place the complete library under `./imports`. `photo-sync` reconciles it once at
startup, then Chokidar listens for image, sidecar, directory, and relevant
frontend-source changes. File writes must remain stable for two seconds and
library-wide events are debounced before a scan, so a bulk copy results in one
publication instead of one per file. Astro sees the generated
`frontend/src/content/` changes directly; no frontend restart is needed.

Set `PHOTO_IMPORT_DIRECTORY` to use another directory. Follow the worker with:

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
Postgres is changed, the scanner:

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
uploads are skipped when the saved file version matches. The worker verifies
cached Garage objects with `HEAD` requests once at startup; incremental scans
otherwise use the saved per-file versions.

The scanner entry point is `frontend/src/scripts/scan-images.ts`. Its discovery
and cache, metadata, remote-library, generated-content, logging, and shared-type
code is organized under `frontend/src/scripts/image-scanner/`.

The import library is authoritative. When a source image is removed,
`photo-sync` removes its Postgres record and relationships, deletes its original
from Garage, removes its generated thumbnail and album references, and publishes
a static release without it. Removing every source image publishes an empty
gallery and clears the managed catalog and originals.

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
3. build the frontend and `photo-sync` images from the checked-out source;
4. start `photo-sync`, reconcile `${PHOTO_IMPORT_DIRECTORY:-./imports}`, and
   wait for its first atomic static release; and
5. start the frontend and Cloudflare Tunnel.

The staging is intentional: the backend must be healthy before `photo-sync` can
update Garage and Postgres, and Nginx does not start until a complete static
release exists. The wrapper runs detached, verifies the generated release and
images before replacing the services, and fails unless the frontend, backend,
`photo-sync`, and tunnel are running the expected images.

Initial sync failures are written to `photo_sync_state` and immediately printed
with the worker logs instead of waiting through the full health-check window.
The initial publication timeout defaults to 1200 seconds and can be changed with
`PHOTO_SYNC_DEPLOY_TIMEOUT_SECONDS` for unusually large libraries. The remote
deployment job has a 30-minute outer timeout for stalled builds or
infrastructure.

The wrapper automatically applies `docker-compose.prod.fedora.yml` on Fedora and
Fedora CoreOS. Run it as the user who owns the checkout and generated content.
Because the production sync process also writes the shared named release and
state volumes, a rootful Docker daemon may create new bind-mounted content as
root; adjust its ownership before editing curated Markdown on the host.

The production Dockerfile has separate `sync` and `frontend` targets. The
frontend image contains Nginx configuration only; generated pages and assets
live in the shared `static_site` volume. The GitHub deployment workflow retains
master's deployment model: it publishes only the backend image, fast-forwards
the production checkout to the exact master revision, and builds the frontend
and sync targets on the deployment host from that revision. Sharp is compiled
against Alpine's system libvips so the sync image also runs on x86-64 CoreOS VMs
that expose only the baseline SSE2 CPU feature set.

Production exposes the site through `cloudflared`; it does not publish Nginx,
the Go API, Postgres, or Garage on host ports.

### Automatic production publication

After deployment, Chokidar watches the complete import library without scanning
it on an interval. For each debounced, stable change `photo-sync` validates and
imports the library, then builds Astro into a uniquely staged
`static_site/releases/<fingerprint>-<build-id>` directory. It fingerprints the
inputs again after scanning and after building; a mid-run change schedules
another pass instead of being marked complete. Only a verified build is
activated by atomically switching the `static_site/current` symlink that Nginx
serves.

A failed validation, import, or build leaves the previous release active. The
worker stores its last successful fingerprint in `photo_sync_state`, generated
Astro input in ignored `frontend/src/content`, and the current production
release in `static_site`. A readiness marker ensures deployment waits for the
current worker's initial reconciliation. A matching error marker makes the
worker unhealthy until a retry succeeds. Superseded releases are removed after
the atomic switch.

The import directory is the desired static gallery, not an upload queue. Files
removed from it are intentionally deleted from Postgres, Garage, generated
content, and the next static publication. There is no empty-directory deletion
safeguard.

## Access and network boundaries

- `/healthz` is the only unauthenticated backend route.
- `/access/login` accepts `SITE_PASSWORD` and creates the access cookie.
- Nginx checks the cookie before serving pages, assets, or API data.
- Production Nginx permits browser reads through `/api/` and blocks mutation
  methods.
- `photo-sync` reaches mutation endpoints over the private Compose network and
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
- `photo_sync_state` stores the last successfully published fingerprint.
- `static_site` contains the production releases served by Nginx.
- frontend, Go, and Astro cache volumes contain rebuildable dependencies or
  generated caches.

Back up `auth_db_data`, `garage_data`, the source import library, and any curated
fields kept in `frontend/src/content/featured/index.md` or generated album
Markdown. Do not run `docker compose down -v` unless deleting the stored library
is intentional. Postgres migrations run automatically when the backend
connects.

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
its final checks require the frontend, backend, `photo-sync`, and tunnel to be
running.

## Stack

- Astro 5 static generation and image optimization
- React 19 gallery, search, and lightbox islands
- TypeScript and Sharp import tooling
- Go 1.22 HTTP API
- Postgres 16
- Garage 2.3 S3-compatible object storage
- Nginx and Cloudflare Tunnel in production
