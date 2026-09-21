package httpserver

import (
	"context"
	"sort"
	"strings"
	"time"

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
func (f portfolioCatalogFixture) ListScopedAlbums(_ context.Context, albums []string) ([]models.CatalogAlbum, error) {
	principal := fixturePrincipal(albums)
	visible := make([]models.CatalogAlbum, 0, len(f.albums))
	for _, album := range f.albums {
		if !principal.canNavigateAlbum(album.Path) {
			continue
		}
		configuredCover := album.CoverKey
		if !principal.permitsAlbum(album.Path) {
			album.Description, album.Date, album.EndDate, album.Location = "", "", "", ""
			album.Featured, album.Tags = false, nil
		}
		fallbackCover := ""
		album.CoverKey = ""
		album.PhotoCount = 0
		for _, photo := range f.photos {
			photo.FilesystemAlbumPath = models.FilesystemAlbumPath(photo.SourcePath)
			if !principal.permitsPhoto(photo) || !containsAlbum(photo.Albums, album.Path) {
				continue
			}
			album.PhotoCount++
			if fallbackCover == "" {
				fallbackCover = photo.ThumbnailKey
			}
			if photo.ThumbnailKey == configuredCover || photo.OriginalKey == configuredCover || photo.Key == configuredCover {
				album.CoverKey = configuredCover
			}
		}
		if album.CoverKey == "" {
			album.CoverKey = fallbackCover
		}
		visible = append(visible, album)
	}
	return visible, nil
}

func containsAlbum(albums []string, path string) bool {
	for _, album := range albums {
		if album == path {
			return true
		}
	}
	return false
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
			photo.FilesystemAlbumPath = models.FilesystemAlbumPath(photo.SourcePath)
			photos = append(photos, photo)
		}
	}
	sort.SliceStable(photos, func(i, j int) bool {
		a, _ := time.Parse(time.RFC3339, photos[i].CapturedAt)
		b, _ := time.Parse(time.RFC3339, photos[j].CapturedAt)
		if a.Equal(b) {
			return photos[i].ID > photos[j].ID
		}
		return a.After(b)
	})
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

func (f portfolioCatalogFixture) ListScopedPhotosPage(_ context.Context, albums []string, limit, offset int) ([]models.CatalogPhoto, error) {
	return photoPage(filterFixturePhotos(f.photos, fixturePrincipal(albums)), limit, offset), nil
}

func (f portfolioCatalogFixture) ListScopedAlbumPhotosPage(ctx context.Context, albums []string, albumPath string, limit, offset int) ([]models.CatalogPhoto, error) {
	photos, err := f.ListAlbumPhotos(ctx, albumPath)
	if err != nil {
		return nil, err
	}
	return photoPage(filterFixturePhotos(photos, fixturePrincipal(albums)), limit, offset), nil
}

func (f portfolioCatalogFixture) SearchScopedPhotosPage(ctx context.Context, albums []string, query string, limit, offset int) ([]models.CatalogPhoto, error) {
	photos, err := f.SearchPhotos(ctx, query)
	if err != nil {
		return nil, err
	}
	return photoPage(filterFixturePhotos(photos, fixturePrincipal(albums)), limit, offset), nil
}

func fixturePrincipal(albums []string) accessPrincipal {
	allowed := make(map[string]struct{}, len(albums))
	for _, album := range albums {
		allowed[album] = struct{}{}
	}
	return accessPrincipal{name: "fixture", albums: allowed}
}

func filterFixturePhotos(photos []models.CatalogPhoto, principal accessPrincipal) []models.CatalogPhoto {
	filtered := make([]models.CatalogPhoto, 0, len(photos))
	for _, photo := range photos {
		photo.FilesystemAlbumPath = models.FilesystemAlbumPath(photo.SourcePath)
		if principal.permitsPhoto(photo) {
			filtered = append(filtered, photo)
		}
	}
	return filtered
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

func (f portfolioCatalogFixture) ListRecentPhotos(_ context.Context, albums []string) ([]models.CatalogPhoto, error) {
	photos := f.photos
	if albums != nil {
		photos = filterFixturePhotos(photos, fixturePrincipal(albums))
	}
	return photoPage(photos, 100, 0), nil
}
