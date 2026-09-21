package httpserver

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"photo-portfolio/auth/internal/core/models"
)

type pagedPortfolioCatalogFixture struct {
	portfolioCatalogFixture
	lastLimit  int
	lastOffset int
}

func (f *pagedPortfolioCatalogFixture) ListPhotosPage(_ context.Context, limit, offset int) ([]models.CatalogPhoto, error) {
	f.lastLimit = limit
	f.lastOffset = offset
	return photoPage(f.photos, limit, offset), nil
}

func (f *pagedPortfolioCatalogFixture) ListAlbumPhotosPage(_ context.Context, path string, limit, offset int) ([]models.CatalogPhoto, error) {
	f.lastLimit = limit
	f.lastOffset = offset
	photos, err := f.ListAlbumPhotos(context.Background(), path)
	return photoPage(photos, limit, offset), err
}

func (f *pagedPortfolioCatalogFixture) SearchPhotosPage(_ context.Context, query string, limit, offset int) ([]models.CatalogPhoto, error) {
	f.lastLimit = limit
	f.lastOffset = offset
	photos, err := f.SearchPhotos(context.Background(), query)
	return photoPage(photos, limit, offset), err
}

func (f *pagedPortfolioCatalogFixture) ListScopedPhotosPage(ctx context.Context, albums []string, limit, offset int) ([]models.CatalogPhoto, error) {
	f.lastLimit = limit
	f.lastOffset = offset
	return f.portfolioCatalogFixture.ListScopedPhotosPage(ctx, albums, limit, offset)
}

func (f *pagedPortfolioCatalogFixture) ListScopedAlbumPhotosPage(ctx context.Context, albums []string, path string, limit, offset int) ([]models.CatalogPhoto, error) {
	f.lastLimit = limit
	f.lastOffset = offset
	return f.portfolioCatalogFixture.ListScopedAlbumPhotosPage(ctx, albums, path, limit, offset)
}

func (f *pagedPortfolioCatalogFixture) SearchScopedPhotosPage(ctx context.Context, albums []string, query string, limit, offset int) ([]models.CatalogPhoto, error) {
	f.lastLimit = limit
	f.lastOffset = offset
	return f.portfolioCatalogFixture.SearchScopedPhotosPage(ctx, albums, query, limit, offset)
}

func photoPage(photos []models.CatalogPhoto, limit, offset int) []models.CatalogPhoto {
	if offset >= len(photos) {
		return []models.CatalogPhoto{}
	}
	end := offset + limit
	if end > len(photos) {
		end = len(photos)
	}
	return photos[offset:end]
}

func TestPortfolioAPIUsesDatabasePaginationAndMediaURLs(t *testing.T) {
	catalog := &pagedPortfolioCatalogFixture{portfolioCatalogFixture: portfolioCatalogFixture{
		photos: []models.CatalogPhoto{
			{Key: "library/forest/one.jpg", OriginalKey: "originals/one.jpg", ThumbnailKey: "thumbnails/one.webp", Alt: "One", Albums: []string{"forest"}},
			{Key: "library/forest/two.jpg", OriginalKey: "originals/two.jpg", ThumbnailKey: "thumbnails/two.webp", Alt: "Two", Albums: []string{"forest"}},
			{Key: "library/forest/three.jpg", OriginalKey: "originals/three.jpg", ThumbnailKey: "thumbnails/three.webp", Alt: "Three", Albums: []string{"forest"}},
		},
	}}
	mux := http.NewServeMux()
	registerPortfolioAPIRoutes(mux, catalog, testLogger{})

	response := httptest.NewRecorder()
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/photos?album=forest&page=2&pageSize=1", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	if catalog.lastLimit != 2 || catalog.lastOffset != 1 {
		t.Fatalf("database page = limit %d offset %d, want limit 2 offset 1", catalog.lastLimit, catalog.lastOffset)
	}

	var page portfolioPageResponse
	if err := json.NewDecoder(response.Body).Decode(&page); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(page.Photos) != 1 || page.Photos[0].Alt != "Two" {
		t.Fatalf("photos = %#v, want the second photo", page.Photos)
	}
	if page.Photos[0].URL != "/media/original/originals/two.jpg" {
		t.Fatalf("original URL = %q", page.Photos[0].URL)
	}
	if page.Photos[0].ThumbnailURL != "/media/thumbnail/thumbnails/two.webp" {
		t.Fatalf("thumbnail URL = %q", page.Photos[0].ThumbnailURL)
	}
	if !page.HasMore || page.NextPage == "" {
		t.Fatal("second page should advertise a following page")
	}
	next, err := url.Parse(page.NextPage)
	if err != nil {
		t.Fatalf("parse next page URL: %v", err)
	}
	if next.Path != "/api/photos" || next.Query().Get("album") != "forest" || next.Query().Get("page") != "3" {
		t.Fatalf("next page URL = %q", page.NextPage)
	}
}

func TestPortfolioAPIHomeReturnsAnArrayWhenThereAreNoFeaturedPhotos(t *testing.T) {
	mux := http.NewServeMux()
	registerPortfolioAPIRoutes(mux, newEmptyPortfolioCatalog(), testLogger{})

	response := httptest.NewRecorder()
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/home", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	var payload struct {
		Photos []models.CatalogPhoto `json:"photos"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if payload.Photos == nil {
		t.Fatal("photos must be an empty array, not null")
	}
}

func TestPortfolioAPIHomeUsesCaptureDateOrder(t *testing.T) {
	catalog := &portfolioCatalogFixture{
		photos: []models.CatalogPhoto{
			{SourcePath: "Walla Walla, WA/20250510-DSC09872.jpg", Alt: "Walla Walla", CapturedAt: "2026-06-01T00:00:00Z"},
			{SourcePath: "portraits/person.jpg", Alt: "Portrait", CapturedAt: "2025-01-01T00:00:00Z"},
		},
		settings: models.SiteSettings{
			FeaturedTitle:    "Featured",
			FeaturedSubtitle: "Selected work",
			FeaturedPhotos:   []string{"portraits/person.jpg", "Walla Walla, WA/20250510-DSC09872.jpg"},
		},
	}
	mux := http.NewServeMux()
	registerPortfolioAPIRoutes(mux, catalog, testLogger{})

	response := httptest.NewRecorder()
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/home", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	var payload struct {
		Photos []models.CatalogPhoto `json:"photos"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(payload.Photos) != 2 || payload.Photos[1].SourcePath != "portraits/person.jpg" || payload.Photos[0].SourcePath != "Walla Walla, WA/20250510-DSC09872.jpg" {
		t.Fatalf("photos = %#v, want newest capture date first", payload.Photos)
	}
}

func TestPortfolioAPIHomeDoesNotInferPhotosFromAnEmptyConfiguration(t *testing.T) {
	catalog := &portfolioCatalogFixture{
		photos: []models.CatalogPhoto{{SourcePath: "legacy/photo.jpg", Alt: "Legacy"}},
		settings: models.SiteSettings{
			FeaturedTitle:    "Featured",
			FeaturedSubtitle: "Selected work",
			FeaturedPhotos:   []string{},
		},
	}
	photos, err := catalog.ListFeaturedPhotos(context.Background())
	if err != nil {
		t.Fatalf("list featured photos: %v", err)
	}
	if len(photos) != 0 {
		t.Fatalf("photos = %#v, want an empty configured selection", photos)
	}
}

func TestPortfolioAPIAlbumPageLinksBrowserPaginationToShortEndpoint(t *testing.T) {
	catalog := &pagedPortfolioCatalogFixture{portfolioCatalogFixture: portfolioCatalogFixture{
		photos: []models.CatalogPhoto{
			{Key: "one.jpg", Alt: "One", Albums: []string{"forest"}},
			{Key: "two.jpg", Alt: "Two", Albums: []string{"forest"}},
		},
		albums: []models.CatalogAlbum{{Path: "forest", Title: "Forest"}},
	}}
	mux := http.NewServeMux()
	registerPortfolioAPIRoutes(mux, catalog, testLogger{})

	response := httptest.NewRecorder()
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/albums/forest?pageSize=1", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	var payload struct {
		NextPage string `json:"nextPage"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if payload.NextPage != "/api/photos?album=forest&page=2&pageSize=1" {
		t.Fatalf("next page = %q", payload.NextPage)
	}
}

func TestPortfolioAPIAlbumPageUsesAlbumLinksForDirectPhotos(t *testing.T) {
	catalog := &pagedPortfolioCatalogFixture{portfolioCatalogFixture: portfolioCatalogFixture{
		photos: []models.CatalogPhoto{
			{Key: "direct.jpg", SourcePath: "Family/direct.jpg", Alt: "Direct", Albums: []string{"family"}},
			{Key: "nested.jpg", SourcePath: "Family/Christmas 2021/nested.jpg", Alt: "Nested", Albums: []string{"family", "family/christmas-2021"}},
		},
		albums: []models.CatalogAlbum{
			{Path: "family", Title: "Family"},
			{Path: "family/christmas-2021", Title: "Christmas 2021", Parent: "family"},
		},
	}}
	mux := http.NewServeMux()
	registerPortfolioAPIRoutes(mux, catalog, testLogger{})

	response := httptest.NewRecorder()
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/albums/family", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	var payload struct {
		Photos []models.CatalogPhoto `json:"photos"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(payload.Photos) != 1 || payload.Photos[0].Alt != "Direct" {
		t.Fatalf("photos = %#v, want only the direct photo", payload.Photos)
	}
}

func TestPortfolioAPIAlbumsIndexIncludesOnlyRootAlbums(t *testing.T) {
	catalog := &pagedPortfolioCatalogFixture{portfolioCatalogFixture: portfolioCatalogFixture{
		albums: []models.CatalogAlbum{
			{Path: "forest", Title: "Forest"},
			{Path: "forest/rain", Title: "Rain", Parent: "forest"},
		},
	}}
	mux := http.NewServeMux()
	registerPortfolioAPIRoutes(mux, catalog, testLogger{})

	response := httptest.NewRecorder()
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/albums", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	var payload struct {
		Albums []models.CatalogAlbum `json:"albums"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(payload.Albums) != 1 || payload.Albums[0].Path != "forest" {
		t.Fatalf("albums = %#v, want only the root album", payload.Albums)
	}
}

func TestPortfolioAPIRejectsInvalidPageParameters(t *testing.T) {
	mux := http.NewServeMux()
	registerPortfolioAPIRoutes(mux, newEmptyPortfolioCatalog(), testLogger{})
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/photos?page=0", nil))
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", response.Code)
	}
}
