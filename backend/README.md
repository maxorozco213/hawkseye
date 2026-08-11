# Photo Portfolio Backend

The Go backend is the private runtime API for the portfolio. It owns the shared
password gate, stores catalog data in Postgres, and streams full-resolution
objects from Garage. Static pages and thumbnails are built by the frontend
`photo-sync` service; the backend does not render the site.

## Supported routes

Access and health:

- `GET /healthz` checks the backend's required dependencies, including Postgres
  and Garage.
- `GET /access/login` renders the shared-password form.
- `POST /access/login` verifies `SITE_PASSWORD` and creates the access cookie.
- `POST /access/logout` removes the cookie.
- `GET /access/check` is used by Astro development middleware and production
  Nginx.

Photo reads:

- `GET /api/v1/photos` returns the Postgres-backed catalog.
- `HEAD /api/v1/photos/{object-key...}` returns object metadata.
- `GET /api/v1/photos/{object-key...}` streams an original from Garage.

Private import and maintenance routes:

- `PUT /api/v1/photos/index` reconciles the authoritative catalog and albums,
  deleting removed originals from Garage before removing their Postgres rows
  and returning the deleted storage keys.
- `PUT /api/v1/photos/{object-key...}` stores an original at a deterministic
  key.
- `POST /api/v1/photos` accepts multipart uploads.
- `DELETE /api/v1/photos/{object-key...}` deletes an object from Garage.

All routes except `/healthz` and `/access/*` require either the signed access
cookie or the site password in `X-Portfolio-Password`. Production Nginx exposes
only read methods under `/api/`; `photo-sync` uses the mutation routes over the
private Compose network.

Multipart uploads accept at most 50 raster files, 50 MiB per file, and 256 MiB
per request. The production sync workflow is preferred because it also
validates and decodes images, indexes metadata, and generates frontend content.

## Configuration

Required:

- `GARAGE_ACCESS_KEY`
- `GARAGE_SECRET_KEY`
- `SITE_PASSWORD`

Optional settings and defaults:

| Variable | Default |
| --- | --- |
| `AUTH_HTTP_PORT` | `4000` |
| `AUTH_DATABASE_URL` | `postgres://auth@db:5432/auth?sslmode=disable` |
| `AUTH_LOG_LEVEL` | `info` |
| `AUTH_SHUTDOWN_TIMEOUT_SECONDS` | `10` |
| `GARAGE_S3_ENDPOINT` | `http://garage:3900` |
| `GARAGE_S3_REGION` | `garage` |
| `GARAGE_BUCKET` | `photos` |

Database migrations are embedded in the binary and run when the Postgres
adapter connects. `/healthz` is unhealthy if either Postgres or Garage is
unavailable.

## Run with Compose

From the repository root:

```bash
./scripts/docker-up.sh --build -d
curl --fail http://localhost:4000/healthz
```

The development Compose file binds port 4000 to `127.0.0.1`. The production
Compose file exposes it only to the internal network.

## Verify the backend

```bash
cd backend
gofmt -w ./cmd ./internal
go test ./...
go build ./...
```

## Code layout

```text
backend/
├── cmd/main.go                 # composition and graceful shutdown
├── internal/core/interfaces/  # storage and service ports
├── internal/core/models/      # photo and catalog models
├── internal/core/services/    # service behavior and dependency health
└── internal/adapters/         # HTTP, Postgres, Garage, token, and logging
```
