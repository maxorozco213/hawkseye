package httpserver

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

const (
	maxGeneratorOriginalBytes  = 256 << 20
	maxGeneratorThumbnailBytes = 32 << 20
)

func registerGenerationRoutes(
	mux *http.ServeMux,
	repository interfaces.GenerationRepository,
	photoService interfaces.PhotoService,
	logger Logger,
) {
	mux.HandleFunc("GET /private/v1/catalog/photos", func(w http.ResponseWriter, r *http.Request) {
		directory := strings.TrimSpace(r.URL.Query().Get("directory"))
		if strings.Contains(directory, "..") || strings.Contains(directory, "\\") {
			http.Error(w, "invalid catalog directory", http.StatusBadRequest)
			return
		}
		var (
			photos []models.CatalogPhoto
			err    error
		)
		if scoped, ok := repository.(interfaces.DirectoryPhotoCatalog); ok {
			photos, err = scoped.ListPhotosInDirectory(r.Context(), directory)
		} else {
			photos, err = repository.ListPhotos(r.Context())
			if directory != "" {
				filtered := make([]models.CatalogPhoto, 0, len(photos))
				for _, photo := range photos {
					matches := directory == "." && !strings.Contains(photo.SourcePath, "/")
					if directory != "." {
						matches = photo.SourcePath == directory || strings.HasPrefix(photo.SourcePath, directory+"/")
					}
					if matches {
						filtered = append(filtered, photo)
					}
				}
				photos = filtered
			}
		}
		if err != nil {
			logger.Warn("generator catalog fetch failed", "error", err)
			http.Error(w, "could not load catalog", http.StatusServiceUnavailable)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"photos": photos})
	})

	mux.HandleFunc("POST /private/v1/generations", func(w http.ResponseWriter, r *http.Request) {
		var generation models.Generation
		if err := decodeJSON(w, r, &generation, 1<<20); err != nil {
			http.Error(w, "invalid generation", http.StatusBadRequest)
			return
		}
		if strings.TrimSpace(generation.ID) == "" || strings.TrimSpace(generation.Fingerprint) == "" {
			http.Error(w, "generation id and fingerprint are required", http.StatusBadRequest)
			return
		}
		generation.ScopePath = strings.Trim(generation.ScopePath, "/")
		if strings.Contains(generation.ScopePath, "..") || strings.Contains(generation.ScopePath, "\\") {
			http.Error(w, "invalid generation scope", http.StatusBadRequest)
			return
		}
		generation.Status = "building"
		if err := repository.BeginGeneration(r.Context(), generation); err != nil {
			logger.Warn("generation start failed", "generation", generation.ID, "error", err)
			http.Error(w, "could not start generation", http.StatusServiceUnavailable)
			return
		}
		writeJSON(w, http.StatusAccepted, generation)
	})

	mux.HandleFunc("GET /private/v1/generations/{generationID}", func(w http.ResponseWriter, r *http.Request) {
		generation, err := repository.GetGeneration(r.Context(), r.PathValue("generationID"))
		if err != nil {
			writeGenerationError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, generation)
	})

	mux.HandleFunc("PUT /private/v1/generations/{generationID}/photos/{photoID}", func(w http.ResponseWriter, r *http.Request) {
		var photo models.GenerationPhoto
		if err := decodeJSON(w, r, &photo, 10<<20); err != nil {
			http.Error(w, "invalid generation photo", http.StatusBadRequest)
			return
		}
		photo.ID = r.PathValue("photoID")
		if photo.SourcePath == "" || photo.OriginalKey == "" || photo.ThumbnailKey == "" || photo.Width <= 0 || photo.Height <= 0 {
			http.Error(w, "incomplete generation photo", http.StatusBadRequest)
			return
		}
		if err := repository.UpsertGenerationPhoto(r.Context(), r.PathValue("generationID"), photo); err != nil {
			logger.Warn("generation photo stage failed", "photo", photo.ID, "error", err)
			http.Error(w, "could not stage generation photo", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("PUT /private/v1/generations/{generationID}/albums/{path...}", func(w http.ResponseWriter, r *http.Request) {
		var album models.GenerationAlbum
		if err := decodeJSON(w, r, &album, 2<<20); err != nil {
			http.Error(w, "invalid generation album", http.StatusBadRequest)
			return
		}
		album.Path = strings.Trim(r.PathValue("path"), "/")
		if album.Path == "" || album.Title == "" {
			http.Error(w, "album path and title are required", http.StatusBadRequest)
			return
		}
		if err := repository.UpsertGenerationAlbum(r.Context(), r.PathValue("generationID"), album); err != nil {
			logger.Warn("generation album stage failed", "album", album.Path, "error", err)
			http.Error(w, "could not stage generation album", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("POST /private/v1/generations/{generationID}/publish", func(w http.ResponseWriter, r *http.Request) {
		var settings models.SiteSettings
		if r.Body != nil && r.ContentLength != 0 {
			if err := decodeJSON(w, r, &settings, 1<<20); err != nil {
				http.Error(w, "invalid generation settings", http.StatusBadRequest)
				return
			}
		}
		if defaults := models.DefaultSiteSettings(); settings.FeaturedTitle == "" {
			settings.FeaturedTitle = defaults.FeaturedTitle
			settings.FeaturedSubtitle = defaults.FeaturedSubtitle
		}
		if err := repository.PublishGeneration(r.Context(), r.PathValue("generationID"), settings); err != nil {
			logger.Warn("generation publish failed", "generation", r.PathValue("generationID"), "error", err)
			status := http.StatusConflict
			if errors.Is(err, models.ErrNotFound) {
				status = http.StatusNotFound
			}
			http.Error(w, err.Error(), status)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("POST /private/v1/generations/{generationID}/fail", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Error string `json:"error"`
		}
		if err := decodeJSON(w, r, &payload, 1<<20); err != nil {
			http.Error(w, "invalid generation error", http.StatusBadRequest)
			return
		}
		if payload.Error == "" {
			payload.Error = "generation failed"
		}
		if err := repository.FailGeneration(r.Context(), r.PathValue("generationID"), payload.Error); err != nil {
			logger.Warn("generation failure state update failed", "error", err)
			http.Error(w, "could not record generation failure", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	registerGeneratorObjectRoutes(mux, photoService, logger)
}

func registerGeneratorObjectRoutes(mux *http.ServeMux, photoService interfaces.PhotoService, logger Logger) {
	for _, route := range []struct {
		method string
		path   string
		limit  int64
		kind   string
	}{
		{method: http.MethodPut, path: "PUT /private/v1/originals/{key...}", limit: maxGeneratorOriginalBytes, kind: "original"},
		{method: http.MethodHead, path: "HEAD /private/v1/originals/{key...}", limit: 0, kind: "original"},
		{method: http.MethodDelete, path: "DELETE /private/v1/originals/{key...}", limit: 0, kind: "original"},
		{method: http.MethodPut, path: "PUT /private/v1/thumbnails/{key...}", limit: maxGeneratorThumbnailBytes, kind: "thumbnail"},
		{method: http.MethodHead, path: "HEAD /private/v1/thumbnails/{key...}", limit: 0, kind: "thumbnail"},
		{method: http.MethodDelete, path: "DELETE /private/v1/thumbnails/{key...}", limit: 0, kind: "thumbnail"},
	} {
		route := route
		mux.HandleFunc(route.path, func(w http.ResponseWriter, r *http.Request) {
			key := r.PathValue("key")
			if route.method == http.MethodHead {
				info, err := photoService.Stat(r.Context(), key)
				if err != nil {
					w.WriteHeader(http.StatusNotFound)
					return
				}
				if info.ContentType != "" {
					w.Header().Set("Content-Type", info.ContentType)
				}
				if info.ContentLength >= 0 {
					w.Header().Set("Content-Length", fmt.Sprint(info.ContentLength))
				}
				w.WriteHeader(http.StatusOK)
				return
			}
			if route.method == http.MethodDelete {
				if err := photoService.Delete(r.Context(), key); err != nil {
					logger.Warn("generator object delete failed", "kind", route.kind, "key", key, "error", err)
					if strings.Contains(strings.ToLower(err.Error()), "not found") {
						w.WriteHeader(http.StatusNotFound)
						return
					}
					http.Error(w, "could not delete object", http.StatusBadGateway)
					return
				}
				w.WriteHeader(http.StatusNoContent)
				return
			}
			if r.ContentLength <= 0 || r.ContentLength > route.limit {
				http.Error(w, "object size is invalid", http.StatusBadRequest)
				return
			}
			contentType := strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0])
			if route.kind == "thumbnail" {
				contentType = "image/webp"
			}
			if !strings.HasPrefix(contentType, "image/") {
				http.Error(w, "image content type is required", http.StatusBadRequest)
				return
			}
			contents, err := io.ReadAll(io.LimitReader(r.Body, route.limit+1))
			if err != nil {
				http.Error(w, "could not read object", http.StatusBadRequest)
				return
			}
			if int64(len(contents)) != r.ContentLength || int64(len(contents)) > route.limit {
				http.Error(w, "object size is invalid", http.StatusBadRequest)
				return
			}
			if _, err := photoService.Store(r.Context(), key, bytes.NewReader(contents), int64(len(contents)), contentType); err != nil {
				logger.Warn("generator object store failed", "kind", route.kind, "key", key, "error", err)
				http.Error(w, "could not store object", http.StatusBadGateway)
				return
			}
			w.WriteHeader(http.StatusCreated)
		})
	}
}

func decodeJSON(w http.ResponseWriter, r *http.Request, value any, limit int64) error {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	return decoder.Decode(value)
}

func writeGenerationError(w http.ResponseWriter, err error) {
	status := http.StatusServiceUnavailable
	if errors.Is(err, models.ErrNotFound) {
		status = http.StatusNotFound
	}
	http.Error(w, err.Error(), status)
}
