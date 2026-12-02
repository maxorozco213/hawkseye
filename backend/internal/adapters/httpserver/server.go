// Package httpserver is the HTTP adapter: it builds the application services
// for each route area and mounts their routes behind access control.
package httpserver

import (
	"context"
	"net/http"
	"time"

	"photo-portfolio/auth/internal/adapters/httpserver/access"
	"photo-portfolio/auth/internal/adapters/httpserver/generation"
	"photo-portfolio/auth/internal/adapters/httpserver/media"
	"photo-portfolio/auth/internal/adapters/httpserver/photos"
	"photo-portfolio/auth/internal/adapters/httpserver/portfolio"
	"photo-portfolio/auth/internal/adapters/httpserver/shared"
	"photo-portfolio/auth/internal/core/interfaces"
	accesssvc "photo-portfolio/auth/internal/core/services/access"
	"photo-portfolio/auth/internal/core/services/generations"
	mediasvc "photo-portfolio/auth/internal/core/services/media"
	portfoliosvc "photo-portfolio/auth/internal/core/services/portfolio"
)

func New(port string, sitePassword string, cookieSecret string, accessConfig accesssvc.Config, healthChecker interfaces.HealthChecker, photoService interfaces.PhotoService, logger shared.Logger, catalogs ...interfaces.PortfolioCatalog) (*http.Server, error) {
	mux := http.NewServeMux()
	control, err := access.New(sitePassword, cookieSecret, accessConfig)
	if err != nil {
		return nil, err
	}
	control.Register(mux)

	catalog := interfaces.PortfolioCatalog(portfolio.NewEmptyCatalog())
	if len(catalogs) > 0 && catalogs[0] != nil {
		catalog = catalogs[0]
	}
	portfolio.Register(mux, portfoliosvc.NewService(catalog), logger)
	media.Register(mux, mediasvc.NewService(catalog), photoService, logger)
	if repository, ok := catalog.(interfaces.GenerationRepository); ok {
		generation.Register(mux, generations.NewService(repository), photoService, logger)
	}
	photos.Register(mux, photoService, logger)
	mux.HandleFunc("GET /healthz", healthHandler(healthChecker, logger))

	return &http.Server{
		Addr:              ":" + port,
		Handler:           control.Protect(mux),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       2 * time.Minute,
		WriteTimeout:      2 * time.Minute,
		IdleTimeout:       60 * time.Second,
	}, nil
}

func healthHandler(healthChecker interfaces.HealthChecker, logger shared.Logger) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		var checks map[string]error
		if detailed, ok := healthChecker.(interfaces.ServiceHealthChecker); ok {
			checks = detailed.HealthChecks(ctx)
		} else {
			checks = map[string]error{"backend": healthChecker.Health(ctx)}
		}
		status, code := "healthy", http.StatusOK
		services := make(map[string]string, len(checks))
		for name, err := range checks {
			services[name] = "healthy"
			if err != nil {
				services[name] = "down"
				status, code = "degraded", http.StatusServiceUnavailable
				logger.Warn("health check failed", "service", name, "error", err)
			}
		}
		w.Header().Set("Cache-Control", "no-store")
		shared.WriteJSON(w, code, map[string]any{"status": status, "services": services})
	}
}
