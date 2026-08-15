# syntax=docker/dockerfile:1

FROM golang:1.26-alpine AS build

WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -o /bin/authservice ./cmd

FROM alpine:latest
RUN addgroup -S auth && adduser -S auth -G auth
USER auth

COPY --from=build /bin/authservice /bin/authservice

EXPOSE 4000

ENTRYPOINT ["/bin/authservice"]
