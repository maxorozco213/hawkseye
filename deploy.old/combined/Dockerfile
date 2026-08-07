# syntax=docker/dockerfile:1

FROM node:20-alpine AS frontend-build

RUN corepack enable \
    && corepack prepare "pnpm@9.12.0" --activate

WORKDIR /app
ENV ASTRO_TELEMETRY_DISABLED=1

COPY frontend/pnpm-lock.yaml frontend/package.json ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

COPY frontend/. .
RUN --mount=type=cache,target=/app/node_modules/.astro \
    SKIP_SCAN=true pnpm run build

FROM golang:alpine AS backend-build

WORKDIR /app
COPY backend/go.mod backend/go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download

COPY backend/. .
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=linux go build -o /bin/photo-portfolio-api ./cmd

FROM nginx:alpine AS runner

RUN apk add --no-cache dumb-init su-exec \
    && addgroup -S portfolio \
    && adduser -S portfolio -G portfolio

WORKDIR /usr/share/nginx/html

COPY --from=frontend-build /app/dist ./
COPY --from=backend-build /bin/photo-portfolio-api /usr/local/bin/photo-portfolio-api
COPY deploy/combined/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/combined/entrypoint.sh /usr/local/bin/combined-entrypoint
RUN chmod 0755 /usr/local/bin/combined-entrypoint

EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
    CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1

STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/bin/dumb-init", "--", "/usr/local/bin/combined-entrypoint"]
