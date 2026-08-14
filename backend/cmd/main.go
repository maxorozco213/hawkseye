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

	"photo-portfolio/auth/internal/adapters/httpserver"
	"photo-portfolio/auth/internal/adapters/logger"
	"photo-portfolio/auth/internal/adapters/storage/garage"
	"photo-portfolio/auth/internal/adapters/storage/postgres"
	"photo-portfolio/auth/internal/adapters/token"
	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/services/auth"
	"photo-portfolio/auth/internal/core/services/photos"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	cfg, err := garage.FromEnv()
	if err != nil {
		log.Fatalf("invalid configuration: %v", err)
	}
	accessConfig, err := httpserver.LoadAccessConfig(cfg.AlbumAccessFile)
	if err != nil {
		log.Fatalf("invalid album access configuration: %v", err)
	}

	rootLogger := logger.New(cfg.LogLevel)
	rootLogger.Info("starting auth service", "http_port", cfg.HTTPPort)

	dbRepo, closeDB := connectPostgres(ctx, cfg, rootLogger)
	defer closeDB()

	tokens := token.NewMemoryIssuer(rootLogger.With("component", "token-issuer"))
	storage, err := garage.NewClient(ctx, cfg.GarageEndpoint, cfg.GarageRegion, cfg.GarageAccessKey, cfg.GarageSecretKey, cfg.GarageBucket, rootLogger.With("component", "garage"))
	if err != nil {
		log.Fatalf("configure object storage: %v", err)
	}

	authService := auth.NewService(dbRepo, tokens, storage, rootLogger.With("component", "auth-service"))
	photoService := photos.NewService(storage, dbRepo, cfg.GarageBucket, rootLogger.With("component", "photo-service"))

	server, err := httpserver.New(cfg.HTTPPort, cfg.SitePassword, cfg.AccessCookieSecret, accessConfig, authService, photoService, rootLogger.With("component", "http"), dbRepo)
	if err != nil {
		log.Fatalf("configure access control: %v", err)
	}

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

type repository interface {
	auth.Repository
	interfaces.PhotoCatalog
	interfaces.PortfolioCatalog
	interfaces.GenerationRepository
}

func connectPostgres(ctx context.Context, cfg garage.Config, log *slog.Logger) (photoRepository repository, closer func()) {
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
