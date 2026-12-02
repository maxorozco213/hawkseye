// Package media serves original and thumbnail files by their public media
// keys, with long-lived caching.
package media

import (
	"net/http"

	"photo-portfolio/auth/internal/adapters/httpserver/shared"
	"photo-portfolio/auth/internal/core/interfaces"
	mediasvc "photo-portfolio/auth/internal/core/services/media"
)

type handlers struct {
	service      *mediasvc.Service
	photoService interfaces.PhotoService
	logger       shared.Logger
}

func Register(mux *http.ServeMux, service *mediasvc.Service, photoService interfaces.PhotoService, logger shared.Logger) {
	h := handlers{service: service, photoService: photoService, logger: logger}
	for _, kind := range []string{mediasvc.KindOriginal, mediasvc.KindThumbnail} {
		mux.HandleFunc("GET /media/"+kind+"/{key...}", h.serve(kind))
		mux.HandleFunc("HEAD /media/"+kind+"/{key...}", h.serve(kind))
	}
}
