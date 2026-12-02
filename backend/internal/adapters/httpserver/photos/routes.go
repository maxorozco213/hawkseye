// Package photos serves the legacy blob-storage photo API used by the
// dormant dashboard uploader.
package photos

import (
	"net/http"

	"photo-portfolio/auth/internal/adapters/httpserver/shared"
	"photo-portfolio/auth/internal/core/interfaces"
)

type handlers struct {
	photoService interfaces.PhotoService
	logger       shared.Logger
}

func Register(mux *http.ServeMux, photoService interfaces.PhotoService, logger shared.Logger) {
	h := handlers{photoService: photoService, logger: logger}
	mux.HandleFunc("GET /api/v1/photos", h.list)
	mux.HandleFunc("PUT /api/v1/photos/index", h.index)
	mux.HandleFunc("POST /api/v1/photos", h.upload)
	mux.HandleFunc("PUT /api/v1/photos/{key...}", h.store)
	mux.HandleFunc("HEAD /api/v1/photos/{key...}", h.stat)
	mux.HandleFunc("GET /api/v1/photos/{key...}", h.get)
	mux.HandleFunc("DELETE /api/v1/photos/{key...}", h.delete)
}
