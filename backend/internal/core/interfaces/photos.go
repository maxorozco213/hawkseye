package interfaces

import (
	"context"
	"io"
	"time"

	"photo-portfolio/auth/internal/core/models"
)

type PhotoService interface {
	Upload(ctx context.Context, album, filename string, body io.Reader, size int64, contentType string) (models.Photo, error)
	Store(ctx context.Context, key string, body io.Reader, size int64, contentType string) (models.Photo, error)
	Stat(ctx context.Context, key string) (BlobInfo, error)
	Open(ctx context.Context, key string) (Blob, error)
	Delete(ctx context.Context, key string) error
	Index(ctx context.Context, index models.PhotoIndex) ([]string, error)
	List(ctx context.Context) ([]models.CatalogPhoto, error)
}

type PhotoCatalog interface {
	IndexPhotos(ctx context.Context, index models.PhotoIndex) error
	ListPhotos(ctx context.Context) ([]models.CatalogPhoto, error)
}

// PortfolioCatalog is the read model used by the Astro SSR page renderer and
// the browser-facing portfolio API.
// Keeping these queries behind an interface lets the HTTP layer remain
// testable without a live Postgres instance.
type PortfolioCatalog interface {
	PhotoCatalog
	ListAlbums(ctx context.Context) ([]models.CatalogAlbum, error)
	FindAlbum(ctx context.Context, path string) (models.CatalogAlbum, error)
	ListAlbumChildren(ctx context.Context, path string) ([]models.CatalogAlbum, error)
	ListAlbumPhotos(ctx context.Context, path string) ([]models.CatalogPhoto, error)
	// ListRecentPhotos returns at most 100 photos by capture date, newest first, with undated photos last.
	// A nil albums slice allows all photos; an empty slice allows none.
	ListRecentPhotos(ctx context.Context, albums []string) ([]models.CatalogPhoto, error)
	ListFeaturedPhotos(ctx context.Context) ([]models.CatalogPhoto, error)
	SearchPhotos(ctx context.Context, query string) ([]models.CatalogPhoto, error)
	SiteSettings(ctx context.Context) (models.SiteSettings, error)
	LookupMedia(ctx context.Context, kind, key string) (models.Media, error)
	ListScopedAlbums(ctx context.Context, albums []string) ([]models.CatalogAlbum, error)
	ListScopedPhotosPage(ctx context.Context, albums []string, limit, offset int) ([]models.CatalogPhoto, error)
	ListScopedAlbumPhotosPage(ctx context.Context, albums []string, path string, limit, offset int) ([]models.CatalogPhoto, error)
	SearchScopedPhotosPage(ctx context.Context, albums []string, query string, limit, offset int) ([]models.CatalogPhoto, error)
}

// DirectoryPhotoCatalog lets the generator inspect only the active rows in a
// directory scope while reconciling a targeted source change.
type DirectoryPhotoCatalog interface {
	ListPhotosInDirectory(ctx context.Context, path string) ([]models.CatalogPhoto, error)
}

// SiteSettingsWriter updates homepage presentation settings without changing
// the photo catalog. It is separate from GenerationRepository so existing
// catalog readers do not need to implement a mutation they cannot perform.
type SiteSettingsWriter interface {
	UpdateSiteSettings(ctx context.Context, settings models.SiteSettings) error
}

// PagedPortfolioCatalog is the query surface used by the Astro SSR frontend
// and its client-side gallery. Implementations should apply LIMIT/OFFSET in
// the database rather than loading the entire photo library into the page
// request.
type PagedPortfolioCatalog interface {
	ListPhotosPage(ctx context.Context, limit, offset int) ([]models.CatalogPhoto, error)
	ListAlbumPhotosPage(ctx context.Context, path string, limit, offset int) ([]models.CatalogPhoto, error)
	SearchPhotosPage(ctx context.Context, query string, limit, offset int) ([]models.CatalogPhoto, error)
}

type PublicationMutationGuard interface {
	Release() error
}

type GenerationRepository interface {
	PortfolioCatalog
	CatalogManifest(ctx context.Context) (models.CatalogManifest, error)
	AcquirePublicationLease(ctx context.Context, token string, ttl time.Duration) (models.PublicationLease, error)
	RenewPublicationLease(ctx context.Context, token string, ttl time.Duration) (models.PublicationLease, error)
	ValidatePublicationLease(ctx context.Context, token string) error
	ReleasePublicationLease(ctx context.Context, token string) error
	LockPublicationMutation(ctx context.Context, token string) (PublicationMutationGuard, error)
	BeginGeneration(ctx context.Context, generation models.Generation) error
	GetGeneration(ctx context.Context, id string) (models.Generation, error)
	ListGenerationPhotos(ctx context.Context, id string) ([]models.GenerationPhoto, error)
	UpsertGenerationPhoto(ctx context.Context, generationID string, photo models.GenerationPhoto) error
	UpsertGenerationAlbum(ctx context.Context, generationID string, album models.GenerationAlbum) error
	StageGenerationDeletion(ctx context.Context, generationID string, deletion models.GenerationDeletion) error
	PublishGeneration(ctx context.Context, id string, settings models.SiteSettings) (int64, error)
	FailGeneration(ctx context.Context, id, message string) error
}

// PhotoMetadataWriter supports a metadata-only backfill without publishing media.
type PhotoMetadataWriter interface {
	UpdatePhotoMetadata(context.Context, models.PhotoMetadataUpdate) error
}
