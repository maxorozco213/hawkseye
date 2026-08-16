package httpserver

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"photo-portfolio/auth/internal/core/models"
)

func TestFilesystemAlbumPathMatchesGeneratorSlugs(t *testing.T) {
	tests := map[string]string{
		"Family Photos/Christmas 2026/photo.jpg": "family-photos/christmas-2026",
		"Symbols & Spaces/photo.jpg":             "symbols-spaces",
		"photo.jpg":                              "",
	}
	for sourcePath, want := range tests {
		if got := models.FilesystemAlbumPath(sourcePath); got != want {
			t.Errorf("FilesystemAlbumPath(%q) = %q, want %q", sourcePath, got, want)
		}
	}
}

func TestScopedPortfolioShowsGrantedSubtreesAndNavigationAncestors(t *testing.T) {
	catalog := scopedPortfolioFixture()
	mux := http.NewServeMux()
	registerPortfolioAPIRoutes(mux, catalog, testLogger{})

	indexResponse := httptest.NewRecorder()
	mux.ServeHTTP(indexResponse, scopedRequest(http.MethodGet, "/api/v1/portfolio/albums", "clients/smith"))
	if indexResponse.Code != http.StatusOK {
		t.Fatalf("albums index status = %d, want 200", indexResponse.Code)
	}
	var indexPayload struct {
		Albums []models.CatalogAlbum `json:"albums"`
		Photos []models.CatalogPhoto `json:"photos"`
	}
	decodeResponse(t, indexResponse, &indexPayload)
	if len(indexPayload.Albums) != 1 || indexPayload.Albums[0].Path != "clients" {
		t.Fatalf("root albums = %#v, want clients navigation shell", indexPayload.Albums)
	}
	if indexPayload.Albums[0].CoverKey != "thumbs/client.webp" || indexPayload.Albums[0].PhotoCount != 2 || indexPayload.Albums[0].Description != "" {
		t.Fatalf("ancestor shell = %#v, want permitted aggregate without private metadata", indexPayload.Albums[0])
	}
	if len(indexPayload.Photos) != 2 || indexPayload.Photos[0].Title != "Client portrait" || indexPayload.Photos[1].Title != "Nested" {
		t.Fatalf("index photos = %#v, want granted subtree photos", indexPayload.Photos)
	}

	parentResponse := httptest.NewRecorder()
	mux.ServeHTTP(parentResponse, scopedRequest(http.MethodGet, "/api/v1/portfolio/albums/clients", "clients/smith"))
	if parentResponse.Code != http.StatusOK {
		t.Fatalf("parent status = %d, want 200", parentResponse.Code)
	}
	var parentPayload struct {
		Children []models.CatalogAlbum `json:"children"`
		Photos   []models.CatalogPhoto `json:"photos"`
	}
	decodeResponse(t, parentResponse, &parentPayload)
	if len(parentPayload.Children) != 1 || parentPayload.Children[0].Path != "clients/smith" {
		t.Fatalf("parent children = %#v, want only clients/smith", parentPayload.Children)
	}
	if len(parentPayload.Photos) != 0 {
		t.Fatalf("parent photos = %#v, want navigation-only shell", parentPayload.Photos)
	}

	albumResponse := httptest.NewRecorder()
	mux.ServeHTTP(albumResponse, scopedRequest(http.MethodGet, "/api/v1/portfolio/albums/clients/smith", "clients/smith"))
	if albumResponse.Code != http.StatusOK {
		t.Fatalf("granted album status = %d, want 200", albumResponse.Code)
	}
	var albumPayload struct {
		Album    models.CatalogAlbum   `json:"album"`
		Children []models.CatalogAlbum `json:"children"`
		Photos   []models.CatalogPhoto `json:"photos"`
	}
	decodeResponse(t, albumResponse, &albumPayload)
	if albumPayload.Album.PhotoCount != 2 || albumPayload.Album.CoverKey != "thumbs/client.webp" {
		t.Fatalf("granted album = %#v, want permitted subtree count and cover", albumPayload.Album)
	}
	if albumPayload.Children == nil {
		t.Fatal("children must be an empty array, not null")
	}
	if len(albumPayload.Children) != 1 || albumPayload.Children[0].Path != "clients/smith/nested" {
		t.Fatalf("granted album children = %#v, want nested album", albumPayload.Children)
	}
	if len(albumPayload.Photos) != 1 || albumPayload.Photos[0].Title != "Client portrait" {
		t.Fatalf("granted photos = %#v", albumPayload.Photos)
	}
	if got := albumPayload.Photos[0].Albums; len(got) != 2 || got[0] != "clients" || got[1] != "clients/smith" {
		t.Fatalf("visible album memberships = %#v", got)
	}

	nestedResponse := httptest.NewRecorder()
	mux.ServeHTTP(nestedResponse, scopedRequest(http.MethodGet, "/api/v1/portfolio/albums/clients/smith/nested", "clients/smith"))
	if nestedResponse.Code != http.StatusOK {
		t.Fatalf("nested album status = %d, want 200", nestedResponse.Code)
	}
	var nestedPayload struct {
		Photos []models.CatalogPhoto `json:"photos"`
	}
	decodeResponse(t, nestedResponse, &nestedPayload)
	if len(nestedPayload.Photos) != 1 || nestedPayload.Photos[0].Title != "Nested" {
		t.Fatalf("nested photos = %#v, want granted descendant photo", nestedPayload.Photos)
	}

	unauthorized := httptest.NewRecorder()
	mux.ServeHTTP(unauthorized, scopedRequest(http.MethodGet, "/api/v1/portfolio/albums/private", "clients/smith"))
	if unauthorized.Code != http.StatusNotFound {
		t.Fatalf("unauthorized album status = %d, want 404", unauthorized.Code)
	}
}

func TestAlbumGrantPermitsOnlyItsSubtree(t *testing.T) {
	principal := accessPrincipal{albums: map[string]struct{}{"clients/smith": {}}}
	for path, want := range map[string]bool{
		"clients":              false,
		"clients/smith":        true,
		"clients/smith/nested": true,
		"clients/jones":        false,
	} {
		if got := principal.permitsAlbum(path); got != want {
			t.Errorf("permitsAlbum(%q) = %v, want %v", path, got, want)
		}
	}
	if !principal.canNavigateAlbum("clients") {
		t.Fatal("grant should expose ancestors for navigation")
	}
	if !principal.permitsMedia(models.Media{AlbumPath: "clients/smith/nested"}) {
		t.Fatal("grant should permit descendant media")
	}
	if principal.permitsMedia(models.Media{AlbumPath: "clients/jones"}) {
		t.Fatal("grant must not permit sibling media")
	}
}

func TestScopedPaginationFiltersBeforeSlicing(t *testing.T) {
	catalog := &pagedPortfolioCatalogFixture{portfolioCatalogFixture: portfolioCatalogFixture{
		photos: []models.CatalogPhoto{
			{Title: "Private", SourcePath: "Private/one.jpg"},
			{Title: "First client", SourcePath: "Clients/Smith/one.jpg"},
			{Title: "Second client", SourcePath: "Clients/Smith/two.jpg"},
		},
	}}
	mux := http.NewServeMux()
	registerPortfolioAPIRoutes(mux, catalog, testLogger{})
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, scopedRequest(http.MethodGet, "/api/photos?page=2&pageSize=1", "clients/smith"))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	var page portfolioPageResponse
	decodeResponse(t, response, &page)
	if len(page.Photos) != 1 || page.Photos[0].Title != "Second client" {
		t.Fatalf("photos = %#v, want second permitted photo", page.Photos)
	}
	if catalog.lastLimit != 2 || catalog.lastOffset != 1 {
		t.Fatalf("scoped database page = limit %d offset %d, want limit 2 offset 1", catalog.lastLimit, catalog.lastOffset)
	}
}

func TestScopedHomeIncludesAllFeaturedWithoutAlbumMemberships(t *testing.T) {
	catalog := scopedPortfolioFixture()
	mux := http.NewServeMux()
	registerPortfolioAPIRoutes(mux, catalog, testLogger{})
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, scopedRequest(http.MethodGet, "/api/v1/portfolio/home", "clients/smith"))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	var payload struct {
		Settings       models.SiteSettings   `json:"settings"`
		Photos         []models.CatalogPhoto `json:"photos"`
		ShowNavigation bool                  `json:"showNavigation"`
	}
	decodeResponse(t, response, &payload)
	if len(payload.Photos) != 2 {
		t.Fatalf("featured photos = %#v, want complete selection", payload.Photos)
	}
	if len(payload.Photos[0].Albums) != 0 {
		t.Fatalf("out-of-scope featured albums = %#v, want hidden", payload.Photos[0].Albums)
	}
	if payload.Photos[0].SourcePath != "" {
		t.Fatalf("out-of-scope featured source path = %q, want hidden", payload.Photos[0].SourcePath)
	}
	if payload.Settings.FeaturedPhotos == nil || len(payload.Settings.FeaturedPhotos) != 0 {
		t.Fatalf("featured source paths = %#v, want hidden empty list", payload.Settings.FeaturedPhotos)
	}
	if !payload.ShowNavigation {
		t.Fatal("album-scoped home should show navigation")
	}

	searchResponse := httptest.NewRecorder()
	mux.ServeHTTP(searchResponse, scopedRequest(http.MethodGet, "/api/v1/portfolio/search?q=sidecar", "clients/smith"))
	if searchResponse.Code != http.StatusOK {
		t.Fatalf("search status = %d, want 200", searchResponse.Code)
	}
	var searchPayload struct {
		Photos []models.CatalogPhoto `json:"photos"`
	}
	decodeResponse(t, searchResponse, &searchPayload)
	if len(searchPayload.Photos) != 0 {
		t.Fatalf("out-of-scope featured search results = %#v, want none", searchPayload.Photos)
	}
}

func TestAllAlbumsPrincipalReceivesUnfilteredPortfolioData(t *testing.T) {
	catalog := scopedPortfolioFixture()
	mux := http.NewServeMux()
	registerPortfolioAPIRoutes(mux, catalog, testLogger{})
	principal := accessPrincipal{name: "all-albums", allAlbums: true}
	request := httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/albums", nil)
	request = request.WithContext(context.WithValue(request.Context(), accessPrincipalContextKey{}, principal))
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	var payload struct {
		Albums []models.CatalogAlbum `json:"albums"`
		Photos []models.CatalogPhoto `json:"photos"`
	}
	decodeResponse(t, response, &payload)
	if len(payload.Albums) != 2 || len(payload.Photos) != 5 {
		t.Fatalf("all-albums payload = %#v, want all catalog albums and photos", payload)
	}
	if _, scoped := scopedPrincipal(principal, true); scoped {
		t.Fatal("all-albums principal should not use scoped filtering")
	}
}

func TestHomeOnlyPayloadHidesNavigationAndPermitsOnlyFeaturedMedia(t *testing.T) {
	catalog := scopedPortfolioFixture()
	mux := http.NewServeMux()
	registerPortfolioAPIRoutes(mux, catalog, testLogger{})
	request := httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/home", nil)
	request = request.WithContext(context.WithValue(request.Context(), accessPrincipalContextKey{}, accessPrincipal{
		name: "featured", homeOnly: true, albums: map[string]struct{}{},
	}))
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	var payload struct {
		Photos         []models.CatalogPhoto `json:"photos"`
		ShowNavigation bool                  `json:"showNavigation"`
	}
	decodeResponse(t, response, &payload)
	if payload.ShowNavigation {
		t.Fatal("home-only payload should hide navigation")
	}
	if len(payload.Photos) != 2 {
		t.Fatalf("featured photos = %#v, want complete selection", payload.Photos)
	}
	principal := accessPrincipal{homeOnly: true, albums: map[string]struct{}{}}
	if !principal.permitsMedia(models.Media{Featured: true}) {
		t.Fatal("home-only principal should open featured media")
	}
	if principal.permitsMedia(models.Media{AlbumPath: "private"}) {
		t.Fatal("home-only principal should not open non-featured media")
	}
}

func scopedPortfolioFixture() *portfolioCatalogFixture {
	return &portfolioCatalogFixture{
		photos: []models.CatalogPhoto{
			{Title: "Private parent", SourcePath: "Clients/parent.jpg", ThumbnailKey: "thumbs/parent.webp", Albums: []string{"clients"}},
			{Title: "Client portrait", SourcePath: "Clients/Smith/client.jpg", ThumbnailKey: "thumbs/client.webp", Albums: []string{"clients", "clients/smith"}},
			{Title: "Nested", SourcePath: "Clients/Smith/Nested/photo.jpg", ThumbnailKey: "thumbs/nested.webp", Albums: []string{"clients", "clients/smith", "clients/smith/nested"}},
			{Title: "Sidecar only", SourcePath: "Private/sidecar.jpg", ThumbnailKey: "thumbs/sidecar.webp", Albums: []string{"private", "clients/smith"}},
			{Title: "Other client", SourcePath: "Clients/Jones/photo.jpg", ThumbnailKey: "thumbs/jones.webp", Albums: []string{"clients", "clients/jones"}},
		},
		albums: []models.CatalogAlbum{
			{Path: "clients", Title: "Clients", Description: "All clients", CoverKey: "thumbs/parent.webp", PhotoCount: 5},
			{Path: "clients/smith", Parent: "clients", Title: "Smith", CoverKey: "thumbs/client.webp", PhotoCount: 1},
			{Path: "clients/smith/nested", Parent: "clients/smith", Title: "Nested", CoverKey: "thumbs/nested.webp", PhotoCount: 1},
			{Path: "clients/jones", Parent: "clients", Title: "Jones", CoverKey: "thumbs/jones.webp", PhotoCount: 1},
			{Path: "private", Title: "Private", CoverKey: "thumbs/sidecar.webp", PhotoCount: 1},
		},
		settings: models.SiteSettings{
			FeaturedTitle:  "Featured",
			FeaturedPhotos: []string{"Private/sidecar.jpg", "Clients/Smith/client.jpg"},
		},
	}
}

func scopedRequest(method, target string, albums ...string) *http.Request {
	request := httptest.NewRequest(method, target, nil)
	allowed := make(map[string]struct{}, len(albums))
	for _, album := range albums {
		allowed[album] = struct{}{}
	}
	principal := accessPrincipal{name: "test", albums: allowed}
	return request.WithContext(context.WithValue(request.Context(), accessPrincipalContextKey{}, principal))
}

func decodeResponse(t *testing.T, response *httptest.ResponseRecorder, payload any) {
	t.Helper()
	if err := json.NewDecoder(response.Body).Decode(payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
}
