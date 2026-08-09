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

The `photo-sync` service is a long-running Node/Sharp process. It polls the
source library and does nothing until the relevant files or application source
differ from the last successful publication:

```text
./imports
   |
   +--> validate and decode images
   +--> upload originals ----------> Garage
   +--> upsert catalog ------------> Postgres
   +--> generate bounded WebP input -> generated_content
   +--> Astro production build -----> static_site/releases/<fingerprint>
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

# Optional; these are the defaults.
PHOTO_IMPORT_DIRECTORY=./imports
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
Garage. On a clean checkout Astro waits for the first generated photo index;
the `pgadmin` service remains an opt-in Compose profile.

### Automatic development sync

Place the complete library under `./imports`. `photo-sync` waits until a change
has the same fingerprint on two consecutive polls, then validates and imports
it. Astro sees the generated `frontend/src/content/` changes directly; no
frontend restart is needed.

Set `PHOTO_IMPORT_DIRECTORY` to use another directory and
`PHOTO_SYNC_INTERVAL_SECONDS` to change the default 10-second poll interval.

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
are detected and published automatically by `photo-sync`.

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
Postgres is changed, `photo-sync`:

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
uploads are skipped when the saved file version matches. At `photo-sync`
startup, cached originals are verified with `HEAD`; missing Garage objects are
re-uploaded without regenerating unchanged thumbnails.

The scanner entry point is `frontend/src/scripts/scan-images.ts`. Its discovery
and cache, metadata, remote-library, generated-content, logging, and shared-type
code is organized under `frontend/src/scripts/image-scanner/`.

An import upserts discovered records; it does not garbage-collect Garage objects
or Postgres rows for files missing from a later staging directory. Deleting an
image is therefore a separate storage/catalog maintenance operation.

Generated build input contains metadata and bounded 1600px WebP derivatives,
never full-resolution originals. Development writes it to ignored
`frontend/src/content/`; production persists it in `generated_content`. Garage
is the runtime source of originals, but the complete import library is still
needed to regenerate the static gallery. Keep an independent backup.

## Production

Build and start the production stack:

```bash
./scripts/prod-docker-up.sh --build -d
```

The wrapper selects Docker Compose, `docker-compose`, or Podman Compose and adds
the Fedora/CoreOS SELinux override when needed. A direct Compose invocation also
works on systems that do not need the override:

```bash
docker compose -f docker-compose.prod.yml up --build -d
```

At startup, `photo-sync` waits for the backend, observes a stable library, runs
the initial import, and publishes a complete Astro build to the `static_site`
volume. The frontend and Cloudflare Tunnel wait for that first release to become
healthy.

The production frontend and `photo-sync` images use separate targets from the
same production Dockerfile. Sharp is compiled against Alpine's system libvips
so both targets run on x86-64 CoreOS VMs that expose only the baseline SSE2 CPU
feature set. The Docker build fails if Sharp falls back to its SSE4.2 prebuilt
binary or loses AVIF support.

The GitHub Actions container workflow is manually started through
`workflow_dispatch`. It publishes immutable frontend/backend image digests, and
the remote deploy script explicitly recreates the running services from those
digests. The remote checkout is a Compose deployment directory, not a
source-code mirror; application code is delivered through the published images.

Production exposes the site through `cloudflared`; it does not publish Nginx,
the Go API, Postgres, or Garage on host ports.

### Automatic production publication

`photo-sync` continues polling `${PHOTO_IMPORT_DIRECTORY:-./imports}` after
startup. When it sees a stable difference, it imports the library and runs a
real Astro production build into a fingerprinted release directory. Only after
the build succeeds does it atomically switch `static_site/current` to the new
release.

Nginx reads that shared volume, so the new bundled pages, JavaScript, CSS, and
responsive images become available without rebuilding or restarting the
frontend container. Garage, Postgres, the backend, frontend, and `cloudflared`
all remain running. A failed validation, import, or build leaves the previous
release active and is retried.

Set a different polling interval in seconds if needed:

```bash
PHOTO_SYNC_INTERVAL_SECONDS=60 ./scripts/prod-docker-up.sh -d
```

The service persists its last successful fingerprint in `photo_sync_state`, its
generated Astro inputs in `generated_content`, and complete static releases in
`static_site`. It does not mount the container-engine socket.

The synchronizer treats the import directory as the complete desired static
library. Keep previously published source files there when adding new photos.
Missing files are removed from the next static build, but `photo-sync` does not
automatically delete their existing Garage objects or Postgres rows.

As a deletion safeguard, a completely empty import directory leaves the last
published gallery unchanged. Remove individual files while retaining at least
one source image, or use an explicit catalog/storage maintenance operation when
retiring the whole library.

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
- `generated_content` contains bounded generated Astro inputs in production.
- `photo_sync_state` stores the last successful synchronization fingerprint.
- `static_site` contains versioned production builds served by Nginx.
- frontend and Go cache volumes contain rebuildable dependencies.

Back up both `auth_db_data` and `garage_data`. Do not run
`docker compose down -v` unless deleting the entire stored library is
intentional. Postgres migrations run automatically when the backend connects.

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
corepack pnpm run sync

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
publishes code images to:

```text
ghcr.io/maxorozco213/photo-portfolio-frontend
ghcr.io/maxorozco213/photo-portfolio-backend
ghcr.io/maxorozco213/photo-portfolio-photo-sync
```

It then deploys the exact digests over Tailscale SSH using `tag:runner` and
`scripts/remote-deploy.sh`. The target must already contain its `.env`, import
directory, production Compose files, Garage configuration, writable Compose
project directory, container-engine access, and persistent volumes. The
workflow does not overwrite files in that directory; it only pulls all three
exact image digests and starts the stack with `up --no-build`. Update the
remote Compose/configuration files separately before deploying configuration
changes.

The deployed `photo-sync` service reads the target's local `./imports` and
regenerates the static site whenever either that library or the deployed
frontend source changes.

## Stack

- Astro 5 static generation and image optimization
- React 19 gallery, search, and lightbox islands
- TypeScript and Sharp import tooling
- Go 1.22 HTTP API
- Postgres 16
- Garage 2.3 S3-compatible object storage
- Nginx and Cloudflare Tunnel in production
