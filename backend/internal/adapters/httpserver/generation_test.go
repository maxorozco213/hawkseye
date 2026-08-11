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

type generationRepositoryFixture struct {
	portfolioCatalogFixture
	begin             models.Generation
	generation        models.Generation
	photo             models.GenerationPhoto
	album             models.GenerationAlbum
	settings          models.SiteSettings
	failMessage       string
	directoryRequests []string
	directoryPhotos   []models.CatalogPhoto
}

func (f *generationRepositoryFixture) ListPhotosInDirectory(_ context.Context, path string) ([]models.CatalogPhoto, error) {
	f.directoryRequests = append(f.directoryRequests, path)
	return f.directoryPhotos, nil
}

func (f *generationRepositoryFixture) BeginGeneration(_ context.Context, generation models.Generation) error {
	f.begin = generation
	return nil
}

func (f *generationRepositoryFixture) GetGeneration(_ context.Context, id string) (models.Generation, error) {
	if f.generation.ID != id {
		return models.Generation{}, models.ErrNotFound
	}
	return f.generation, nil
}

func (f *generationRepositoryFixture) ListGenerationPhotos(context.Context, string) ([]models.GenerationPhoto, error) {
	if f.photo.ID == "" {
		return nil, nil
	}
	return []models.GenerationPhoto{f.photo}, nil
}

func (f *generationRepositoryFixture) UpsertGenerationPhoto(_ context.Context, _ string, photo models.GenerationPhoto) error {
	f.photo = photo
	return nil
}

func (f *generationRepositoryFixture) UpsertGenerationAlbum(_ context.Context, _ string, album models.GenerationAlbum) error {
	f.album = album
	return nil
}

func (f *generationRepositoryFixture) PublishGeneration(_ context.Context, _ string, settings models.SiteSettings) error {
	f.settings = settings
	return nil
}

func (f *generationRepositoryFixture) FailGeneration(_ context.Context, _, message string) error {
	f.failMessage = message
	return nil
}

type generationObjectServiceFixture struct {
	mediaServiceFixture
	statKey           string
	storedKey         string
	storedBody        []byte
	storedSize        int64
	storedContentType string
	deletedKey        string
	storeSeekable     bool
}

func (f *generationObjectServiceFixture) Stat(_ context.Context, key string) (interfaces.BlobInfo, error) {
	f.statKey = key
	return interfaces.BlobInfo{ContentType: "image/webp", ContentLength: int64(len(f.body))}, nil
}

func (f *generationObjectServiceFixture) Store(_ context.Context, key string, body io.Reader, size int64, contentType string) (models.Photo, error) {
	_, f.storeSeekable = body.(io.Seeker)
	contents, err := io.ReadAll(body)
	if err != nil {
		return models.Photo{}, err
	}
	f.storedKey = key
	f.storedBody = contents
	f.storedSize = size
	f.storedContentType = contentType
	return models.Photo{Key: key, Size: size, ContentType: contentType}, nil
}

func (f *generationObjectServiceFixture) Delete(_ context.Context, key string) error {
	f.deletedKey = key
	return nil
}

func TestGenerationRoutesForwardLifecyclePayloads(t *testing.T) {
	repository := &generationRepositoryFixture{
		generation: models.Generation{ID: "generation-1", Status: "building", ExpectedPhotos: 1},
	}
	mux := http.NewServeMux()
	registerGenerationRoutes(mux, repository, &generationObjectServiceFixture{}, testLogger{})

	begin := httptest.NewRecorder()
	beginRequest := httptest.NewRequest(http.MethodPost, "/private/v1/generations", bytes.NewBufferString(`{"id":"generation-1","fingerprint":"fingerprint-1","expectedPhotos":1,"scopePath":".","status":"published"}`))
	beginRequest.Header.Set("Content-Type", "application/json")
	mux.ServeHTTP(begin, beginRequest)
	if begin.Code != http.StatusAccepted {
		t.Fatalf("begin status = %d, want 202", begin.Code)
	}
	if repository.begin.Status != "building" || repository.begin.Fingerprint != "fingerprint-1" || repository.begin.ScopePath != "." {
		t.Fatalf("begin generation = %#v, want normalized building generation", repository.begin)
	}

	photo := httptest.NewRecorder()
	photoRequest := httptest.NewRequest(http.MethodPut, "/private/v1/generations/generation-1/photos/photo-1", bytes.NewBufferString(`{"id":"ignored","sourcePath":"albums/photo.jpg","originalKey":"library/photo.jpg","thumbnailKey":"thumbnails/photo.webp","fingerprint":"fingerprint-1","width":800,"height":600,"title":"Photo","alt":"A photo","contentType":"image/jpeg","size":123,"metadata":{"camera":["test"]}}`))
	photoRequest.Header.Set("Content-Type", "application/json")
	mux.ServeHTTP(photo, photoRequest)
	if photo.Code != http.StatusNoContent {
		t.Fatalf("stage photo status = %d, want 204", photo.Code)
	}
	if repository.photo.ID != "photo-1" || repository.photo.SourcePath != "albums/photo.jpg" {
		t.Fatalf("staged photo = %#v, want path ID and source path", repository.photo)
	}

	album := httptest.NewRecorder()
	albumRequest := httptest.NewRequest(http.MethodPut, "/private/v1/generations/generation-1/albums/albums/child", bytes.NewBufferString(`{"title":"Child","parent":"albums","depth":1}`))
	albumRequest.Header.Set("Content-Type", "application/json")
	mux.ServeHTTP(album, albumRequest)
	if album.Code != http.StatusNoContent {
		t.Fatalf("stage album status = %d, want 204", album.Code)
	}
	if repository.album.Path != "albums/child" || repository.album.Title != "Child" {
		t.Fatalf("staged album = %#v, want route path and payload title", repository.album)
	}

	publish := httptest.NewRecorder()
	publishRequest := httptest.NewRequest(http.MethodPost, "/private/v1/generations/generation-1/publish", bytes.NewBufferString(`{"title":"Selected","subtitle":"Latest","photos":["photo-1"]}`))
	publishRequest.Header.Set("Content-Type", "application/json")
	mux.ServeHTTP(publish, publishRequest)
	if publish.Code != http.StatusNoContent {
		t.Fatalf("publish status = %d, want 204", publish.Code)
	}
	if repository.settings.FeaturedTitle != "Selected" || len(repository.settings.FeaturedPhotos) != 1 || repository.settings.FeaturedPhotos[0] != "photo-1" {
		t.Fatalf("published settings = %#v, want forwarded settings", repository.settings)
	}

	fail := httptest.NewRecorder()
	failRequest := httptest.NewRequest(http.MethodPost, "/private/v1/generations/generation-1/fail", bytes.NewBufferString(`{"error":"thumbnail failed"}`))
	failRequest.Header.Set("Content-Type", "application/json")
	mux.ServeHTTP(fail, failRequest)
	if fail.Code != http.StatusNoContent || repository.failMessage != "thumbnail failed" {
		t.Fatalf("fail response = %d, message = %q", fail.Code, repository.failMessage)
	}
}

func TestCatalogRouteForwardsDirectoryScope(t *testing.T) {
	repository := &generationRepositoryFixture{
		directoryPhotos: []models.CatalogPhoto{{SourcePath: "seattle/photo.jpg", OriginalKey: "library/seattle/photo.jpg"}},
	}
	mux := http.NewServeMux()
	registerGenerationRoutes(mux, repository, &generationObjectServiceFixture{}, testLogger{})

	request := httptest.NewRequest(http.MethodGet, "/private/v1/catalog/photos?directory=seattle", nil)
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	if response.Code != http.StatusOK || len(repository.directoryRequests) != 1 || repository.directoryRequests[0] != "seattle" {
		t.Fatalf("scoped catalog request = status %d, paths %#v", response.Code, repository.directoryRequests)
	}
	if !bytes.Contains(response.Body.Bytes(), []byte("seattle/photo.jpg")) {
		t.Fatalf("scoped catalog response = %q", response.Body.String())
	}
}

func TestGenerationObjectRoutesUseSeekableBodiesAndValidateUploads(t *testing.T) {
	service := &generationObjectServiceFixture{mediaServiceFixture: mediaServiceFixture{body: []byte("stored")}}
	mux := http.NewServeMux()
	registerGeneratorObjectRoutes(mux, service, testLogger{})

	contents := []byte("original bytes")
	request := httptest.NewRequest(http.MethodPut, "/private/v1/originals/library/photo.jpg", bytes.NewReader(contents))
	request.Header.Set("Content-Type", "image/jpeg; charset=binary")
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	if response.Code != http.StatusCreated {
		t.Fatalf("upload status = %d, want 201", response.Code)
	}
	if !service.storeSeekable || service.storedKey != "library/photo.jpg" || string(service.storedBody) != string(contents) || service.storedSize != int64(len(contents)) || service.storedContentType != "image/jpeg" {
		t.Fatalf("stored object = seekable:%t key:%q body:%q size:%d type:%q", service.storeSeekable, service.storedKey, service.storedBody, service.storedSize, service.storedContentType)
	}

	head := httptest.NewRecorder()
	mux.ServeHTTP(head, httptest.NewRequest(http.MethodHead, "/private/v1/originals/library/photo.jpg", nil))
	if head.Code != http.StatusOK || service.statKey != "library/photo.jpg" {
		t.Fatalf("head response = %d, stat key = %q", head.Code, service.statKey)
	}

	thumbnail := httptest.NewRecorder()
	thumbnailRequest := httptest.NewRequest(http.MethodPut, "/private/v1/thumbnails/v1/photo.webp", bytes.NewBufferString("thumbnail"))
	thumbnailRequest.Header.Set("Content-Type", "image/png")
	mux.ServeHTTP(thumbnail, thumbnailRequest)
	if thumbnail.Code != http.StatusCreated || service.storedContentType != "image/webp" {
		t.Fatalf("thumbnail response = %d, stored type = %q", thumbnail.Code, service.storedContentType)
	}

	invalidType := httptest.NewRecorder()
	invalidTypeRequest := httptest.NewRequest(http.MethodPut, "/private/v1/originals/library/text.txt", bytes.NewBufferString("not an image"))
	invalidTypeRequest.Header.Set("Content-Type", "text/plain")
	mux.ServeHTTP(invalidType, invalidTypeRequest)
	if invalidType.Code != http.StatusBadRequest {
		t.Fatalf("invalid content type status = %d, want 400", invalidType.Code)
	}

	invalidLength := httptest.NewRecorder()
	invalidLengthRequest := httptest.NewRequest(http.MethodPut, "/private/v1/originals/library/short.jpg", bytes.NewBufferString("short"))
	invalidLengthRequest.Header.Set("Content-Type", "image/jpeg")
	invalidLengthRequest.ContentLength++
	mux.ServeHTTP(invalidLength, invalidLengthRequest)
	if invalidLength.Code != http.StatusBadRequest {
		t.Fatalf("invalid length status = %d, want 400", invalidLength.Code)
	}

	deleteResponse := httptest.NewRecorder()
	mux.ServeHTTP(deleteResponse, httptest.NewRequest(http.MethodDelete, "/private/v1/originals/library/photo.jpg", nil))
	if deleteResponse.Code != http.StatusNoContent || service.deletedKey != "library/photo.jpg" {
		t.Fatalf("delete response = %d, deleted key = %q", deleteResponse.Code, service.deletedKey)
	}
}

func TestGenerationRoutesRejectIncompletePayloads(t *testing.T) {
	repository := &generationRepositoryFixture{}
	mux := http.NewServeMux()
	registerGenerationRoutes(mux, repository, &generationObjectServiceFixture{}, testLogger{})

	for _, test := range []struct {
		name string
		path string
	}{
		{name: "missing generation identity", path: "/private/v1/generations"},
		{name: "missing photo dimensions", path: "/private/v1/generations/generation/photos/photo"},
		{name: "missing album title", path: "/private/v1/generations/generation/albums/album"},
	} {
		t.Run(test.name, func(t *testing.T) {
			var body string
			switch test.name {
			case "missing generation identity":
				body = `{}`
			case "missing photo dimensions":
				body = `{"sourcePath":"photo.jpg","originalKey":"photo.jpg","thumbnailKey":"photo.webp"}`
			default:
				body = `{}`
			}
			request := httptest.NewRequest(http.MethodPost, test.path, bytes.NewBufferString(body))
			if test.name != "missing generation identity" {
				request.Method = http.MethodPut
			}
			request.Header.Set("Content-Type", "application/json")
			response := httptest.NewRecorder()
			mux.ServeHTTP(response, request)
			if response.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400", response.Code)
			}
		})
	}
}

func TestGenerationRouteErrorMapping(t *testing.T) {
	repository := &generationRepositoryFixture{}
	mux := http.NewServeMux()
	registerGenerationRoutes(mux, repository, &generationObjectServiceFixture{}, testLogger{})

	request := httptest.NewRequest(http.MethodGet, "/private/v1/generations/missing", nil)
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	if response.Code != http.StatusNotFound {
		t.Fatalf("missing generation status = %d, want 404", response.Code)
	}

	if !bytes.Contains(response.Body.Bytes(), []byte("not found")) {
		t.Fatalf("missing generation body = %q, want not found", response.Body.String())
	}
}
