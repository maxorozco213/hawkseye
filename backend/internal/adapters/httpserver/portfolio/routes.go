// Package portfolio serves the browser-facing portfolio JSON API.
package portfolio

import (
	"net/http"

	"photo-portfolio/auth/internal/adapters/httpserver/shared"
	portfoliosvc "photo-portfolio/auth/internal/core/services/portfolio"
)

type handlers struct {
	service *portfoliosvc.Service
	logger  shared.Logger
}

func Register(mux *http.ServeMux, service *portfoliosvc.Service, logger shared.Logger) {
	h := handlers{service: service, logger: logger}
	mux.HandleFunc("GET /api/v1/portfolio/home", h.home)
	mux.HandleFunc("GET /api/v1/portfolio/recents", h.recents)
	mux.HandleFunc("GET /api/v1/portfolio/albums", h.albums)
	mux.HandleFunc("GET /api/v1/portfolio/albums/{path...}", h.album)
	mux.HandleFunc("GET /api/v1/portfolio/search", h.search)
	// This short URL is the browser-facing pagination contract. Astro embeds
	// the first page in its SSR response and the React gallery follows this
	// link for subsequent pages.
	mux.HandleFunc("GET /api/photos", h.photos)
}
