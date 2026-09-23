package httpserver

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"photo-portfolio/auth/internal/core/models"
)

func TestRecentsRespectsPasswordsAndFiltersBeforeLimit(t *testing.T) {
	catalog := portfolioCatalogFixture{}
	// The newest 100 are inaccessible, even though they are featured and
	// have a sidecar album membership pointing at the permitted album.
	for i := 0; i < 100; i++ {
		catalog.photos = append(catalog.photos, models.CatalogPhoto{SourcePath: "Private/photo.jpg", Albums: []string{"clients/smith"}})
	}
	catalog.settings.FeaturedPhotos = []string{"Private/photo.jpg"}
	for i := 0; i < 101; i++ {
		catalog.photos = append(catalog.photos, models.CatalogPhoto{SourcePath: "Clients/Smith/Nested/photo.jpg", Key: "photo.jpg"})
	}
	access, err := newAccessControl("owner-secret", testCookieSecret, AccessConfig{Grants: []AccessGrant{
		{Name: "client", Password: "client-secret", Albums: []string{"clients/smith"}},
		{Name: "home", Password: "home-secret", HomeOnly: true},
		{Name: "empty", Password: "empty-secret", Albums: []string{"other"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	access.register(mux)
	registerPortfolioAPIRoutes(mux, catalog, testLogger{})
	handler := access.protect(mux)
	for _, tc := range []struct {
		password      string
		status, count int
	}{
		{"", http.StatusUnauthorized, 0},
		{"home-secret", http.StatusForbidden, 0},
		{"client-secret", http.StatusOK, 100},
		{"empty-secret", http.StatusOK, 0},
		{"owner-secret", http.StatusOK, 100},
	} {
		t.Run(tc.password, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/recents", nil)
			if tc.password != "" {
				request.AddCookie(loginCookie(t, handler, tc.password))
			}
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != tc.status {
				t.Fatalf("status = %d, want %d", response.Code, tc.status)
			}
			if tc.status != http.StatusOK {
				return
			}
			var page portfolioPageResponse
			decodeResponse(t, response, &page)
			if page.Photos == nil || len(page.Photos) != tc.count || page.HasMore || page.NextPage != "" {
				t.Fatalf("unexpected page: %#v", page)
			}
			if tc.password == "client-secret" {
				for _, photo := range page.Photos {
					if photo.SourcePath != "" || (len(photo.Albums) != 3 || photo.Albums[2] != "clients/smith/nested") || photo.URL == "" {
						t.Fatalf("unexpected scoped photo: %#v", photo)
					}
				}
			}
		})
	}
}
