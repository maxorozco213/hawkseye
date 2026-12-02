package media

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"photo-portfolio/auth/internal/adapters/httpserver/internal/testutil"
	"photo-portfolio/auth/internal/core/models"
	mediasvc "photo-portfolio/auth/internal/core/services/media"
)

type mediaCatalogFixture struct {
	testutil.PortfolioCatalog
	media models.Media
}

func (f mediaCatalogFixture) LookupMedia(context.Context, string, string) (models.Media, error) {
	return f.media, nil
}

func TestMediaRoutesResolveCatalogKeysAndCache(t *testing.T) {
	mux := http.NewServeMux()
	catalog := mediaCatalogFixture{media: models.Media{
		OriginalKey: "library/forest/photo.jpg", ThumbnailKey: "thumbs/generation/photo.webp",
		ContentType: "image/webp", ETag: `"fingerprint:version"`,
	}}
	Register(mux, mediasvc.NewService(catalog), testutil.BlobService{Body: []byte("webp")}, testutil.Logger{})

	request := httptest.NewRequest(http.MethodGet, "/media/thumbnail/thumbs/generation/photo.webp", nil)
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	if response.Code != http.StatusOK || response.Body.String() != "webp" {
		t.Fatalf("media response = %d %q, want 200 webp", response.Code, response.Body.String())
	}
	if response.Header().Get("Cache-Control") != "private, max-age=31536000, immutable" {
		t.Fatalf("cache control = %q", response.Header().Get("Cache-Control"))
	}

	notModified := httptest.NewRecorder()
	request = httptest.NewRequest(http.MethodGet, "/media/thumbnail/thumbs/generation/photo.webp", nil)
	request.Header.Set("If-None-Match", `"fingerprint:version"`)
	mux.ServeHTTP(notModified, request)
	if notModified.Code != http.StatusNotModified {
		t.Fatalf("etag response = %d, want 304", notModified.Code)
	}
}

func TestOnlyFeaturedThumbnailsPermitProxyCaching(t *testing.T) {
	for _, test := range []struct {
		name     string
		kind     string
		featured bool
		want     string
	}{
		{name: "featured thumbnail", kind: "thumbnail", featured: true, want: "1"},
		{name: "album thumbnail", kind: "thumbnail", featured: false},
		{name: "featured original", kind: "original", featured: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			for _, method := range []string{http.MethodGet, http.MethodHead} {
				mux := http.NewServeMux()
				Register(mux, mediasvc.NewService(mediaCatalogFixture{media: models.Media{
					OriginalKey: "photo.jpg", ThumbnailKey: "photo.webp", Featured: test.featured,
				}}), testutil.BlobService{Body: []byte("photo")}, testutil.Logger{})
				response := httptest.NewRecorder()
				mux.ServeHTTP(response, httptest.NewRequest(method, "/media/"+test.kind+"/photo.webp", nil))
				if response.Code != http.StatusOK {
					t.Fatalf("status = %d", response.Code)
				}
				if got := response.Header().Get("X-Portfolio-Thumbnail-Cache"); got != test.want {
					t.Errorf("%s cache eligibility = %q, want %q", method, got, test.want)
				}
			}
		})
	}
}

func TestScopedMediaRequiresAlbumPermissionUnlessFeatured(t *testing.T) {
	tests := []struct {
		name       string
		media      models.Media
		wantStatus int
	}{
		{name: "granted album", media: models.Media{AlbumPath: "clients/smith", ThumbnailKey: "thumb.webp"}, wantStatus: http.StatusOK},
		{name: "other album", media: models.Media{AlbumPath: "private", ThumbnailKey: "thumb.webp"}, wantStatus: http.StatusNotFound},
		{name: "featured exception", media: models.Media{AlbumPath: "private", ThumbnailKey: "thumb.webp", Featured: true}, wantStatus: http.StatusOK},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			mux := http.NewServeMux()
			catalog := mediaCatalogFixture{media: test.media}
			Register(mux, mediasvc.NewService(catalog), testutil.BlobService{Body: []byte("webp")}, testutil.Logger{})
			response := httptest.NewRecorder()
			mux.ServeHTTP(response, testutil.ScopedRequest(http.MethodGet, "/media/thumbnail/thumb.webp", "clients/smith"))
			if response.Code != test.wantStatus {
				t.Fatalf("status = %d, want %d", response.Code, test.wantStatus)
			}
		})
	}
}
