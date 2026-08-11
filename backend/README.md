# Photo Portfolio Backend

The Go backend is the private catalog and media runtime behind the Astro SSR
frontend. It owns access control, Postgres catalog queries, generation
publication, paginated JSON, and Garage streaming. It renders only the access
login form; portfolio page HTML is rendered by Astro.

## Routes

- `GET /healthz` — dependency health check.
- `GET /access/login`, `POST /access/login`, `POST /access/logout` — shared
  password gate.
- `GET /api/v1/portfolio/home`, `/api/v1/portfolio/albums`,
  `/api/v1/portfolio/albums/{path...}`, and `/api/v1/portfolio/search` — Astro
  page-data endpoints. The short `GET /api/photos` endpoint handles browser
  pagination.
- `GET|HEAD /media/original/{key...}` and `/media/thumbnail/{key...}` —
  authenticated catalog-resolved Garage media with ETags.
- `GET /api/v1/photos` and legacy `/api/v1/photos/{key...}` — compatibility
  API and original reads.
- `/private/v1/*` — generator-only catalog, object, and generation endpoints;
  protected by the same private password header on the Compose network.

## Configuration

Required: `SITE_PASSWORD`, `GARAGE_ACCESS_KEY`, and `GARAGE_SECRET_KEY`.

Optional values include `AUTH_HTTP_PORT` (`4000`), `AUTH_DATABASE_URL`,
`AUTH_LOG_LEVEL`, `AUTH_SHUTDOWN_TIMEOUT_SECONDS`, `GARAGE_S3_ENDPOINT`,
`GARAGE_S3_REGION`, and `GARAGE_BUCKET` (`photos`).

Migrations are embedded in the binary and run when Postgres connects. The
generation-aware schema preserves existing `storage_key` values while adding
source paths, immutable media keys, fingerprints, dimensions, and staged
generation state.

## Local checks

```bash
gofmt -w ./cmd ./internal
go test ./...
go build ./...
```

The backend image has no portfolio template or static-asset bundle. Astro
builds its SSR server separately, and photo bytes are resolved only through
the authenticated media routes.
