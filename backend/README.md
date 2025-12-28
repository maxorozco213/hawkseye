# Auth Service (Hexagonal)

Go auth API organized with a hexagonal structure: the domain lives in `services`, the edges in `adapters`, and contracts in `interfaces`. `cmd` composes everything into a running service. Module path is `photo-portfolio/auth` (imports are local, without a GitHub prefix).

## Layout

```
backend/
├── cmd/authservice/        # Program entry; wires config + adapters into services
├── internal/config/        # Env-driven configuration (ports, DSN, timeouts, log level)
├── internal/interfaces/    # Hexagon interfaces (ports) for services/adapters
├── internal/services/      # Domain/application logic (business rules)
│   └── auth/               # Auth service implementation
├── internal/adapters/      # Edge implementations of interfaces
│   ├── httpserver/         # HTTP API (handlers map to service calls)
│   ├── postgres/           # User repository (and noop fallback)
│   ├── storage/garage/     # Object storage client
│   ├── token/              # Token issuer (in-memory)
│   └── logger/             # Structured logging helper
├── Dockerfile*, go.mod     # Build and module metadata
└── tmp/                    # Local scratch space (ignored)
```

## How the layers interact

- `interfaces` define inbound and outbound contracts: service APIs plus repos/token/blob interfaces.
- `services` depend only on `interfaces` to express business logic (e.g., auth workflows).
- `adapters` implement those interfaces for real systems (HTTP, Postgres, Garage, token issuer, logging).
- `cmd/authservice` reads configuration, constructs adapters, injects them into services, and starts the HTTP server.

## Running locally

```bash
cd backend
go run ./cmd/authservice
```

Key env vars (see `internal/config` defaults): `AUTH_HTTP_PORT`, `AUTH_DATABASE_URL`, `AUTH_LOG_LEVEL`, `AUTH_SHUTDOWN_TIMEOUT_SECONDS`, `GARAGE_S3_ENDPOINT`, `GARAGE_ACCESS_KEY`, `GARAGE_SECRET_KEY`.
