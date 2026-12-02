// Package testutil provides fakes shared by the HTTP adapter tests.
package testutil

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sort"
	"strings"
	"testing"
	"time"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
	"photo-portfolio/auth/internal/core/services/access"
)

type PortfolioCatalog struct {
	Photos   []models.CatalogPhoto
	Albums   []models.CatalogAlbum
	Settings models.SiteSettings
}

func (f PortfolioCatalog) IndexPhotos(context.Context, models.PhotoIndex) error { return nil }
func (f PortfolioCatalog) ListPhotos(context.Context) ([]models.CatalogPhoto, error) {
	return f.Photos, nil
}
func (f PortfolioCatalog) ListAlbums(context.Context) ([]models.CatalogAlbum, error) {
	return f.Albums, nil
}
func (f PortfolioCatalog) ListScopedAlbums(_ context.Context, albums []string) ([]models.CatalogAlbum, error) {
	principal := fixturePrincipal(albums)
	visible := make([]models.CatalogAlbum, 0, len(f.Albums))
	for _, album := range f.Albums {
		if !principal.CanNavigateAlbum(album.Path) {
			continue
		}
		configuredCover := album.CoverKey
		if !principal.PermitsAlbum(album.Path) {
			album.Description, album.Date, album.EndDate, album.Location = "", "", "", ""
			album.Featured, album.Tags = false, nil
		}
		fallbackCover := ""
		album.CoverKey = ""
		album.PhotoCount = 0
		for _, photo := range f.Photos {
			photo.FilesystemAlbumPath = models.FilesystemAlbumPath(photo.SourcePath)
			if !principal.PermitsPhoto(photo) || !containsAlbum(photo.Albums, album.Path) {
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
func (f PortfolioCatalog) FindAlbum(_ context.Context, path string) (models.CatalogAlbum, error) {
	for _, album := range f.Albums {
		if album.Path == path {
			return album, nil
		}
	}
	return models.CatalogAlbum{}, models.ErrNotFound
}
func (f PortfolioCatalog) ListAlbumChildren(_ context.Context, path string) ([]models.CatalogAlbum, error) {
	children := []models.CatalogAlbum{}
	for _, album := range f.Albums {
		if album.Parent == path {
			children = append(children, album)
		}
	}
	return children, nil
}
func (f PortfolioCatalog) ListAlbumPhotos(_ context.Context, path string) ([]models.CatalogPhoto, error) {
	photos := []models.CatalogPhoto{}
	for _, photo := range f.Photos {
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
func (f PortfolioCatalog) ListFeaturedPhotos(_ context.Context) ([]models.CatalogPhoto, error) {
	bySourcePath := make(map[string]models.CatalogPhoto, len(f.Photos))
	for _, photo := range f.Photos {
		bySourcePath[photo.SourcePath] = photo
	}
	photos := make([]models.CatalogPhoto, 0, len(f.Settings.FeaturedPhotos))
	for _, sourcePath := range f.Settings.FeaturedPhotos {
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
func (f PortfolioCatalog) SearchPhotos(_ context.Context, query string) ([]models.CatalogPhoto, error) {
	query = strings.ToLower(query)
	photos := []models.CatalogPhoto{}
	for _, photo := range f.Photos {
		if strings.Contains(strings.ToLower(photo.Title+" "+photo.Alt), query) {
			photos = append(photos, photo)
		}
	}
	return photos, nil
}

func (f PortfolioCatalog) ListScopedPhotosPage(_ context.Context, albums []string, limit, offset int) ([]models.CatalogPhoto, error) {
	return PhotoPage(filterFixturePhotos(f.Photos, fixturePrincipal(albums)), limit, offset), nil
}

func (f PortfolioCatalog) ListScopedAlbumPhotosPage(ctx context.Context, albums []string, albumPath string, limit, offset int) ([]models.CatalogPhoto, error) {
	photos, err := f.ListAlbumPhotos(ctx, albumPath)
	if err != nil {
		return nil, err
	}
	return PhotoPage(filterFixturePhotos(photos, fixturePrincipal(albums)), limit, offset), nil
}

func (f PortfolioCatalog) SearchScopedPhotosPage(ctx context.Context, albums []string, query string, limit, offset int) ([]models.CatalogPhoto, error) {
	photos, err := f.SearchPhotos(ctx, query)
	if err != nil {
		return nil, err
	}
	return PhotoPage(filterFixturePhotos(photos, fixturePrincipal(albums)), limit, offset), nil
}

func fixturePrincipal(albums []string) access.Principal {
	return access.AlbumViewer("fixture", albums...)
}

func filterFixturePhotos(photos []models.CatalogPhoto, principal access.Principal) []models.CatalogPhoto {
	filtered := make([]models.CatalogPhoto, 0, len(photos))
	for _, photo := range photos {
		photo.FilesystemAlbumPath = models.FilesystemAlbumPath(photo.SourcePath)
		if principal.PermitsPhoto(photo) {
			filtered = append(filtered, photo)
		}
	}
	return filtered
}

func (f PortfolioCatalog) SiteSettings(context.Context) (models.SiteSettings, error) {
	if f.Settings.FeaturedTitle != "" || f.Settings.FeaturedSubtitle != "" || f.Settings.FeaturedPhotos != nil {
		return f.Settings, nil
	}
	return models.SiteSettings{FeaturedTitle: "Selected work", FeaturedSubtitle: "Recent photographs."}, nil
}
func (f PortfolioCatalog) LookupMedia(context.Context, string, string) (models.Media, error) {
	return models.Media{}, models.ErrNotFound
}

type Logger struct{}

func (Logger) Debug(string, ...any) {}
func (Logger) Warn(string, ...any)  {}

func (f PortfolioCatalog) ListRecentPhotos(_ context.Context, albums []string) ([]models.CatalogPhoto, error) {
	photos := f.Photos
	if albums != nil {
		photos = filterFixturePhotos(photos, fixturePrincipal(albums))
	}
	return PhotoPage(photos, 100, 0), nil
}

type PagedPortfolioCatalog struct {
	PortfolioCatalog
	LastLimit  int
	LastOffset int
}

func (f *PagedPortfolioCatalog) ListPhotosPage(_ context.Context, limit, offset int) ([]models.CatalogPhoto, error) {
	f.LastLimit = limit
	f.LastOffset = offset
	return PhotoPage(f.Photos, limit, offset), nil
}

func (f *PagedPortfolioCatalog) ListAlbumPhotosPage(_ context.Context, path string, limit, offset int) ([]models.CatalogPhoto, error) {
	f.LastLimit = limit
	f.LastOffset = offset
	photos, err := f.ListAlbumPhotos(context.Background(), path)
	return PhotoPage(photos, limit, offset), err
}

func (f *PagedPortfolioCatalog) SearchPhotosPage(_ context.Context, query string, limit, offset int) ([]models.CatalogPhoto, error) {
	f.LastLimit = limit
	f.LastOffset = offset
	photos, err := f.SearchPhotos(context.Background(), query)
	return PhotoPage(photos, limit, offset), err
}

func (f *PagedPortfolioCatalog) ListScopedPhotosPage(ctx context.Context, albums []string, limit, offset int) ([]models.CatalogPhoto, error) {
	f.LastLimit = limit
	f.LastOffset = offset
	return f.PortfolioCatalog.ListScopedPhotosPage(ctx, albums, limit, offset)
}

func (f *PagedPortfolioCatalog) ListScopedAlbumPhotosPage(ctx context.Context, albums []string, path string, limit, offset int) ([]models.CatalogPhoto, error) {
	f.LastLimit = limit
	f.LastOffset = offset
	return f.PortfolioCatalog.ListScopedAlbumPhotosPage(ctx, albums, path, limit, offset)
}

func (f *PagedPortfolioCatalog) SearchScopedPhotosPage(ctx context.Context, albums []string, query string, limit, offset int) ([]models.CatalogPhoto, error) {
	f.LastLimit = limit
	f.LastOffset = offset
	return f.PortfolioCatalog.SearchScopedPhotosPage(ctx, albums, query, limit, offset)
}

func PhotoPage(photos []models.CatalogPhoto, limit, offset int) []models.CatalogPhoto {
	if offset >= len(photos) {
		return []models.CatalogPhoto{}
	}
	end := offset + limit
	if end > len(photos) {
		end = len(photos)
	}
	return photos[offset:end]
}

type BlobService struct {
	Body []byte
}

func (f BlobService) Upload(context.Context, string, string, io.Reader, int64, string) (models.Photo, error) {
	return models.Photo{}, nil
}
func (f BlobService) Store(context.Context, string, io.Reader, int64, string) (models.Photo, error) {
	return models.Photo{}, nil
}
func (f BlobService) Stat(context.Context, string) (interfaces.BlobInfo, error) {
	return interfaces.BlobInfo{ContentType: "image/webp", ContentLength: int64(len(f.Body))}, nil
}
func (f BlobService) Open(context.Context, string) (interfaces.Blob, error) {
	return interfaces.Blob{Body: io.NopCloser(bytes.NewReader(f.Body)), ContentType: "image/webp", ContentLength: int64(len(f.Body))}, nil
}
func (f BlobService) Delete(context.Context, string) error { return nil }
func (f BlobService) Index(context.Context, models.PhotoIndex) ([]string, error) {
	return nil, nil
}
func (f BlobService) List(context.Context) ([]models.CatalogPhoto, error) { return nil, nil }

// ScopedRequest builds a request from a viewer limited to albums.
func ScopedRequest(method, target string, albums ...string) *http.Request {
	request := httptest.NewRequest(method, target, nil)
	return request.WithContext(access.WithPrincipal(request.Context(), access.AlbumViewer("test", albums...)))
}

// DecodeResponse decodes a JSON response body into payload.
func DecodeResponse(t *testing.T, response *httptest.ResponseRecorder, payload any) {
	t.Helper()
	if err := json.NewDecoder(response.Body).Decode(payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
}

// LoginCookie signs in through /access/login and returns the access cookie.
func LoginCookie(t *testing.T, handler http.Handler, password string) *http.Cookie {
	t.Helper()
	form := url.Values{"password": {password}}
	request := httptest.NewRequest(http.MethodPost, "/access/login", strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusSeeOther {
		t.Fatalf("login status = %d, want 303", response.Code)
	}
	cookies := response.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("login cookies = %#v, want one", cookies)
	}
	return cookies[0]
}
