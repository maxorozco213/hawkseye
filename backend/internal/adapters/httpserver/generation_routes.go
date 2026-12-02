package httpserver

import (
	"net/http"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/services/generations"
)

// generationHandlers serves the private API the local generator uses to
// stage, upload, and publish photo catalog generations.
type generationHandlers struct {
	service      *generations.Service
	photoService interfaces.PhotoService
	logger       Logger
}

func registerGenerationRoutes(
	mux *http.ServeMux,
	service *generations.Service,
	photoService interfaces.PhotoService,
	logger Logger,
) {
	h := generationHandlers{service: service, photoService: photoService, logger: logger}

	// Publication lease.
	mux.HandleFunc("POST /private/v1/publication-lease", h.acquirePublicationLease)
	mux.HandleFunc("PUT /private/v1/publication-lease", h.renewPublicationLease)
	mux.HandleFunc("DELETE /private/v1/publication-lease", h.releasePublicationLease)

	// Catalog and site settings.
	mux.HandleFunc("GET /private/v1/catalog/photos", h.listCatalogPhotos)
	mux.HandleFunc("GET /private/v1/catalog/manifest", h.catalogManifest)
	mux.HandleFunc("PATCH /private/v1/catalog/photo-metadata", h.leased(h.updatePhotoMetadata))
	mux.HandleFunc("PUT /private/v1/site-settings", h.leased(h.updateSiteSettings))

	// Generations.
	mux.HandleFunc("POST /private/v1/generations", h.leased(h.beginGeneration))
	mux.HandleFunc("GET /private/v1/generations/{generationID}", h.getGeneration)
	mux.HandleFunc("PUT /private/v1/generations/{generationID}/photos/{photoID}", h.leased(h.stageGenerationPhoto))
	mux.HandleFunc("POST /private/v1/generations/{generationID}/deletions", h.leased(h.stageGenerationDeletion))
	mux.HandleFunc("PUT /private/v1/generations/{generationID}/albums/{path...}", h.leased(h.stageGenerationAlbum))
	mux.HandleFunc("POST /private/v1/generations/{generationID}/publish", h.leased(h.publishGeneration))
	mux.HandleFunc("POST /private/v1/generations/{generationID}/fail", h.leased(h.failGeneration))

	// Blob objects (originals and thumbnails). HEAD is read-only and unleased.
	for _, kind := range []generatorObjectKind{originalObjects, thumbnailObjects} {
		prefix := "/private/v1/" + kind.name + "s/{key...}"
		mux.HandleFunc("HEAD "+prefix, h.headObject)
		mux.HandleFunc("PUT "+prefix, h.leased(h.putObject(kind)))
		mux.HandleFunc("DELETE "+prefix, h.leased(h.deleteObject(kind)))
	}
}
