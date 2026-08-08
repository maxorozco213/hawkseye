# Photo Portfolio API

Go API organized with ports and adapters. `cmd/main.go` composes core services with HTTP, Postgres, Garage S3, in-memory token, and structured logging adapters.

## Layout

```text
backend/
├── cmd/main.go                 # composition root and graceful shutdown
├── internal/core/interfaces/  # service and storage ports
├── internal/core/models/      # API/domain data
├── internal/core/services/    # auth and photo behavior
└── internal/adapters/         # HTTP, Postgres, Garage, token, logging
```

## Routes

- `GET /healthz`
- `POST /api/v1/signup` (scaffold; not implemented)
- `POST /api/v1/login` (scaffold; not implemented)
- `GET /api/v1/profile` (scaffold; auth persistence is not implemented)
- `POST /api/v1/photos` (multipart fields: `album`, one or more `photos`)
- `GET /api/v1/photos` (Postgres-backed catalog)
- `PUT /api/v1/photos/index` (catalog import/upsert)
- `PUT /api/v1/photos/{object-key...}` (deterministic scanner sync)
- `HEAD /api/v1/photos/{object-key...}` (object existence and size)
- `GET /api/v1/photos/{object-key...}`
- `DELETE /api/v1/photos/{object-key...}`

Photo uploads accept up to 50 raster image files, 50 MiB each, and 256 MiB per request. They are stored in the configured Garage bucket under an album prefix. Object reads stream through the API so Garage credentials remain server-side.

## Run and verify

The default repository Compose stack starts the API, Postgres, and Garage. Startup applies the embedded photo-library migrations, and the health endpoint verifies both persistence services:

```bash
docker compose up --build
curl --fail http://localhost:4000/healthz
```

Garage-backed upload routes are active by default:

```bash
curl -F album=uploads -F photos=@/path/to/photo.jpg http://localhost:4000/api/v1/photos
```

For code-only verification:

```bash
cd backend
gofmt -w ./cmd ./internal
go test ./...
go build ./...
```

Required settings are `GARAGE_ACCESS_KEY`, `GARAGE_SECRET_KEY`, and
`SITE_PASSWORD`. The site password protects every API route except `/healthz`
and the `/access/*` login flow. Internal import requests may provide the same
password in `X-Portfolio-Password`. Optional settings with defaults are
`AUTH_HTTP_PORT`, `AUTH_DATABASE_URL`, `AUTH_LOG_LEVEL`,
`AUTH_SHUTDOWN_TIMEOUT_SECONDS`, `GARAGE_S3_ENDPOINT`, `GARAGE_S3_REGION`, and
`GARAGE_BUCKET`.
