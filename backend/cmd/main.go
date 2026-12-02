package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"log/slog"
	"net/http"
	"os/signal"
	"sort"
	"syscall"
	"time"

	"photo-portfolio/auth/internal/adapters/httpserver"
	"photo-portfolio/auth/internal/adapters/httpserver/access"
	"photo-portfolio/auth/internal/adapters/logger"
	"photo-portfolio/auth/internal/adapters/storage/garage"
	"photo-portfolio/auth/internal/adapters/storage/postgres"
	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
	accesssvc "photo-portfolio/auth/internal/core/services/access"
	"photo-portfolio/auth/internal/core/services/generations"
	"photo-portfolio/auth/internal/core/services/media"
	"photo-portfolio/auth/internal/core/services/photos"
	"photo-portfolio/auth/internal/core/services/portfolio"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	cfg, err := garage.FromEnv()
	if err != nil {
		log.Fatalf("invalid configuration: %v", err)
	}
	accessConfig, err := access.LoadConfig(cfg.AlbumAccessFile)
	if err != nil {
		log.Fatalf("invalid album access configuration: %v", err)
	}

	rootLogger := logger.New(cfg.LogLevel)
	rootLogger.Info("starting backend", "http_port", cfg.HTTPPort)

	dbRepo, closeDB, err := connectPostgres(ctx, cfg, rootLogger)
	if err != nil {
		// Docker restarts the process when dependencies are not ready after a reboot.
		log.Fatalf("initialize database: %v", err)
	}
	defer closeDB()
	warnMissingAccessAlbums(ctx, accessConfig, dbRepo, rootLogger)

	storage, err := garage.NewClient(ctx, cfg.GarageEndpoint, cfg.GarageRegion, cfg.GarageAccessKey, cfg.GarageSecretKey, cfg.GarageBucket, rootLogger.With("component", "garage"))
	if err != nil {
		log.Fatalf("configure object storage: %v", err)
	}

	photoService := photos.NewService(storage, dbRepo, cfg.GarageBucket, rootLogger.With("component", "photo-service"))
	healthChecker := dependencyHealth{database: dbRepo, storage: storage}

	server, err := httpserver.New(httpserver.Config{
		Port:         cfg.HTTPPort,
		SitePassword: cfg.SitePassword,
		CookieSecret: cfg.AccessCookieSecret,
		Access:       accessConfig,
	}, httpserver.Services{
		Health:      healthChecker,
		Photos:      photoService,
		Portfolio:   portfolio.NewService(dbRepo),
		Media:       media.NewService(dbRepo),
		Generations: generations.NewService(dbRepo),
	}, rootLogger.With("component", "http"))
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

func warnMissingAccessAlbums(ctx context.Context, config accesssvc.Config, catalog interfaces.PortfolioCatalog, log *slog.Logger) {
	checkCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	albums, err := catalog.ListAlbums(checkCtx)
	if err != nil {
		log.Warn("could not validate album access paths", "error", err)
		return
	}
	for _, path := range missingAccessAlbums(config, albums) {
		log.Warn("album access path not found in catalog", "album", path)
	}
}

func missingAccessAlbums(config accesssvc.Config, albums []models.CatalogAlbum) []string {
	existing := make(map[string]struct{}, len(albums))
	for _, album := range albums {
		existing[album.Path] = struct{}{}
	}
	missing := make(map[string]struct{})
	for _, grant := range config.Grants {
		for _, album := range grant.Albums {
			if _, ok := existing[album]; !ok {
				missing[album] = struct{}{}
			}
		}
	}
	paths := make([]string, 0, len(missing))
	for path := range missing {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	return paths
}

type repository interface {
	interfaces.GenerationRepository
	interfaces.HealthChecker
	Close(ctx context.Context) error
}

type dependencyHealth struct {
	database interfaces.HealthChecker
	storage  interfaces.HealthChecker
}

func (h dependencyHealth) Health(ctx context.Context) error {
	if err := h.database.Health(ctx); err != nil {
		return fmt.Errorf("database: %w", err)
	}
	if err := h.storage.Health(ctx); err != nil {
		return fmt.Errorf("object storage: %w", err)
	}
	return nil
}

func (h dependencyHealth) HealthChecks(ctx context.Context) map[string]error {
	// Give both dependencies the full request deadline, even if one is slow.
	type result struct {
		name string
		err  error
	}
	results := make(chan result, 2)
	go func() { results <- result{"database", h.database.Health(ctx)} }()
	go func() { results <- result{"object_storage", h.storage.Health(ctx)} }()
	checks := make(map[string]error, 2)
	for range 2 {
		check := <-results
		checks[check.name] = check.err
	}
	return checks
}

func connectPostgres(ctx context.Context, cfg garage.Config, log *slog.Logger) (repository, func(), error) {
	log = log.With("component", "postgres")

	repo, err := postgres.New(ctx, cfg.DatabaseURL, log)
	if err != nil {
		return nil, nil, err
	}

	return repo, func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := repo.Close(shutdownCtx); err != nil {
			log.Warn("error closing postgres connection", "error", err)
		}
	}, nil
}
