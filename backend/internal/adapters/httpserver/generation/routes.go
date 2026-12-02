package generation

import (
	"net/http"

	"photo-portfolio/auth/internal/adapters/httpserver/shared"
	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/services/generations"
)

// handlers serves the private API the local generator uses to
// stage, upload, and publish photo catalog generations.
type handlers struct {
	service      *generations.Service
	photoService interfaces.PhotoService
	logger       shared.Logger
}

func Register(
	mux *http.ServeMux,
	service *generations.Service,
	photoService interfaces.PhotoService,
	logger shared.Logger,
) {
	h := handlers{service: service, photoService: photoService, logger: logger}

	// Publication lease.
	mux.HandleFunc("POST /private/v1/publication-lease", h.acquireLease)
	mux.HandleFunc("PUT /private/v1/publication-lease", h.renewLease)
	mux.HandleFunc("DELETE /private/v1/publication-lease", h.releaseLease)

	// Catalog and site settings.
	mux.HandleFunc("GET /private/v1/catalog/photos", h.listCatalogPhotos)
	mux.HandleFunc("GET /private/v1/catalog/manifest", h.catalogManifest)
	mux.HandleFunc("PATCH /private/v1/catalog/photo-metadata", h.leased(h.updatePhotoMetadata))
	mux.HandleFunc("PUT /private/v1/site-settings", h.leased(h.updateSiteSettings))

	// Generations.
	mux.HandleFunc("POST /private/v1/generations", h.leased(h.begin))
	mux.HandleFunc("GET /private/v1/generations/{generationID}", h.get)
	mux.HandleFunc("PUT /private/v1/generations/{generationID}/photos/{photoID}", h.leased(h.stagePhoto))
	mux.HandleFunc("POST /private/v1/generations/{generationID}/deletions", h.leased(h.stageDeletion))
	mux.HandleFunc("PUT /private/v1/generations/{generationID}/albums/{path...}", h.leased(h.stageAlbum))
	mux.HandleFunc("POST /private/v1/generations/{generationID}/publish", h.leased(h.publish))
	mux.HandleFunc("POST /private/v1/generations/{generationID}/fail", h.leased(h.fail))

	// Blob objects (originals and thumbnails). HEAD is read-only and unleased.
	for _, kind := range []objectKind{originalObjects, thumbnailObjects} {
		prefix := "/private/v1/" + kind.name + "s/{key...}"
		mux.HandleFunc("HEAD "+prefix, h.headObject)
		mux.HandleFunc("PUT "+prefix, h.leased(h.putObject(kind)))
		mux.HandleFunc("DELETE "+prefix, h.leased(h.deleteObject(kind)))
	}
}
