package main

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"testing"

	"photo-portfolio/auth/internal/adapters/storage/garage"
)

func TestConnectPostgresDoesNotServeAnEmptyCatalogWhenUnavailable(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	cfg := garage.Config{DatabaseURL: "postgres://unused:unused@127.0.0.1:1/unused?sslmode=disable"}
	repo, closeDB, err := connectPostgres(ctx, cfg, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err == nil {
		t.Fatal("database initialization failure must propagate to startup")
	}
	if closeDB != nil {
		defer closeDB()
	}
	if repo != nil {
		t.Fatal("database initialization failed but returned a usable repository; startup must fail instead of serving an empty catalog")
	}
}

type healthCheckFunc func(context.Context) error

func (check healthCheckFunc) Health(ctx context.Context) error { return check(ctx) }

func TestDependencyHealthReportsBothFailures(t *testing.T) {
	databaseErr, storageErr := errors.New("database unavailable"), errors.New("bucket unavailable")
	health := dependencyHealth{
		database: healthCheckFunc(func(context.Context) error { return databaseErr }),
		storage:  healthCheckFunc(func(context.Context) error { return storageErr }),
	}
	checks := health.HealthChecks(context.Background())
	if len(checks) != 2 || !errors.Is(checks["database"], databaseErr) || !errors.Is(checks["object_storage"], storageErr) {
		t.Fatalf("dependency health must report both failures: %v", checks)
	}
}
