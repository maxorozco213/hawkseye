package interfaces

import (
	"context"
	"io"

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

// PortfolioCatalog is the read model used by the server-rendered portfolio.
// Keeping these queries behind an interface lets the HTTP layer remain
// testable without a live Postgres instance.
type PortfolioCatalog interface {
	PhotoCatalog
	ListAlbums(ctx context.Context) ([]models.CatalogAlbum, error)
	FindAlbum(ctx context.Context, path string) (models.CatalogAlbum, error)
	ListAlbumChildren(ctx context.Context, path string) ([]models.CatalogAlbum, error)
	ListAlbumPhotos(ctx context.Context, path string) ([]models.CatalogPhoto, error)
	ListFeaturedPhotos(ctx context.Context) ([]models.CatalogPhoto, error)
	SearchPhotos(ctx context.Context, query string) ([]models.CatalogPhoto, error)
	SiteSettings(ctx context.Context) (models.SiteSettings, error)
	LookupMedia(ctx context.Context, kind, key string) (models.Media, error)
}

type GenerationRepository interface {
	PortfolioCatalog
	BeginGeneration(ctx context.Context, generation models.Generation) error
	GetGeneration(ctx context.Context, id string) (models.Generation, error)
	ListGenerationPhotos(ctx context.Context, id string) ([]models.GenerationPhoto, error)
	UpsertGenerationPhoto(ctx context.Context, generationID string, photo models.GenerationPhoto) error
	UpsertGenerationAlbum(ctx context.Context, generationID string, album models.GenerationAlbum) error
	PublishGeneration(ctx context.Context, id string, settings models.SiteSettings) error
	FailGeneration(ctx context.Context, id, message string) error
}
