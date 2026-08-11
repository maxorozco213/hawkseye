# Photo Portfolio Backend

The Go backend is the private runtime and server-rendered web application. It
owns access control, HTML templates, presentation assets, Postgres catalog
queries, generation publication, and Garage streaming.

## Routes

- `GET /healthz` — dependency health check.
- `GET /access/login`, `POST /access/login`, `POST /access/logout` — shared
  password gate.
- `GET /`, `/albums/`, `/albums/{path...}`, `/search` — Go SSR pages.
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

The HTML templates and browser assets are embedded under
`internal/adapters/httpserver`; they are part of the backend image and do not
depend on a separate static-site build.
