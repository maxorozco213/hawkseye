package photos

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"photo-portfolio/auth/internal/adapters/httpserver/internal/testutil"
	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
	photosvc "photo-portfolio/auth/internal/core/services/photos"
)

// pngHeader is enough for http.DetectContentType to report image/png.
var pngHeader = []byte("\x89PNG\r\n\x1a\n" + strings.Repeat("\x00", 16))

type photoServiceFake struct {
	uploads      []string
	uploadTypes  []string
	uploadErr    error
	stored       []byte
	storedType   string
	storeErr     error
	missing      bool
	deleteErr    error
	deleted      string
	indexed      *models.PhotoIndex
	catalogPhoto []models.CatalogPhoto
}

func (f *photoServiceFake) Upload(_ context.Context, album, filename string, body io.Reader, _ int64, contentType string) (models.Photo, error) {
	if f.uploadErr != nil {
		return models.Photo{}, f.uploadErr
	}
	if _, err := io.ReadAll(body); err != nil {
		return models.Photo{}, err
	}
	f.uploads = append(f.uploads, filename)
	f.uploadTypes = append(f.uploadTypes, contentType)
	return models.Photo{Key: album + "/" + filename}, nil
}

func (f *photoServiceFake) Store(_ context.Context, key string, body io.Reader, _ int64, contentType string) (models.Photo, error) {
	if f.storeErr != nil {
		return models.Photo{}, f.storeErr
	}
	f.stored, _ = io.ReadAll(body)
	f.storedType = contentType
	return models.Photo{Key: key}, nil
}

func (f *photoServiceFake) Stat(context.Context, string) (interfaces.BlobInfo, error) {
	if f.missing {
		return interfaces.BlobInfo{}, errors.New("not found")
	}
	return interfaces.BlobInfo{ContentType: "image/png", ContentLength: 4}, nil
}

func (f *photoServiceFake) Open(context.Context, string) (interfaces.Blob, error) {
	if f.missing {
		return interfaces.Blob{}, errors.New("not found")
	}
	return interfaces.Blob{Body: io.NopCloser(strings.NewReader("data")), ContentType: "image/png", ContentLength: 4}, nil
}

func (f *photoServiceFake) Delete(_ context.Context, key string) error {
	f.deleted = key
	return f.deleteErr
}

func (f *photoServiceFake) Index(_ context.Context, index models.PhotoIndex) ([]string, error) {
	f.indexed = &index
	return []string{"old/key.jpg"}, nil
}

func (f *photoServiceFake) List(context.Context) ([]models.CatalogPhoto, error) {
	return f.catalogPhoto, nil
}

func newMux(service *photoServiceFake) *http.ServeMux {
	mux := http.NewServeMux()
	Register(mux, service, testutil.Logger{})
	return mux
}

func multipartUpload(t *testing.T, album string, files map[string][]byte) *http.Request {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	if album != "" {
		_ = writer.WriteField("album", album)
	}
	for name, contents := range files {
		part, err := writer.CreateFormFile("photos", name)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = part.Write(contents)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, "/api/v1/photos", &body)
	request.Header.Set("Content-Type", writer.FormDataContentType())
	return request
}

func serve(mux *http.ServeMux, request *http.Request) *httptest.ResponseRecorder {
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	return response
}

func TestUploadDetectsContentTypeAndReturnsEscapedURLs(t *testing.T) {
	service := &photoServiceFake{}
	response := serve(newMux(service), multipartUpload(t, "my trip", map[string][]byte{"a b.png": pngHeader}))
	if response.Code != http.StatusCreated {
		t.Fatalf("status = %d body %q", response.Code, response.Body.String())
	}
	if len(service.uploadTypes) != 1 || service.uploadTypes[0] != "image/png" {
		t.Fatalf("detected types = %v, want image/png", service.uploadTypes)
	}
	var payload struct {
		Photos []models.Photo `json:"photos"`
	}
	testutil.DecodeResponse(t, response, &payload)
	if len(payload.Photos) != 1 || payload.Photos[0].URL != "/api/v1/photos/my%20trip/a%20b.png" {
		t.Fatalf("photos = %+v", payload.Photos)
	}
}

func TestUploadRejectsInvalidBatches(t *testing.T) {
	tooMany := make(map[string][]byte, maxPhotoCount+1)
	for i := 0; i <= maxPhotoCount; i++ {
		tooMany[fmt.Sprintf("%d.png", i)] = pngHeader
	}
	tests := map[string]struct {
		request *http.Request
		service *photoServiceFake
		want    int
	}{
		"not multipart":   {httptest.NewRequest(http.MethodPost, "/api/v1/photos", strings.NewReader("x")), &photoServiceFake{}, http.StatusBadRequest},
		"no photos":       {multipartUpload(t, "album", nil), &photoServiceFake{}, http.StatusBadRequest},
		"too many photos": {multipartUpload(t, "album", tooMany), &photoServiceFake{}, http.StatusBadRequest},
		"empty file":      {multipartUpload(t, "album", map[string][]byte{"a.png": {}}), &photoServiceFake{}, http.StatusBadRequest},
		"invalid photo":   {multipartUpload(t, "album", map[string][]byte{"a.png": pngHeader}), &photoServiceFake{uploadErr: fmt.Errorf("%w: nope", photosvc.ErrInvalidPhoto)}, http.StatusBadRequest},
		"storage failure": {multipartUpload(t, "album", map[string][]byte{"a.png": pngHeader}), &photoServiceFake{uploadErr: errors.New("garage down")}, http.StatusBadGateway},
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			if response := serve(newMux(test.service), test.request); response.Code != test.want {
				t.Fatalf("status = %d, want %d (%q)", response.Code, test.want, response.Body.String())
			}
		})
	}
}

func TestStoreRequiresCompleteBody(t *testing.T) {
	service := &photoServiceFake{}
	request := httptest.NewRequest(http.MethodPut, "/api/v1/photos/album/a.png", bytes.NewReader([]byte("data")))
	request.Header.Set("Content-Type", "image/png; charset=binary")
	response := serve(newMux(service), request)
	if response.Code != http.StatusCreated || string(service.stored) != "data" || service.storedType != "image/png" {
		t.Fatalf("status = %d, stored = %q (%s)", response.Code, service.stored, service.storedType)
	}

	short := httptest.NewRequest(http.MethodPut, "/api/v1/photos/album/a.png", strings.NewReader("da"))
	short.ContentLength = 4
	if response := serve(newMux(&photoServiceFake{}), short); response.Code != http.StatusBadRequest {
		t.Fatalf("truncated body status = %d, want 400", response.Code)
	}
	empty := httptest.NewRequest(http.MethodPut, "/api/v1/photos/album/a.png", http.NoBody)
	if response := serve(newMux(&photoServiceFake{}), empty); response.Code != http.StatusBadRequest {
		t.Fatalf("empty body status = %d, want 400", response.Code)
	}
}

func TestReadAndDeleteRoutes(t *testing.T) {
	service := &photoServiceFake{}
	mux := newMux(service)

	get := serve(mux, httptest.NewRequest(http.MethodGet, "/api/v1/photos/album/a.png", nil))
	if get.Code != http.StatusOK || get.Body.String() != "data" || get.Header().Get("Cache-Control") != "private, no-cache" {
		t.Fatalf("get = %d %q %v", get.Code, get.Body.String(), get.Header())
	}
	head := serve(mux, httptest.NewRequest(http.MethodHead, "/api/v1/photos/album/a.png", nil))
	if head.Code != http.StatusOK || head.Header().Get("Content-Length") != "4" {
		t.Fatalf("head = %d %v", head.Code, head.Header())
	}
	if del := serve(mux, httptest.NewRequest(http.MethodDelete, "/api/v1/photos/album/a.png", nil)); del.Code != http.StatusNoContent || service.deleted != "album/a.png" {
		t.Fatalf("delete = %d, deleted %q", del.Code, service.deleted)
	}

	missing := newMux(&photoServiceFake{missing: true, deleteErr: errors.New("garage down")})
	if response := serve(missing, httptest.NewRequest(http.MethodGet, "/api/v1/photos/x.png", nil)); response.Code != http.StatusNotFound {
		t.Fatalf("missing get = %d, want 404", response.Code)
	}
	if response := serve(missing, httptest.NewRequest(http.MethodHead, "/api/v1/photos/x.png", nil)); response.Code != http.StatusNotFound {
		t.Fatalf("missing head = %d, want 404", response.Code)
	}
	if response := serve(missing, httptest.NewRequest(http.MethodDelete, "/api/v1/photos/x.png", nil)); response.Code != http.StatusBadGateway {
		t.Fatalf("failed delete = %d, want 502", response.Code)
	}
}

func TestListAndIndex(t *testing.T) {
	service := &photoServiceFake{catalogPhoto: []models.CatalogPhoto{{Key: "album/a b.png"}}}
	mux := newMux(service)

	list := serve(mux, httptest.NewRequest(http.MethodGet, "/api/v1/photos", nil))
	var listed struct {
		Photos []models.CatalogPhoto `json:"photos"`
	}
	testutil.DecodeResponse(t, list, &listed)
	if len(listed.Photos) != 1 || listed.Photos[0].URL != "/api/v1/photos/album/a%20b.png" {
		t.Fatalf("listed = %+v", listed.Photos)
	}

	index := serve(mux, httptest.NewRequest(http.MethodPut, "/api/v1/photos/index", strings.NewReader(`{}`)))
	if index.Code != http.StatusOK || service.indexed == nil || !strings.Contains(index.Body.String(), "old/key.jpg") {
		t.Fatalf("index = %d %q", index.Code, index.Body.String())
	}
	if bad := serve(mux, httptest.NewRequest(http.MethodPut, "/api/v1/photos/index", strings.NewReader(`{`))); bad.Code != http.StatusBadRequest {
		t.Fatalf("invalid index = %d, want 400", bad.Code)
	}
}
