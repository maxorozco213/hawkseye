package httpserver

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

const (
	maxGeneratorOriginalBytes  = 256 << 20
	maxGeneratorThumbnailBytes = 32 << 20
	publicationLeaseHeader     = "X-Photo-Publication-Lease"
	publicationLeaseTTL        = 5 * time.Minute
)

func registerGenerationRoutes(
	mux *http.ServeMux,
	repository interfaces.GenerationRepository,
	photoService interfaces.PhotoService,
	logger Logger,
) {
	registerPublicationLeaseRoutes(mux, repository, logger)
	registerPhotoMetadataRoute(mux, repository, logger)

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

	mux.HandleFunc("GET /private/v1/catalog/manifest", func(w http.ResponseWriter, r *http.Request) {
		manifest, err := repository.CatalogManifest(r.Context())
		if err != nil {
			logger.Warn("generator catalog manifest fetch failed", "error", err)
			http.Error(w, "could not load catalog manifest", http.StatusServiceUnavailable)
			return
		}
		if manifest.Photos == nil {
			manifest.Photos = []models.CatalogManifestEntry{}
		}
		writeJSON(w, http.StatusOK, manifest)
	})

	mux.HandleFunc("PUT /private/v1/site-settings", requirePublicationLease(repository, logger, func(w http.ResponseWriter, r *http.Request) {
		writer, ok := repository.(interfaces.SiteSettingsWriter)
		if !ok {
			http.Error(w, "site settings writer is unavailable", http.StatusServiceUnavailable)
			return
		}
		var settings models.SiteSettings
		if err := decodeJSON(w, r, &settings, 1<<20); err != nil {
			http.Error(w, "invalid site settings", http.StatusBadRequest)
			return
		}
		if settings.FeaturedTitle == "" {
			defaults := models.DefaultSiteSettings()
			settings.FeaturedTitle = defaults.FeaturedTitle
			if settings.FeaturedSubtitle == "" {
				settings.FeaturedSubtitle = defaults.FeaturedSubtitle
			}
		}
		if settings.FeaturedPhotos == nil {
			settings.FeaturedPhotos = []string{}
		}
		if err := writer.UpdateSiteSettings(r.Context(), settings); err != nil {
			logger.Warn("site settings update failed", "error", err)
			http.Error(w, "could not update site settings", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))

	mux.HandleFunc("POST /private/v1/generations", requirePublicationLease(repository, logger, func(w http.ResponseWriter, r *http.Request) {
		var generation models.Generation
		if err := decodeJSON(w, r, &generation, 1<<20); err != nil {
			http.Error(w, "invalid generation", http.StatusBadRequest)
			return
		}
		if strings.TrimSpace(generation.ID) == "" || strings.TrimSpace(generation.Fingerprint) == "" {
			http.Error(w, "generation id and fingerprint are required", http.StatusBadRequest)
			return
		}
		if generation.Mode == "" {
			generation.Mode = models.GenerationModeReplace
		}
		if generation.Mode != models.GenerationModeReplace && generation.Mode != models.GenerationModeAppend && generation.Mode != models.GenerationModeDelta {
			http.Error(w, "invalid generation mode", http.StatusBadRequest)
			return
		}
		if generation.ExpectedDeletions < 0 {
			http.Error(w, "expected deletions must be non-negative", http.StatusBadRequest)
			return
		}
		if generation.Mode == models.GenerationModeAppend && generation.ExpectedDeletions != 0 {
			http.Error(w, "append generations cannot stage deletions", http.StatusBadRequest)
			return
		}
		if generation.Mode == models.GenerationModeAppend || generation.Mode == models.GenerationModeDelta {
			if generation.ExpectedCatalogRevision == nil || *generation.ExpectedCatalogRevision < 1 {
				http.Error(w, "expected catalog revision is required for delta generations", http.StatusBadRequest)
				return
			}
			manifest, err := repository.CatalogManifest(r.Context())
			if err != nil {
				logger.Warn("catalog revision check failed", "error", err)
				http.Error(w, "could not check catalog revision", http.StatusServiceUnavailable)
				return
			}
			if manifest.Revision != *generation.ExpectedCatalogRevision {
				http.Error(w, fmt.Sprintf("catalog revision is stale: expected %d, current %d; run --sync-manifest", *generation.ExpectedCatalogRevision, manifest.Revision), http.StatusConflict)
				return
			}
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
	}))

	mux.HandleFunc("GET /private/v1/generations/{generationID}", func(w http.ResponseWriter, r *http.Request) {
		generation, err := repository.GetGeneration(r.Context(), r.PathValue("generationID"))
		if err != nil {
			writeGenerationError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, generation)
	})

	mux.HandleFunc("PUT /private/v1/generations/{generationID}/photos/{photoID}", requirePublicationLease(repository, logger, func(w http.ResponseWriter, r *http.Request) {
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
	}))

	mux.HandleFunc("POST /private/v1/generations/{generationID}/deletions", requirePublicationLease(repository, logger, func(w http.ResponseWriter, r *http.Request) {
		var deletion models.GenerationDeletion
		if err := decodeJSON(w, r, &deletion, 1<<20); err != nil || !validSourcePath(deletion.SourcePath) {
			http.Error(w, "invalid generation deletion", http.StatusBadRequest)
			return
		}
		if err := repository.StageGenerationDeletion(r.Context(), r.PathValue("generationID"), deletion); err != nil {
			logger.Warn("generation deletion stage failed", "sourcePath", deletion.SourcePath, "error", err)
			http.Error(w, "could not stage generation deletion", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))

	mux.HandleFunc("PUT /private/v1/generations/{generationID}/albums/{path...}", requirePublicationLease(repository, logger, func(w http.ResponseWriter, r *http.Request) {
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
	}))

	mux.HandleFunc("POST /private/v1/generations/{generationID}/publish", requirePublicationLease(repository, logger, func(w http.ResponseWriter, r *http.Request) {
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
		revision, err := repository.PublishGeneration(r.Context(), r.PathValue("generationID"), settings)
		if err != nil {
			logger.Warn("generation publish failed", "generation", r.PathValue("generationID"), "error", err)
			status := http.StatusConflict
			if errors.Is(err, models.ErrNotFound) {
				status = http.StatusNotFound
			}
			http.Error(w, err.Error(), status)
			return
		}
		writeJSON(w, http.StatusOK, map[string]int64{"revision": revision})
	}))

	mux.HandleFunc("POST /private/v1/generations/{generationID}/fail", requirePublicationLease(repository, logger, func(w http.ResponseWriter, r *http.Request) {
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
	}))

	registerGeneratorObjectRoutes(mux, repository, photoService, logger)
}

func validSourcePath(sourcePath string) bool {
	if sourcePath == "" || strings.HasPrefix(sourcePath, "/") || strings.Contains(sourcePath, "\\") || strings.Contains(sourcePath, "\x00") {
		return false
	}
	for _, segment := range strings.Split(sourcePath, "/") {
		if segment == "" || segment == "." || segment == ".." {
			return false
		}
	}
	return true
}

func registerGeneratorObjectRoutes(mux *http.ServeMux, repository interfaces.GenerationRepository, photoService interfaces.PhotoService, logger Logger) {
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
		handler := func(w http.ResponseWriter, r *http.Request) {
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
		}
		if route.method == http.MethodHead {
			mux.HandleFunc(route.path, handler)
		} else {
			mux.HandleFunc(route.path, requirePublicationLease(repository, logger, handler))
		}
	}
}

func registerPublicationLeaseRoutes(mux *http.ServeMux, repository interfaces.GenerationRepository, logger Logger) {
	mux.HandleFunc("POST /private/v1/publication-lease", func(w http.ResponseWriter, r *http.Request) {
		tokenBytes := make([]byte, 32)
		if _, err := rand.Read(tokenBytes); err != nil {
			logger.Warn("publication lease token generation failed", "error", err)
			http.Error(w, "could not acquire publication lease", http.StatusInternalServerError)
			return
		}
		lease, err := repository.AcquirePublicationLease(r.Context(), hex.EncodeToString(tokenBytes), publicationLeaseTTL)
		if err != nil {
			writePublicationLeaseError(w, err, "acquire", logger)
			return
		}
		writeJSON(w, http.StatusCreated, lease)
	})

	mux.HandleFunc("PUT /private/v1/publication-lease", func(w http.ResponseWriter, r *http.Request) {
		lease, err := repository.RenewPublicationLease(
			r.Context(),
			strings.TrimSpace(r.Header.Get(publicationLeaseHeader)),
			publicationLeaseTTL,
		)
		if err != nil {
			writePublicationLeaseError(w, err, "renew", logger)
			return
		}
		writeJSON(w, http.StatusOK, lease)
	})

	mux.HandleFunc("DELETE /private/v1/publication-lease", func(w http.ResponseWriter, r *http.Request) {
		if err := repository.ReleasePublicationLease(
			r.Context(),
			strings.TrimSpace(r.Header.Get(publicationLeaseHeader)),
		); err != nil {
			writePublicationLeaseError(w, err, "release", logger)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}

func requirePublicationLease(
	repository interfaces.GenerationRepository,
	logger Logger,
	next http.HandlerFunc,
) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := strings.TrimSpace(r.Header.Get(publicationLeaseHeader))
		if token == "" {
			http.Error(w, models.ErrPublicationLeaseLost.Error(), http.StatusConflict)
			return
		}
		guard, err := repository.LockPublicationMutation(r.Context(), token)
		if err != nil {
			writePublicationLeaseError(w, err, "validate", logger)
			return
		}
		defer func() {
			if err := guard.Release(); err != nil {
				logger.Warn("publication mutation lock release failed", "error", err)
			}
		}()
		next(w, r)
	}
}

func writePublicationLeaseError(w http.ResponseWriter, err error, operation string, logger Logger) {
	if errors.Is(err, models.ErrPublicationLeaseHeld) || errors.Is(err, models.ErrPublicationLeaseLost) {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	logger.Warn("publication lease operation failed", "operation", operation, "error", err)
	http.Error(w, "could not "+operation+" publication lease", http.StatusServiceUnavailable)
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
