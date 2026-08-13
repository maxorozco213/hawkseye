package httpserver

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

type mediaCatalogFixture struct {
	portfolioCatalogFixture
	media models.Media
}

func (f mediaCatalogFixture) LookupMedia(context.Context, string, string) (models.Media, error) {
	return f.media, nil
}

type mediaServiceFixture struct {
	body []byte
}

func (f mediaServiceFixture) Upload(context.Context, string, string, io.Reader, int64, string) (models.Photo, error) {
	return models.Photo{}, nil
}
func (f mediaServiceFixture) Store(context.Context, string, io.Reader, int64, string) (models.Photo, error) {
	return models.Photo{}, nil
}
func (f mediaServiceFixture) Stat(context.Context, string) (interfaces.BlobInfo, error) {
	return interfaces.BlobInfo{ContentType: "image/webp", ContentLength: int64(len(f.body))}, nil
}
func (f mediaServiceFixture) Open(context.Context, string) (interfaces.Blob, error) {
	return interfaces.Blob{Body: io.NopCloser(bytes.NewReader(f.body)), ContentType: "image/webp", ContentLength: int64(len(f.body))}, nil
}
func (f mediaServiceFixture) Delete(context.Context, string) error { return nil }
func (f mediaServiceFixture) Index(context.Context, models.PhotoIndex) ([]string, error) {
	return nil, nil
}
func (f mediaServiceFixture) List(context.Context) ([]models.CatalogPhoto, error) { return nil, nil }

func TestMediaRoutesResolveCatalogKeysAndCache(t *testing.T) {
	mux := http.NewServeMux()
	catalog := mediaCatalogFixture{media: models.Media{
		OriginalKey: "library/forest/photo.jpg", ThumbnailKey: "thumbs/generation/photo.webp",
		ContentType: "image/webp", ETag: `"fingerprint:version"`,
	}}
	registerMediaRoutes(mux, catalog, mediaServiceFixture{body: []byte("webp")}, testLogger{})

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

func TestCleanMediaKeyRejectsTraversal(t *testing.T) {
	for _, value := range []string{"../photo.jpg", "library/../photo.jpg", "", "library//photo.jpg"} {
		if key, ok := cleanMediaKey(value); ok {
			t.Errorf("cleanMediaKey(%q) = %q, want rejection", value, key)
		}
	}
}

func TestScopedMediaRequiresAlbumPermissionUnlessFeatured(t *testing.T) {
	tests := []struct {
		name       string
		media      models.Media
		wantStatus int
	}{
		{name: "granted album", media: models.Media{SourcePath: "Clients/Smith/photo.jpg", ThumbnailKey: "thumb.webp"}, wantStatus: http.StatusOK},
		{name: "other album", media: models.Media{SourcePath: "Private/photo.jpg", ThumbnailKey: "thumb.webp"}, wantStatus: http.StatusNotFound},
		{name: "featured exception", media: models.Media{SourcePath: "Private/photo.jpg", ThumbnailKey: "thumb.webp", Featured: true}, wantStatus: http.StatusOK},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			mux := http.NewServeMux()
			catalog := mediaCatalogFixture{media: test.media}
			registerMediaRoutes(mux, catalog, mediaServiceFixture{body: []byte("webp")}, testLogger{})
			response := httptest.NewRecorder()
			mux.ServeHTTP(response, scopedRequest(http.MethodGet, "/media/thumbnail/thumb.webp", "clients/smith"))
			if response.Code != test.wantStatus {
				t.Fatalf("status = %d, want %d", response.Code, test.wantStatus)
			}
		})
	}
}
