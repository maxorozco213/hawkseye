package httpserver

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"photo-portfolio/auth/internal/adapters/httpserver/access"
	"photo-portfolio/auth/internal/adapters/httpserver/internal/testutil"
	"photo-portfolio/auth/internal/adapters/httpserver/portfolio"
	"photo-portfolio/auth/internal/core/models"
	accesssvc "photo-portfolio/auth/internal/core/services/access"
	portfoliosvc "photo-portfolio/auth/internal/core/services/portfolio"
)

func TestRecentsRespectsPasswordsAndFiltersBeforeLimit(t *testing.T) {
	catalog := testutil.PortfolioCatalog{}
	// The newest 100 are inaccessible, even though they are featured and
	// have a sidecar album membership pointing at the permitted album.
	for i := 0; i < 100; i++ {
		catalog.Photos = append(catalog.Photos, models.CatalogPhoto{SourcePath: "Private/photo.jpg", Albums: []string{"clients/smith"}})
	}
	catalog.Settings.FeaturedPhotos = []string{"Private/photo.jpg"}
	for i := 0; i < 101; i++ {
		catalog.Photos = append(catalog.Photos, models.CatalogPhoto{SourcePath: "Clients/Smith/Nested/photo.jpg", Key: "photo.jpg"})
	}
	control, err := access.New("owner-secret", strings.Repeat("s", 32), accesssvc.Config{Grants: []accesssvc.Grant{
		{Name: "client", Password: "client-secret", Albums: []string{"clients/smith"}},
		{Name: "home", Password: "home-secret", HomeOnly: true},
		{Name: "empty", Password: "empty-secret", Albums: []string{"other"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	control.Register(mux)
	portfolio.Register(mux, portfoliosvc.NewService(catalog), testutil.Logger{})
	handler := control.Protect(mux)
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
				request.AddCookie(testutil.LoginCookie(t, handler, tc.password))
			}
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != tc.status {
				t.Fatalf("status = %d, want %d", response.Code, tc.status)
			}
			if tc.status != http.StatusOK {
				return
			}
			var page struct {
				Photos   []models.CatalogPhoto `json:"photos"`
				HasMore  bool                  `json:"hasMore"`
				NextPage string                `json:"nextPage"`
			}
			testutil.DecodeResponse(t, response, &page)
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
