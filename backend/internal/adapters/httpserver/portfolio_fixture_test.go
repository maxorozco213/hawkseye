package httpserver

import (
	"context"
	"strings"

	"photo-portfolio/auth/internal/core/models"
)

type portfolioCatalogFixture struct {
	photos []models.CatalogPhoto
	albums []models.CatalogAlbum
}

func (f portfolioCatalogFixture) IndexPhotos(context.Context, models.PhotoIndex) error { return nil }
func (f portfolioCatalogFixture) ListPhotos(context.Context) ([]models.CatalogPhoto, error) {
	return f.photos, nil
}
func (f portfolioCatalogFixture) ListAlbums(context.Context) ([]models.CatalogAlbum, error) {
	return f.albums, nil
}
func (f portfolioCatalogFixture) FindAlbum(_ context.Context, path string) (models.CatalogAlbum, error) {
	for _, album := range f.albums {
		if album.Path == path {
			return album, nil
		}
	}
	return models.CatalogAlbum{}, models.ErrNotFound
}
func (f portfolioCatalogFixture) ListAlbumChildren(_ context.Context, path string) ([]models.CatalogAlbum, error) {
	children := []models.CatalogAlbum{}
	for _, album := range f.albums {
		if album.Parent == path {
			children = append(children, album)
		}
	}
	return children, nil
}
func (f portfolioCatalogFixture) ListAlbumPhotos(_ context.Context, path string) ([]models.CatalogPhoto, error) {
	photos := []models.CatalogPhoto{}
	for _, photo := range f.photos {
		if photo.SourcePath != "" {
			prefix := path + "/"
			relativePath, ok := strings.CutPrefix(photo.SourcePath, prefix)
			if !ok || strings.Contains(relativePath, "/") {
				continue
			}
		}
		for _, album := range photo.Albums {
			if album == path {
				photos = append(photos, photo)
			}
		}
	}
	return photos, nil
}
func (f portfolioCatalogFixture) ListFeaturedPhotos(_ context.Context) ([]models.CatalogPhoto, error) {
	photos := []models.CatalogPhoto{}
	for _, photo := range f.photos {
		if photo.Featured {
			photos = append(photos, photo)
		}
	}
	return photos, nil
}
func (f portfolioCatalogFixture) SearchPhotos(_ context.Context, query string) ([]models.CatalogPhoto, error) {
	query = strings.ToLower(query)
	photos := []models.CatalogPhoto{}
	for _, photo := range f.photos {
		if strings.Contains(strings.ToLower(photo.Title+" "+photo.Alt), query) {
			photos = append(photos, photo)
		}
	}
	return photos, nil
}
func (f portfolioCatalogFixture) SiteSettings(context.Context) (models.SiteSettings, error) {
	return models.SiteSettings{FeaturedTitle: "Selected work", FeaturedSubtitle: "Recent photographs."}, nil
}
func (f portfolioCatalogFixture) LookupMedia(context.Context, string, string) (models.Media, error) {
	return models.Media{}, models.ErrNotFound
}

type testLogger struct{}

func (testLogger) Debug(string, ...any) {}
func (testLogger) Warn(string, ...any)  {}
