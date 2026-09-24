package httpserver

import (
	"net/http"
	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
	"time"
)

func registerPhotoMetadataRoute(mux *http.ServeMux, repository interfaces.GenerationRepository, logger Logger) {
	mux.HandleFunc("PATCH /private/v1/catalog/photo-metadata", requirePublicationLease(repository, logger, func(w http.ResponseWriter, r *http.Request) {
		writer, ok := repository.(interfaces.PhotoMetadataWriter)
		if !ok {
			http.Error(w, "metadata refresh unavailable; deploy the updated backend", http.StatusServiceUnavailable)
			return
		}
		var update models.PhotoMetadataUpdate
		if err := decodeJSON(w, r, &update, 1<<20); err != nil || !validSourcePath(update.SourcePath) || update.Fingerprint == "" || update.Metadata == nil {
			http.Error(w, "invalid photo metadata", http.StatusBadRequest)
			return
		}
		if update.CapturedAt != "" {
			if _, err := time.Parse(time.RFC3339Nano, update.CapturedAt); err != nil {
				http.Error(w, "invalid capture date", http.StatusBadRequest)
				return
			}
		}
		if err := writer.UpdatePhotoMetadata(r.Context(), update); err != nil {
			logger.Warn("metadata refresh failed", "sourcePath", update.SourcePath, "error", err)
			http.Error(w, "metadata update failed; verify the photo fingerprint and backend logs", http.StatusConflict)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
}
