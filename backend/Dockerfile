# syntax=docker/dockerfile:1

FROM golang:1.22-alpine AS build

WORKDIR /app

COPY go.mod ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download

COPY . .
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache \
    CGO_ENABLED=0 GOOS=linux go build -o /bin/authservice ./cmd/authservice

FROM alpine:3.20
RUN addgroup -S auth && adduser -S auth -G auth
USER auth

COPY --from=build /bin/authservice /bin/authservice

EXPOSE 4000

ENTRYPOINT ["/bin/authservice"]
