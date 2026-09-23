package httpserver

import (
	"context"
	"errors"
	"net/url"
	"strings"

	"photo-portfolio/auth/internal/core/models"
)

// emptyPortfolioCatalog keeps the API and media route adapter usable while a
// database-backed catalog is being constructed by the application.
type emptyPortfolioCatalog struct{}

func newEmptyPortfolioCatalog() emptyPortfolioCatalog                              { return emptyPortfolioCatalog{} }
func (emptyPortfolioCatalog) IndexPhotos(context.Context, models.PhotoIndex) error { return nil }
func (emptyPortfolioCatalog) ListPhotos(context.Context) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (emptyPortfolioCatalog) ListAlbums(context.Context) ([]models.CatalogAlbum, error) {
	return []models.CatalogAlbum{}, nil
}
func (emptyPortfolioCatalog) ListScopedAlbums(context.Context, []string) ([]models.CatalogAlbum, error) {
	return []models.CatalogAlbum{}, nil
}
func (emptyPortfolioCatalog) FindAlbum(context.Context, string) (models.CatalogAlbum, error) {
	return models.CatalogAlbum{}, models.ErrNotFound
}
func (emptyPortfolioCatalog) ListAlbumChildren(context.Context, string) ([]models.CatalogAlbum, error) {
	return []models.CatalogAlbum{}, nil
}
func (emptyPortfolioCatalog) ListAlbumPhotos(context.Context, string) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (emptyPortfolioCatalog) ListFeaturedPhotos(context.Context) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (emptyPortfolioCatalog) SearchPhotos(context.Context, string) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (emptyPortfolioCatalog) ListScopedPhotosPage(context.Context, []string, int, int) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (emptyPortfolioCatalog) ListScopedAlbumPhotosPage(context.Context, []string, string, int, int) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (emptyPortfolioCatalog) SearchScopedPhotosPage(context.Context, []string, string, int, int) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (emptyPortfolioCatalog) SiteSettings(context.Context) (models.SiteSettings, error) {
	return models.DefaultSiteSettings(), nil
}
func (emptyPortfolioCatalog) LookupMedia(context.Context, string, string) (models.Media, error) {
	return models.Media{}, models.ErrNotFound
}

func cleanAlbumPath(value string) (string, error) {
	value, err := url.PathUnescape(strings.TrimSpace(value))
	if err != nil {
		return "", err
	}
	value = strings.Trim(value, "/")
	if value == "" || strings.Contains(value, "..") {
		return "", errors.New("invalid album path")
	}
	parts := strings.Split(value, "/")
	for _, part := range parts {
		if part == "" || part == "." {
			return "", errors.New("invalid album path")
		}
	}
	return strings.Join(parts, "/"), nil
}

func albumAncestors(albums []models.CatalogAlbum, albumPath string) ([]models.CatalogAlbum, models.CatalogAlbum) {
	byPath := make(map[string]models.CatalogAlbum, len(albums))
	for _, album := range albums {
		byPath[album.Path] = album
	}
	parts := strings.Split(albumPath, "/")
	ancestors := make([]models.CatalogAlbum, 0, len(parts)-1)
	for index := 1; index < len(parts); index++ {
		if album, ok := byPath[strings.Join(parts[:index], "/")]; ok {
			ancestors = append(ancestors, album)
		}
	}
	parent := models.CatalogAlbum{}
	if len(ancestors) > 0 {
		parent = ancestors[len(ancestors)-1]
	}
	return ancestors, parent
}

func (emptyPortfolioCatalog) ListRecentPhotos(context.Context, []string) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
