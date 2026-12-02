package portfolio

import (
	"context"

	"photo-portfolio/auth/internal/core/models"
)

// EmptyCatalog keeps the API and media route adapter usable while a
// database-backed catalog is being constructed by the application.
type EmptyCatalog struct{}

func NewEmptyCatalog() EmptyCatalog                                       { return EmptyCatalog{} }
func (EmptyCatalog) IndexPhotos(context.Context, models.PhotoIndex) error { return nil }
func (EmptyCatalog) ListPhotos(context.Context) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (EmptyCatalog) ListAlbums(context.Context) ([]models.CatalogAlbum, error) {
	return []models.CatalogAlbum{}, nil
}
func (EmptyCatalog) ListScopedAlbums(context.Context, []string) ([]models.CatalogAlbum, error) {
	return []models.CatalogAlbum{}, nil
}
func (EmptyCatalog) FindAlbum(context.Context, string) (models.CatalogAlbum, error) {
	return models.CatalogAlbum{}, models.ErrNotFound
}
func (EmptyCatalog) ListAlbumChildren(context.Context, string) ([]models.CatalogAlbum, error) {
	return []models.CatalogAlbum{}, nil
}
func (EmptyCatalog) ListAlbumPhotos(context.Context, string) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (EmptyCatalog) ListFeaturedPhotos(context.Context) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (EmptyCatalog) SearchPhotos(context.Context, string) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (EmptyCatalog) ListScopedPhotosPage(context.Context, []string, int, int) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (EmptyCatalog) ListScopedAlbumPhotosPage(context.Context, []string, string, int, int) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (EmptyCatalog) SearchScopedPhotosPage(context.Context, []string, string, int, int) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (EmptyCatalog) SiteSettings(context.Context) (models.SiteSettings, error) {
	return models.DefaultSiteSettings(), nil
}
func (EmptyCatalog) LookupMedia(context.Context, string, string) (models.Media, error) {
	return models.Media{}, models.ErrNotFound
}

func (EmptyCatalog) ListRecentPhotos(context.Context, []string) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
