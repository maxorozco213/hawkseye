package httpserver

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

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

func TestPortfolioRoutesRenderCatalogData(t *testing.T) {
	catalog := portfolioCatalogFixture{
		photos: []models.CatalogPhoto{{
			Key: "library/forest/photo.jpg", OriginalKey: "library/forest/photo.jpg",
			ThumbnailKey: "thumbnails/generation/forest.webp", Title: "Forest", Alt: "A forest", Width: 800, Height: 600,
			Featured: true, Albums: []string{"forest"},
		}},
		albums: []models.CatalogAlbum{{Path: "forest", Title: "Forest", Date: "2026-08-10", PhotoCount: 1}},
	}
	mux := http.NewServeMux()
	registerPortfolioRoutes(mux, catalog, testLogger{})

	for _, test := range []struct {
		path   string
		needle string
	}{
		{path: "/", needle: "Selected work"},
		{path: "/albums/", needle: "Forest"},
		{path: "/albums/forest/", needle: "A forest"},
		{path: "/search?q=forest", needle: "Forest"},
	} {
		t.Run(test.path, func(t *testing.T) {
			response := httptest.NewRecorder()
			mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, test.path, nil))
			if response.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200", response.Code)
			}
			if contentType := response.Header().Get("Content-Type"); contentType != "text/html; charset=utf-8" {
				t.Fatalf("content type = %q", contentType)
			}
			if !strings.Contains(response.Body.String(), test.needle) {
				t.Fatalf("response does not contain %q", test.needle)
			}
			if !strings.Contains(response.Body.String(), "site-header") {
				t.Fatal("response does not contain the shared layout")
			}
		})
	}
}

func TestPortfolioHeaderKeepsHomeAndAlbumsOnly(t *testing.T) {
	mux := http.NewServeMux()
	registerPortfolioRoutes(mux, newEmptyPortfolioCatalog(), testLogger{})
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	body := response.Body.String()
	if !strings.Contains(body, `href="/"`) || !strings.Contains(body, `href="/albums/"`) {
		t.Fatal("header is missing the original Home or Albums navigation")
	}
	if strings.Contains(body, `class="site-header__link" href="/search"`) || strings.Contains(body, `href="/search" class="site-header__link`) {
		t.Fatal("header unexpectedly contains a Search navigation tab")
	}
	if !strings.Contains(body, "font-family: 'Instrument Sans'") || !strings.Contains(body, "font-family: 'Leckerli One'") {
		t.Fatal("header is missing the original font-face declarations")
	}
}

func TestPortfolioAlbumRendersChildrenBeforePhotoGrid(t *testing.T) {
	catalog := portfolioCatalogFixture{
		photos: []models.CatalogPhoto{{
			Key: "library/parent/photo.jpg", OriginalKey: "library/parent/photo.jpg",
			ThumbnailKey: "thumbnails/photo.webp", Title: "Photo", Alt: "Photo", Width: 800, Height: 600,
			Albums: []string{"parent"},
		}},
		albums: []models.CatalogAlbum{
			{Path: "parent", Title: "Parent", Date: "2026-08-10"},
			{Path: "parent/child", Parent: "parent", Title: "Child", Date: "2026-08-11", CoverKey: "thumbnails/photo.webp"},
		},
	}
	mux := http.NewServeMux()
	registerPortfolioRoutes(mux, catalog, testLogger{})
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/albums/parent/", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	body := response.Body.String()
	if !strings.Contains(body, "album-children") || !strings.Contains(body, "data-gallery-root") {
		t.Fatal("album page is missing child album or gallery structure")
	}
	if strings.Index(body, "album-children") > strings.Index(body, "data-gallery-root") {
		t.Fatal("child albums should render before the photo gallery")
	}
}

func TestPortfolioRoutesRejectUnsafeAlbumPaths(t *testing.T) {
	mux := http.NewServeMux()
	registerPortfolioRoutes(mux, newEmptyPortfolioCatalog(), testLogger{})
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/albums/%2e%2e/private", nil))
	if response.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", response.Code)
	}
}

type testLogger struct{}

func (testLogger) Debug(string, ...any) {}
func (testLogger) Warn(string, ...any)  {}
