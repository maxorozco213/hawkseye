# Photo Portfolio

A static Astro photo portfolio with responsive galleries, tag-driven albums, client-side search, and an accessible lightbox.

## Photo storage workflow

Full-resolution originals live only in Garage. Postgres stores their catalog, albums, tags, metadata, and likes. Astro keeps bounded 1600px WebP inputs for generating responsive thumbnails and static album pages.

The one-shot importer reads a staging directory and:

- uploads missing or changed originals to deterministic Garage keys;
- upserts the searchable catalog and album relationships in Postgres;
- generates small ignored thumbnail inputs for Astro;
- generates album pages and featured-photo metadata.

The browser loads the catalog from `GET /api/v1/photos`. Astro serves the thumbnail grid, while opening a photo streams the original from Garage through Go.

## Docker quick start

```bash
mkdir -p imports
docker compose up --build
```

Set the required Postgres and Garage credentials in an ignored `.env` or in the
deployment environment before starting the stack. Set `SITE_PASSWORD` to the
single password visitors must enter before any page, asset, photo, or API data is
served. Never commit `.env`.

When enabling the gate on a previously public deployment, purge any CDN cache
once so responses cached under the old public cache policy are removed.

Open `http://localhost:8080`. The default Compose stack starts Astro, the Go API, Postgres, and Garage. The API health check is available at `http://localhost:4000/healthz`.

To import photos, place them under `imports/`, then run:

```bash
docker compose stop frontend
docker compose --profile tools run --rm photo-import
docker compose up -d frontend
```

After a successful import, the files under `imports/` are duplicates and can be removed. Garage is the source of truth.

Fedora/SELinux:

```bash
docker compose -f docker-compose.yml -f docker-compose.fedora.yml up --build
```

## Import directory

Directories automatically become albums and preserve their hierarchy. `/albums` shows top-level folders, a parent such as `/albums/washington` shows its immediate child albums, and a leaf such as `/albums/washington/barclay-lake` shows that folder's photos. The special `featured/` directory places photos on the home page without creating a `featured` album.
If files are still being transferred during a scan, changing files are omitted with a warning instead of producing a broken build; scan again after the transfer finishes.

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

Photo files may be JPG/JPEG, PNG, WebP, AVIF, or GIF.
Before Garage or Postgres is changed, every discovered file must use one of
those extensions, its detected format must match the extension, and Sharp must
successfully decode its pixel data. A renamed or corrupt image aborts the import
with its path in the error.

## Photo metadata and tags

Add JSON beside an image using either `photo.jpg.json` (preferred) or `photo.json`:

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

Known fields:

- `title`, `alt`: display/accessibility text.
- `date`, `location`, `type`: searchable photo facts.
- `tags`: free-form searchable tags.
- `albums`: album tags; one photo may appear in multiple albums.
- `featured`: include the photo on the home page.
- `metadata`: arbitrary string or string-array fields.

Unknown top-level string, number, or string-array fields such as `camera`, `lens`, or `event` are also retained as searchable metadata. See [`examples/photo.jpg.json`](examples/photo.jpg.json).

Folder album membership and explicit `albums` values are combined. A photo belongs to every ancestor folder album, while explicit album tags remain top-level collections. For example, a photo under `street/night/` with `"albums": ["california"]` appears in `/albums/street`, `/albums/street/night`, and `/albums/california`.

Search is entirely client-side over metadata embedded in the static page. The top of `/albums` searches the complete library; home and individual album pages offer the same filtering within their current photo set.

## Local development

```bash
cd frontend
corepack pnpm install --frozen-lockfile
IMAGE_DIRECTORY=/absolute/path/to/imports \
PHOTO_STORAGE_API_URL=http://localhost:4000/api \
PUBLIC_API_BASE_URL=/api \
corepack pnpm run scan
API_PROXY_TARGET=http://localhost:4000 corepack pnpm run dev
```

Quality gates:

```bash
corepack pnpm run lint
corepack pnpm run typecheck
corepack pnpm test
corepack pnpm run test:coverage
SKIP_SCAN=true corepack pnpm run build
```

Frontend tests use Vitest with React Testing Library and Astro's component
container. `test` runs the suite once, `test:watch` reruns affected tests during
development, and `test:coverage` writes an HTML report to `frontend/coverage/`.

Generated content lives under `frontend/src/content/` and is ignored by Git. It contains metadata plus bounded WebP derivatives—not original files. On later imports, the scanner uses file versions and Garage `HEAD` checks to upload only missing or changed originals.

The scanner fingerprints photo paths, sizes, timestamps, sidecars, and its own indexing logic. If that fingerprint is unchanged, it reuses the generated index. Astro's content-addressed image cache is preserved separately, including through local Docker restarts and BuildKit production rebuilds. Removing the `frontend_node_modules` volume or clearing the Docker build cache causes one cold image-processing build.

## Static production build

Import the source library before building, then build from the generated thumbnail inputs:

```bash
cd frontend
IMAGE_DIRECTORY=/absolute/path/to/imports \
PHOTO_STORAGE_API_URL=http://localhost:4000/api \
PUBLIC_API_BASE_URL=/api \
corepack pnpm run scan
SKIP_SCAN=true corepack pnpm run build
```

Use the production wrapper to start Postgres, Garage, and the backend; import
the local `./imports` directory; and then build and start the current static
frontend:

```bash
./scripts/prod-docker-up.sh --build
```

Set `PHOTO_IMPORT_DIRECTORY` to use a directory other than `./imports`. The
import runs only when `--build` is present; ordinary starts do not rescan the
library. The importer is also available directly through the production tools
profile with `docker compose -f docker-compose.prod.yml --profile tools run
--rm photo-import` after the backend is healthy.

On Fedora, use the production SELinux override through its wrapper:

```bash
./scripts/fedora-prod-docker-up.sh --build
```

### Fedora CoreOS

Keep the deployment checkout and `.env` under `/var` (for example,
`/var/opt/photo-portfolio`); Fedora CoreOS keeps `/var` writable and persistent,
while the operating-system tree is read-only. The Fedora wrapper automatically
adds the SELinux-labelled Garage bind mount on both Fedora and Fedora CoreOS.

The wrapper supports `docker compose`, `docker-compose`, and `podman compose`.
For Podman, `podman compose version` must succeed first; Podman's Compose command
requires an installed external Compose provider. Run the production wrapper as
the same user that owns the container volumes and registry credentials:

```bash
cd /var/opt/photo-portfolio
./scripts/fedora-prod-docker-up.sh --build -d
```

Production services use `restart: unless-stopped` so a Docker daemon restart or
host reboot brings them back. A Podman deployment should additionally be managed
by systemd/Quadlet for guaranteed startup after a CoreOS reboot.

## Container images

GitHub Actions validates the frontend and backend on pull requests and pushes to
`master`. Container publication is manual: open the repository's Actions tab,
select **Build, publish, and deploy containers**, choose the Git ref to build,
and click **Run workflow**. The workflow builds and publishes both production
images to GitHub Container Registry, then deploys those exact image digests over
Tailscale SSH:

```text
ghcr.io/maxorozco213/photo-portfolio-frontend
ghcr.io/maxorozco213/photo-portfolio-backend
```

The default branch publishes `latest`, every published build gets a `sha-...`
tag, branch builds get the branch name, and version tags get semantic-version
tags. The workflow uses GitHub's built-in `GITHUB_TOKEN`; the repository workflow
permissions must allow read and write access to packages.

The publishing runner joins the deployment tailnet as an ephemeral `tag:deploy`
node and runs the deployment through `tailscale ssh`. Configure these GitHub
Actions repository secrets:

- `TS_OAUTH_CLIENT_ID`: a Tailscale OAuth client ID authorized to create
  `tag:deploy` auth keys.
- `TS_OAUTH_SECRET`: the OAuth client secret.
- `TS_DEPLOY_HOST`: the target machine's Tailscale IP address or MagicDNS name.
- `TS_DEPLOY_USER`: the Unix user accepted by the target's Tailscale SSH policy.
- `TS_DEPLOY_PATH`: the directory on the target containing the production
  environment configuration. The directory must already exist and be writable
  by `TS_DEPLOY_USER`;
  the workflow synchronizes the production Compose and Garage configuration
  files into it before each deployment.

The tailnet policy must allow `tag:deploy` to reach the target on TCP port 22.
If the target uses Tailscale SSH, its SSH policy must also accept `tag:deploy`
as a source for the intended Unix user. The target must have a working Docker
Compose or Podman Compose command, environment configuration in
`TS_DEPLOY_PATH`, access to its container engine, and permission to pull the
GHCR package when it is private. Its Compose provider must support `up --wait`
so the workflow fails instead of reporting success for an unhealthy deployment.

Pull the application image with:

```bash
docker pull ghcr.io/maxorozco213/photo-portfolio-frontend:latest
docker pull ghcr.io/maxorozco213/photo-portfolio-backend:latest
```

Deploy the pulled image alongside the separate Postgres and Garage services:

```bash
PHOTO_PORTFOLIO_FRONTEND_IMAGE=ghcr.io/maxorozco213/photo-portfolio-frontend:latest \
PHOTO_PORTFOLIO_BACKEND_IMAGE=ghcr.io/maxorozco213/photo-portfolio-backend:latest \
docker compose -f docker-compose.prod.yml up -d --no-build
```

Compose still pulls the standard Postgres and Garage images when they are not
already available locally.

## Database and object storage

The Go API, Postgres, and Garage run in the default stack. Astro's development server and production Nginx proxy same-origin `/api/` requests to Go, so full images also work from phones and other devices on the network.

Development and production use separate Compose projects
(`photo-portfolio-dev` and `photo-portfolio-prod`) so their persistent volumes
cannot be mixed accidentally. The backend database URL is derived from
`POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB`; use URL-safe characters
for these values. Postgres only uses them when initializing a new volume, so
credential changes for an existing database must be migrated explicitly.

Garage data persists in the `garage_data` volume. Do not use `docker compose down -v` unless you intend to delete the original library. The optional `uploads` profile adds pgAdmin; the backend upload endpoints and Garage itself are active by default:

```bash
docker compose --profile uploads up --build
```

Only the frontend is exposed to the local network by default. The frontend gate
and API use the same `SITE_PASSWORD`; successful login creates a signed,
HTTP-only cookie that remains valid for 30 days or until the password changes.
Direct API,
Postgres, pgAdmin, and Garage host ports bind to loopback, and production Nginx
allows only `GET`/`HEAD` requests through `/api/`. The shared password is basic
access control, so importer and mutation endpoints remain private.

## Tech stack

- Astro 5 static generation and image optimization
- React 19 islands for search, gallery state, and lightbox interactions
- TypeScript content schemas
- Custom mobile-first CSS
