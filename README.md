# Photo Portfolio

A static Astro photo portfolio with responsive galleries, tag-driven albums, client-side search, and an accessible lightbox.

## Static photo workflow

Photos live outside Git. On startup or build, the scanner reads the photo directory, synchronizes full-resolution originals to Garage, copies thumbnail inputs into ignored Astro content, and generates:

- one typed content entry per photo;
- album pages from each photo's `albums` tags;
- a featured home gallery;
- searchable metadata for tags, location, date, type, and custom fields.

Astro generates and serves the responsive thumbnail grid. Opening a photo loads the original through the Go API from Garage. Adding or changing photos may require restarting the frontend so the scanner runs again. Unchanged libraries reuse the generated index, Garage objects, and Astro's optimized-image cache.

## Docker quick start

```bash
mkdir -p photos
cp .env.example .env
docker compose up --build
```

Open `http://localhost:8080`. The default Compose stack starts Astro, the Go API, Postgres, and Garage; it mounts `PHOTO_DIRECTORY` read-only at `/photos`. The API health check is available at `http://localhost:4000/healthz`.

After adding photos or metadata:

```bash
docker compose restart frontend
```

Fedora/SELinux:

```bash
docker compose -f docker-compose.yml -f docker-compose.fedora.yml up --build
```

## Photo directory

Directories automatically become albums and preserve their hierarchy. `/albums` shows top-level folders, a parent such as `/albums/washington` shows its immediate child albums, and a leaf such as `/albums/washington/barclay-lake` shows that folder's photos. The special `featured/` directory places photos on the home page without creating a `featured` album.
If files are still being transferred during a scan, changing files are omitted with a warning instead of producing a broken build; scan again after the transfer finishes.

```text
photos/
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
IMAGE_DIRECTORY=/absolute/path/to/photos \
PHOTO_STORAGE_API_URL=http://localhost:4000/api \
PUBLIC_API_BASE_URL=/api \
corepack pnpm run scan
API_PROXY_TARGET=http://localhost:4000 corepack pnpm run dev
```

Quality gates:

```bash
corepack pnpm run lint
corepack pnpm run typecheck
SKIP_SCAN=true corepack pnpm run build
```

Generated content lives under `frontend/src/content/` and is ignored by Git. The scanner copies source images there for Astro thumbnail generation and synchronizes originals to deterministic `library/` keys in Garage. On later scans it uses file versions and Garage `HEAD` checks to upload only missing or changed originals.

The scanner fingerprints photo paths, sizes, timestamps, sidecars, and its own indexing logic. If that fingerprint is unchanged, it reuses the generated index. Astro's content-addressed image cache is preserved separately, including through local Docker restarts and BuildKit production rebuilds. Removing the `frontend_node_modules` volume or clearing the Docker build cache causes one cold image-processing build.

## Static production build

Scan the source library before building:

```bash
cd frontend
IMAGE_DIRECTORY=/absolute/path/to/photos \
PHOTO_STORAGE_API_URL=http://localhost:4000/api \
PUBLIC_API_BASE_URL=/api \
corepack pnpm run scan
SKIP_SCAN=true corepack pnpm run build
```

Serve `frontend/dist/` with an `/api/` reverse proxy to the Go backend, or use the included Nginx image after scanning:

```bash
docker compose -f docker-compose.prod.yml up --build frontend
```

## Database and object storage

The Go API, Postgres, and Garage run in the default stack. Astro's development server and production Nginx proxy same-origin `/api/` requests to Go, so full images also work from phones and other devices on the network.

Garage data persists in the `garage_data` volume. The optional `uploads` profile now adds pgAdmin; the backend upload endpoints and Garage itself are already active by default:

```bash
docker compose --profile uploads up --build
```

## Tech stack

- Astro 5 static generation and image optimization
- React 19 islands for search, gallery state, and lightbox interactions
- TypeScript content schemas
- Custom mobile-first CSS
