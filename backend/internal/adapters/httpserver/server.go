package httpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
	"photo-portfolio/auth/internal/core/services/generations"
	"photo-portfolio/auth/internal/core/services/photos"
)

const (
	maxUploadBytes = 256 << 20
	maxPhotoBytes  = 50 << 20
	maxPhotoCount  = 50
)

func New(port string, sitePassword string, cookieSecret string, accessConfig AccessConfig, healthChecker interfaces.HealthChecker, photoService interfaces.PhotoService, logger Logger, catalogs ...interfaces.PortfolioCatalog) (*http.Server, error) {
	mux := http.NewServeMux()
	access, err := newAccessControl(sitePassword, cookieSecret, accessConfig)
	if err != nil {
		return nil, err
	}
	access.register(mux)
	portfolioCatalog := interfaces.PortfolioCatalog(newEmptyPortfolioCatalog())
	if len(catalogs) > 0 && catalogs[0] != nil {
		portfolioCatalog = catalogs[0]
	}
	registerPortfolioAPIRoutes(mux, portfolioCatalog, logger)
	registerMediaRoutes(mux, portfolioCatalog, photoService, logger)
	if generationRepository, ok := portfolioCatalog.(interfaces.GenerationRepository); ok {
		registerGenerationRoutes(mux, generations.NewService(generationRepository), photoService, logger)
	}
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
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
		writeJSON(w, code, map[string]any{"status": status, "services": services})
	})

	mux.HandleFunc("GET /api/v1/photos", func(w http.ResponseWriter, r *http.Request) {
		catalog, err := photoService.List(r.Context())
		if err != nil {
			logger.Warn("photo catalog fetch failed", "error", err)
			http.Error(w, "could not load photo catalog", http.StatusServiceUnavailable)
			return
		}
		for index := range catalog {
			catalog[index].URL = "/api/v1/photos/" + escapeObjectKey(catalog[index].Key)
		}
		writeJSON(w, http.StatusOK, map[string]any{"photos": catalog})
	})

	mux.HandleFunc("PUT /api/v1/photos/index", func(w http.ResponseWriter, r *http.Request) {
		var index models.PhotoIndex
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 10<<20))
		if err := decoder.Decode(&index); err != nil {
			http.Error(w, "invalid photo index", http.StatusBadRequest)
			return
		}
		removedKeys, err := photoService.Index(r.Context(), index)
		if err != nil {
			logger.Warn("photo catalog index failed", "error", err)
			http.Error(w, "could not index photo catalog", http.StatusServiceUnavailable)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"removedKeys": removedKeys})
	})

	mux.HandleFunc("POST /api/v1/photos", func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes)
		if err := r.ParseMultipartForm(32 << 20); err != nil {
			http.Error(w, "invalid multipart upload or upload is too large", http.StatusBadRequest)
			return
		}
		defer r.MultipartForm.RemoveAll()

		files := r.MultipartForm.File["photos"]
		if len(files) == 0 {
			http.Error(w, "at least one photo is required", http.StatusBadRequest)
			return
		}
		if len(files) > maxPhotoCount {
			http.Error(w, fmt.Sprintf("at most %d photos are allowed", maxPhotoCount), http.StatusBadRequest)
			return
		}

		album := r.FormValue("album")
		stored := make([]models.Photo, 0, len(files))
		for _, header := range files {
			if header.Size <= 0 || header.Size > maxPhotoBytes {
				http.Error(w, fmt.Sprintf("%s must be between 1 byte and 50 MiB", header.Filename), http.StatusBadRequest)
				return
			}

			file, err := header.Open()
			if err != nil {
				http.Error(w, "could not open uploaded photo", http.StatusBadRequest)
				return
			}

			prefix := make([]byte, 512)
			read, readErr := io.ReadFull(file, prefix)
			if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
				_ = file.Close()
				http.Error(w, "could not read uploaded photo", http.StatusBadRequest)
				return
			}
			prefix = prefix[:read]
			contentType := http.DetectContentType(prefix)
			if _, err := file.Seek(0, io.SeekStart); err != nil {
				_ = file.Close()
				http.Error(w, "could not rewind uploaded photo", http.StatusBadRequest)
				return
			}

			photo, err := photoService.Upload(r.Context(), album, header.Filename, file, header.Size, contentType)
			_ = file.Close()
			if err != nil {
				logger.Warn("photo upload failed", "filename", header.Filename, "error", err)
				status := http.StatusBadGateway
				if errors.Is(err, photos.ErrInvalidPhoto) {
					status = http.StatusBadRequest
				}
				http.Error(w, err.Error(), status)
				return
			}

			photo.URL = "/api/v1/photos/" + escapeObjectKey(photo.Key)
			stored = append(stored, photo)
		}

		writeJSON(w, http.StatusCreated, map[string]any{"photos": stored})
	})

	mux.HandleFunc("PUT /api/v1/photos/{key...}", func(w http.ResponseWriter, r *http.Request) {
		if r.ContentLength <= 0 || r.ContentLength > maxPhotoBytes {
			http.Error(w, "photo must be between 1 byte and 50 MiB", http.StatusBadRequest)
			return
		}

		contentType := strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0])
		contents, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxPhotoBytes))
		if err != nil || int64(len(contents)) != r.ContentLength {
			http.Error(w, "could not read complete photo", http.StatusBadRequest)
			return
		}
		photo, err := photoService.Store(
			r.Context(),
			r.PathValue("key"),
			bytes.NewReader(contents),
			r.ContentLength,
			contentType,
		)
		if err != nil {
			logger.Warn("photo storage sync failed", "key", r.PathValue("key"), "error", err)
			status := http.StatusBadGateway
			if errors.Is(err, photos.ErrInvalidPhoto) {
				status = http.StatusBadRequest
			}
			http.Error(w, err.Error(), status)
			return
		}

		photo.URL = "/api/v1/photos/" + escapeObjectKey(photo.Key)
		writeJSON(w, http.StatusCreated, photo)
	})

	mux.HandleFunc("HEAD /api/v1/photos/{key...}", func(w http.ResponseWriter, r *http.Request) {
		info, err := photoService.Stat(r.Context(), r.PathValue("key"))
		if err != nil {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if info.ContentType != "" {
			w.Header().Set("Content-Type", info.ContentType)
		}
		if info.ContentLength >= 0 {
			w.Header().Set("Content-Length", strconv.FormatInt(info.ContentLength, 10))
		}
		w.WriteHeader(http.StatusOK)
	})

	mux.HandleFunc("GET /api/v1/photos/{key...}", func(w http.ResponseWriter, r *http.Request) {
		blob, err := photoService.Open(r.Context(), r.PathValue("key"))
		if err != nil {
			logger.Warn("photo fetch failed", "key", r.PathValue("key"), "error", err)
			http.Error(w, "photo not found", http.StatusNotFound)
			return
		}
		defer blob.Body.Close()

		if blob.ContentType != "" {
			w.Header().Set("Content-Type", blob.ContentType)
		}
		if blob.ContentLength >= 0 {
			w.Header().Set("Content-Length", strconv.FormatInt(blob.ContentLength, 10))
		}
		w.Header().Set("Cache-Control", "private, no-cache")
		w.WriteHeader(http.StatusOK)
		if _, err := io.Copy(w, blob.Body); err != nil {
			logger.Warn("photo response interrupted", "key", r.PathValue("key"), "error", err)
		}
	})

	mux.HandleFunc("DELETE /api/v1/photos/{key...}", func(w http.ResponseWriter, r *http.Request) {
		if err := photoService.Delete(r.Context(), r.PathValue("key")); err != nil {
			logger.Warn("photo delete failed", "key", r.PathValue("key"), "error", err)
			http.Error(w, "could not delete photo", http.StatusBadGateway)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	return &http.Server{
		Addr:              ":" + port,
		Handler:           access.protect(mux),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       2 * time.Minute,
		WriteTimeout:      2 * time.Minute,
		IdleTimeout:       60 * time.Second,
	}, nil
}

func escapeObjectKey(key string) string {
	parts := strings.Split(key, "/")
	for index, part := range parts {
		parts[index] = url.PathEscape(part)
	}
	return strings.Join(parts, "/")
}

type Logger interface {
	Debug(msg string, args ...any)
	Warn(msg string, args ...any)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
