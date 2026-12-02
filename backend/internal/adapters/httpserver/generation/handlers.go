package generation

import (
	"errors"
	"net/http"

	"photo-portfolio/auth/internal/adapters/httpserver/shared"
	"photo-portfolio/auth/internal/core/models"
	"photo-portfolio/auth/internal/core/services/generations"
)

func (h handlers) listCatalogPhotos(w http.ResponseWriter, r *http.Request) {
	photos, err := h.service.ListCatalogPhotos(r.Context(), r.URL.Query().Get("directory"))
	if writeServiceRefusal(w, err) {
		return
	}
	if err != nil {
		h.logger.Warn("generator catalog fetch failed", "error", err)
		http.Error(w, "could not load catalog", http.StatusServiceUnavailable)
		return
	}
	shared.WriteJSON(w, http.StatusOK, map[string]any{"photos": photos})
}

func (h handlers) catalogManifest(w http.ResponseWriter, r *http.Request) {
	manifest, err := h.service.CatalogManifest(r.Context())
	if err != nil {
		h.logger.Warn("generator catalog manifest fetch failed", "error", err)
		http.Error(w, "could not load catalog manifest", http.StatusServiceUnavailable)
		return
	}
	shared.WriteJSON(w, http.StatusOK, manifest)
}

func (h handlers) updatePhotoMetadata(w http.ResponseWriter, r *http.Request) {
	var update models.PhotoMetadataUpdate
	if err := shared.DecodeJSON(w, r, &update, 1<<20); err != nil {
		http.Error(w, "invalid photo metadata", http.StatusBadRequest)
		return
	}
	err := h.service.UpdatePhotoMetadata(r.Context(), update)
	if writeServiceRefusal(w, err) {
		return
	}
	if err != nil {
		h.logger.Warn("metadata refresh failed", "sourcePath", update.SourcePath, "error", err)
		http.Error(w, "metadata update failed; verify the photo fingerprint and backend logs", http.StatusConflict)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h handlers) updateSiteSettings(w http.ResponseWriter, r *http.Request) {
	var settings models.SiteSettings
	if err := shared.DecodeJSON(w, r, &settings, 1<<20); err != nil {
		http.Error(w, "invalid site settings", http.StatusBadRequest)
		return
	}
	err := h.service.UpdateSiteSettings(r.Context(), settings)
	if writeServiceRefusal(w, err) {
		return
	}
	if err != nil {
		h.logger.Warn("site settings update failed", "error", err)
		http.Error(w, "could not update site settings", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h handlers) begin(w http.ResponseWriter, r *http.Request) {
	var generation models.Generation
	if err := shared.DecodeJSON(w, r, &generation, 1<<20); err != nil {
		http.Error(w, "invalid generation", http.StatusBadRequest)
		return
	}
	generation, err := h.service.Begin(r.Context(), generation)
	if writeServiceRefusal(w, err) {
		return
	}
	if errors.Is(err, generations.ErrRevisionCheck) {
		h.logger.Warn("catalog revision check failed", "error", err)
		http.Error(w, "could not check catalog revision", http.StatusServiceUnavailable)
		return
	}
	if err != nil {
		h.logger.Warn("generation start failed", "generation", generation.ID, "error", err)
		http.Error(w, "could not start generation", http.StatusServiceUnavailable)
		return
	}
	shared.WriteJSON(w, http.StatusAccepted, generation)
}

func (h handlers) get(w http.ResponseWriter, r *http.Request) {
	generation, err := h.service.Get(r.Context(), r.PathValue("generationID"))
	if err != nil {
		writeLookupError(w, err)
		return
	}
	shared.WriteJSON(w, http.StatusOK, generation)
}

func (h handlers) stagePhoto(w http.ResponseWriter, r *http.Request) {
	var photo models.GenerationPhoto
	if err := shared.DecodeJSON(w, r, &photo, 10<<20); err != nil {
		http.Error(w, "invalid generation photo", http.StatusBadRequest)
		return
	}
	photo.ID = r.PathValue("photoID")
	err := h.service.StagePhoto(r.Context(), r.PathValue("generationID"), photo)
	if writeServiceRefusal(w, err) {
		return
	}
	if err != nil {
		h.logger.Warn("generation photo stage failed", "photo", photo.ID, "error", err)
		http.Error(w, "could not stage generation photo", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h handlers) stageDeletion(w http.ResponseWriter, r *http.Request) {
	var deletion models.GenerationDeletion
	if err := shared.DecodeJSON(w, r, &deletion, 1<<20); err != nil {
		http.Error(w, "invalid generation deletion", http.StatusBadRequest)
		return
	}
	err := h.service.StageDeletion(r.Context(), r.PathValue("generationID"), deletion)
	if writeServiceRefusal(w, err) {
		return
	}
	if err != nil {
		h.logger.Warn("generation deletion stage failed", "sourcePath", deletion.SourcePath, "error", err)
		http.Error(w, "could not stage generation deletion", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h handlers) stageAlbum(w http.ResponseWriter, r *http.Request) {
	var album models.GenerationAlbum
	if err := shared.DecodeJSON(w, r, &album, 2<<20); err != nil {
		http.Error(w, "invalid generation album", http.StatusBadRequest)
		return
	}
	album.Path = r.PathValue("path")
	err := h.service.StageAlbum(r.Context(), r.PathValue("generationID"), album)
	if writeServiceRefusal(w, err) {
		return
	}
	if err != nil {
		h.logger.Warn("generation album stage failed", "album", album.Path, "error", err)
		http.Error(w, "could not stage generation album", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h handlers) publish(w http.ResponseWriter, r *http.Request) {
	var settings models.SiteSettings
	if r.Body != nil && r.ContentLength != 0 {
		if err := shared.DecodeJSON(w, r, &settings, 1<<20); err != nil {
			http.Error(w, "invalid generation settings", http.StatusBadRequest)
			return
		}
	}
	revision, err := h.service.Publish(r.Context(), r.PathValue("generationID"), settings)
	if err != nil {
		h.logger.Warn("generation publish failed", "generation", r.PathValue("generationID"), "error", err)
		status := http.StatusConflict
		if errors.Is(err, models.ErrNotFound) {
			status = http.StatusNotFound
		}
		http.Error(w, err.Error(), status)
		return
	}
	shared.WriteJSON(w, http.StatusOK, map[string]int64{"revision": revision})
}

func (h handlers) fail(w http.ResponseWriter, r *http.Request) {
	var payload struct {
		Error string `json:"error"`
	}
	if err := shared.DecodeJSON(w, r, &payload, 1<<20); err != nil {
		http.Error(w, "invalid generation error", http.StatusBadRequest)
		return
	}
	if err := h.service.Fail(r.Context(), r.PathValue("generationID"), payload.Error); err != nil {
		h.logger.Warn("generation failure state update failed", "error", err)
		http.Error(w, "could not record generation failure", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// writeServiceRefusal writes a response for a request the generations
// service refused and reports whether it did.
func writeServiceRefusal(w http.ResponseWriter, err error) bool {
	var refusal *generations.Error
	if !errors.As(err, &refusal) {
		return false
	}
	status := http.StatusBadRequest
	switch refusal.Kind {
	case generations.KindConflict:
		status = http.StatusConflict
	case generations.KindUnavailable:
		status = http.StatusServiceUnavailable
	}
	http.Error(w, refusal.Message, status)
	return true
}

func writeLookupError(w http.ResponseWriter, err error) {
	status := http.StatusServiceUnavailable
	if errors.Is(err, models.ErrNotFound) {
		status = http.StatusNotFound
	}
	http.Error(w, err.Error(), status)
}
