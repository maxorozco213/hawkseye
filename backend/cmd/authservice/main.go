package main

import (
	"context"
	"errors"
	"log"
	"log/slog"
	"net/http"
	"os/signal"
	"syscall"
	"time"

	"github.com/maximilian/photo-portfolio/auth/internal/adapters/httpserver"
	"github.com/maximilian/photo-portfolio/auth/internal/adapters/logger"
	"github.com/maximilian/photo-portfolio/auth/internal/adapters/postgres"
	"github.com/maximilian/photo-portfolio/auth/internal/adapters/storage/garage"
	"github.com/maximilian/photo-portfolio/auth/internal/adapters/token"
	"github.com/maximilian/photo-portfolio/auth/internal/config"
	"github.com/maximilian/photo-portfolio/auth/internal/services/auth"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	cfg, err := config.FromEnv()
	if err != nil {
		log.Fatalf("invalid configuration: %v", err)
	}

	rootLogger := logger.New(cfg.LogLevel)
	rootLogger.Info("starting auth service", "http_port", cfg.HTTPPort)

	dbRepo, closeDB := connectPostgres(ctx, cfg, rootLogger)
	defer closeDB()

	tokens := token.NewMemoryIssuer(rootLogger.With("component", "token-issuer"))
	storage := garage.NewClient(cfg.GarageEndpoint, cfg.GarageAccessKey, cfg.GarageSecretKey, rootLogger.With("component", "garage"))

	authService := auth.NewService(dbRepo, tokens, storage, rootLogger.With("component", "auth-service"))

	server := httpserver.New(cfg.HTTPPort, authService, rootLogger.With("component", "http"))

	go func() {
		if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			rootLogger.Error("http server exited unexpectedly", "error", err)
			stop()
		}
	}()

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer cancel()

	rootLogger.Info("shutting down auth service")
	if err := server.Shutdown(shutdownCtx); err != nil {
		rootLogger.Error("graceful shutdown failed", "error", err)
	}
}

func connectPostgres(ctx context.Context, cfg config.Config, log *slog.Logger) (authRepository auth.Repository, closer func()) {
	log = log.With("component", "postgres")

	repo, err := postgres.New(ctx, cfg.DatabaseURL, log)
	if err != nil {
		log.Warn("postgres not available yet, using noop repository", "error", err)
		return postgres.NewNoop(log), func() {}
	}

	return repo, func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := repo.Close(shutdownCtx); err != nil {
			log.Warn("error closing postgres connection", "error", err)
		}
	}
}
