package httpserver

import (
	"context"
	"strings"

	"photo-portfolio/auth/internal/core/models"
)

type portfolioCatalogFixture struct {
	photos   []models.CatalogPhoto
	albums   []models.CatalogAlbum
	settings models.SiteSettings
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
		linked := false
		descendant := false
		for _, album := range photo.Albums {
			if album == path {
				linked = true
			}
			if strings.HasPrefix(album, path+"/") {
				descendant = true
			}
		}
		if linked && !descendant {
			photos = append(photos, photo)
		}
	}
	return photos, nil
}
func (f portfolioCatalogFixture) ListFeaturedPhotos(_ context.Context) ([]models.CatalogPhoto, error) {
	bySourcePath := make(map[string]models.CatalogPhoto, len(f.photos))
	for _, photo := range f.photos {
		bySourcePath[photo.SourcePath] = photo
	}
	photos := make([]models.CatalogPhoto, 0, len(f.settings.FeaturedPhotos))
	for _, sourcePath := range f.settings.FeaturedPhotos {
		if photo, ok := bySourcePath[sourcePath]; ok {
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
	if f.settings.FeaturedTitle != "" || f.settings.FeaturedSubtitle != "" || f.settings.FeaturedPhotos != nil {
		return f.settings, nil
	}
	return models.SiteSettings{FeaturedTitle: "Selected work", FeaturedSubtitle: "Recent photographs."}, nil
}
func (f portfolioCatalogFixture) LookupMedia(context.Context, string, string) (models.Media, error) {
	return models.Media{}, models.ErrNotFound
}

type testLogger struct{}

func (testLogger) Debug(string, ...any) {}
func (testLogger) Warn(string, ...any)  {}
