// Package httpserver is the HTTP adapter: it mounts each route area's
// routes, backed by the application services it is given, behind access
// control.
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

// Config is the HTTP server's own configuration.
type Config struct {
	Port         string
	SitePassword string
	// CookieSecret signs access cookies; at least 32 characters.
	CookieSecret string
	Access       accesssvc.Config
}

// Services are the application services the routes call. Portfolio and
// Media default to an empty catalog; a nil Generations disables the private
// generator API.
type Services struct {
	Health      interfaces.HealthChecker
	Photos      interfaces.PhotoService
	Portfolio   *portfoliosvc.Service
	Media       *mediasvc.Service
	Generations *generations.Service
}

func New(config Config, services Services, logger shared.Logger) (*http.Server, error) {
	mux := http.NewServeMux()
	control, err := access.New(config.SitePassword, config.CookieSecret, config.Access)
	if err != nil {
		return nil, err
	}
	control.Register(mux)

	if services.Portfolio == nil {
		services.Portfolio = portfoliosvc.NewService(portfolio.NewEmptyCatalog())
	}
	if services.Media == nil {
		services.Media = mediasvc.NewService(portfolio.NewEmptyCatalog())
	}
	portfolio.Register(mux, services.Portfolio, logger)
	media.Register(mux, services.Media, services.Photos, logger)
	if services.Generations != nil {
		generation.Register(mux, services.Generations, services.Photos, logger)
	}
	photos.Register(mux, services.Photos, logger)
	mux.HandleFunc("GET /healthz", healthHandler(services.Health, logger))

	return &http.Server{
		Addr:              ":" + config.Port,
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
