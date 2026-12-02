package httpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
	"photo-portfolio/auth/internal/core/services/generations"
)

func TestPublicationLeaseFailsFastAndCanBeReleased(t *testing.T) {
	repository := &generationRepositoryFixture{}
	mux := http.NewServeMux()
	registerGenerationRoutes(mux, generations.NewService(repository), &generationObjectServiceFixture{}, testLogger{})

	first := httptest.NewRecorder()
	mux.ServeHTTP(first, httptest.NewRequest(http.MethodPost, "/private/v1/publication-lease", nil))
	if first.Code != http.StatusCreated {
		t.Fatalf("first acquisition status = %d, want 201", first.Code)
	}
	var lease struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(first.Body.Bytes(), &lease); err != nil || lease.Token == "" {
		t.Fatalf("first acquisition body = %q, want lease token", first.Body.String())
	}

	second := httptest.NewRecorder()
	mux.ServeHTTP(second, httptest.NewRequest(http.MethodPost, "/private/v1/publication-lease", nil))
	if second.Code != http.StatusConflict {
		t.Fatalf("second acquisition status = %d, want 409", second.Code)
	}

	renewRequest := httptest.NewRequest(http.MethodPut, "/private/v1/publication-lease", nil)
	renewRequest.Header.Set(publicationLeaseHeader, lease.Token)
	renew := httptest.NewRecorder()
	mux.ServeHTTP(renew, renewRequest)
	if renew.Code != http.StatusOK {
		t.Fatalf("renewal status = %d, want 200", renew.Code)
	}

	releaseRequest := httptest.NewRequest(http.MethodDelete, "/private/v1/publication-lease", nil)
	releaseRequest.Header.Set("X-Photo-Publication-Lease", lease.Token)
	release := httptest.NewRecorder()
	mux.ServeHTTP(release, releaseRequest)
	if release.Code != http.StatusNoContent {
		t.Fatalf("release status = %d, want 204", release.Code)
	}

	third := httptest.NewRecorder()
	mux.ServeHTTP(third, httptest.NewRequest(http.MethodPost, "/private/v1/publication-lease", nil))
	if third.Code != http.StatusCreated {
		t.Fatalf("post-release acquisition status = %d, want 201", third.Code)
	}
}

func TestGeneratorWritesRequirePublicationLease(t *testing.T) {
	repository := &generationRepositoryFixture{}
	service := &generationObjectServiceFixture{}
	mux := http.NewServeMux()
	registerGenerationRoutes(mux, generations.NewService(repository), service, testLogger{})

	begin := httptest.NewRecorder()
	beginRequest := httptest.NewRequest(http.MethodPost, "/private/v1/generations", bytes.NewBufferString(`{"id":"generation-1","fingerprint":"fingerprint-1","expectedPhotos":0}`))
	beginRequest.Header.Set("Content-Type", "application/json")
	mux.ServeHTTP(begin, beginRequest)
	if begin.Code != http.StatusConflict || repository.begin.ID != "" {
		t.Fatalf("unleased generation response = %d, generation = %#v, want rejected write", begin.Code, repository.begin)
	}

	upload := httptest.NewRecorder()
	uploadRequest := httptest.NewRequest(http.MethodPut, "/private/v1/originals/library/photo.jpg", bytes.NewBufferString("photo"))
	uploadRequest.Header.Set("Content-Type", "image/jpeg")
	mux.ServeHTTP(upload, uploadRequest)
	if upload.Code != http.StatusConflict || service.storedKey != "" {
		t.Fatalf("unleased upload response = %d, stored key = %q, want rejected write", upload.Code, service.storedKey)
	}
}

func TestFeaturedSettingsWriteRequiresPublicationLease(t *testing.T) {
	repository := &generationRepositoryFixture{}
	mux := http.NewServeMux()
	registerGenerationRoutes(mux, generations.NewService(repository), &generationObjectServiceFixture{}, testLogger{})

	unleased := httptest.NewRecorder()
	unleasedRequest := httptest.NewRequest(http.MethodPut, "/private/v1/site-settings", bytes.NewBufferString(`{"title":"Featured","subtitle":"Latest","photos":["Travel/photo.jpg"]}`))
	unleasedRequest.Header.Set("Content-Type", "application/json")
	mux.ServeHTTP(unleased, unleasedRequest)
	if unleased.Code != http.StatusConflict || repository.updatedSettings != nil {
		t.Fatalf("unleased settings response = %d, settings = %#v, want rejected write", unleased.Code, repository.updatedSettings)
	}

	token := acquireTestPublicationLease(t, mux)
	request := httptest.NewRequest(http.MethodPut, "/private/v1/site-settings", bytes.NewBufferString(`{"title":"Featured","subtitle":"Latest","photos":["Travel/photo.jpg"]}`))
	request.Header.Set("Content-Type", "application/json")
	setTestPublicationLease(request, token)
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	if response.Code != http.StatusNoContent {
		t.Fatalf("settings response = %d, want 204", response.Code)
	}
	if repository.updatedSettings == nil || repository.updatedSettings.FeaturedSubtitle != "Latest" || len(repository.updatedSettings.FeaturedPhotos) != 1 || repository.updatedSettings.FeaturedPhotos[0] != "Travel/photo.jpg" {
		t.Fatalf("updated settings = %#v, want featured photo payload", repository.updatedSettings)
	}
}

func TestExpiredLeaseCannotBeReacquiredDuringAnInFlightMutation(t *testing.T) {
	repository := &generationRepositoryFixture{}
	storeStarted := make(chan struct{}, 1)
	allowStore := make(chan struct{})
	storeReleased := false
	defer func() {
		if !storeReleased {
			close(allowStore)
		}
	}()
	service := &generationObjectServiceFixture{
		storeStarted: storeStarted,
		allowStore:   allowStore,
	}
	mux := http.NewServeMux()
	registerGenerationRoutes(mux, generations.NewService(repository), service, testLogger{})
	token := acquireTestPublicationLease(t, mux)

	uploadResponse := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		request := httptest.NewRequest(http.MethodPut, "/private/v1/originals/library/photo.jpg", bytes.NewBufferString("photo"))
		request.Header.Set("Content-Type", "image/jpeg")
		setTestPublicationLease(request, token)
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, request)
		uploadResponse <- response
	}()
	<-storeStarted
	repository.leaseExpiresAt = time.Now().Add(-time.Second)

	competing := httptest.NewRecorder()
	mux.ServeHTTP(competing, httptest.NewRequest(http.MethodPost, "/private/v1/publication-lease", nil))
	if competing.Code != http.StatusConflict {
		t.Fatalf("in-flight takeover status = %d, want 409", competing.Code)
	}

	close(allowStore)
	storeReleased = true
	if response := <-uploadResponse; response.Code != http.StatusCreated {
		t.Fatalf("in-flight upload status = %d, want 201", response.Code)
	}
	after := httptest.NewRecorder()
	mux.ServeHTTP(after, httptest.NewRequest(http.MethodPost, "/private/v1/publication-lease", nil))
	if after.Code != http.StatusCreated {
		t.Fatalf("post-mutation takeover status = %d, want 201", after.Code)
	}
}

type generationRepositoryFixture struct {
	portfolioCatalogFixture
	begin             models.Generation
	generation        models.Generation
	photo             models.GenerationPhoto
	album             models.GenerationAlbum
	settings          models.SiteSettings
	updatedSettings   *models.SiteSettings
	failMessage       string
	directoryRequests []string
	directoryPhotos   []models.CatalogPhoto
	leaseToken        string
	leaseExpiresAt    time.Time
	mutationLocked    bool
	manifest          models.CatalogManifest
	deletions         []models.GenerationDeletion
}

func (f *generationRepositoryFixture) AcquirePublicationLease(_ context.Context, token string, ttl time.Duration) (models.PublicationLease, error) {
	if f.mutationLocked {
		return models.PublicationLease{}, models.ErrPublicationLeaseHeld
	}
	if f.leaseToken != "" && time.Now().Before(f.leaseExpiresAt) {
		return models.PublicationLease{}, models.ErrPublicationLeaseHeld
	}
	f.leaseToken = token
	f.leaseExpiresAt = time.Now().Add(ttl)
	return models.PublicationLease{Token: token, ExpiresAt: f.leaseExpiresAt}, nil
}

func (f *generationRepositoryFixture) RenewPublicationLease(_ context.Context, token string, ttl time.Duration) (models.PublicationLease, error) {
	if token == "" || token != f.leaseToken || !time.Now().Before(f.leaseExpiresAt) {
		return models.PublicationLease{}, models.ErrPublicationLeaseLost
	}
	f.leaseExpiresAt = time.Now().Add(ttl)
	return models.PublicationLease{Token: token, ExpiresAt: f.leaseExpiresAt}, nil
}

func (f *generationRepositoryFixture) ValidatePublicationLease(_ context.Context, token string) error {
	if token == "" || token != f.leaseToken || !time.Now().Before(f.leaseExpiresAt) {
		return models.ErrPublicationLeaseLost
	}
	return nil
}

func (f *generationRepositoryFixture) ReleasePublicationLease(_ context.Context, token string) error {
	if token == "" || token != f.leaseToken {
		return models.ErrPublicationLeaseLost
	}
	f.leaseToken = ""
	f.leaseExpiresAt = time.Time{}
	return nil
}

type generationMutationGuardFixture struct {
	repository *generationRepositoryFixture
}

func (guard generationMutationGuardFixture) Release() error {
	guard.repository.mutationLocked = false
	return nil
}

func (f *generationRepositoryFixture) LockPublicationMutation(_ context.Context, token string) (interfaces.PublicationMutationGuard, error) {
	if f.mutationLocked {
		return nil, models.ErrPublicationLeaseHeld
	}
	if err := f.ValidatePublicationLease(context.Background(), token); err != nil {
		return nil, err
	}
	f.mutationLocked = true
	return generationMutationGuardFixture{repository: f}, nil
}

func acquireTestPublicationLease(t *testing.T, mux *http.ServeMux) string {
	t.Helper()
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/private/v1/publication-lease", nil))
	if response.Code != http.StatusCreated {
		t.Fatalf("test lease acquisition status = %d, want 201", response.Code)
	}
	var lease models.PublicationLease
	if err := json.Unmarshal(response.Body.Bytes(), &lease); err != nil || lease.Token == "" {
		t.Fatalf("test lease acquisition body = %q", response.Body.String())
	}
	return lease.Token
}

func setTestPublicationLease(request *http.Request, token string) {
	request.Header.Set(publicationLeaseHeader, token)
}

func (f *generationRepositoryFixture) ListPhotosInDirectory(_ context.Context, path string) ([]models.CatalogPhoto, error) {
	f.directoryRequests = append(f.directoryRequests, path)
	return f.directoryPhotos, nil
}

func (f *generationRepositoryFixture) CatalogManifest(context.Context) (models.CatalogManifest, error) {
	if f.manifest.Revision == 0 {
		return models.CatalogManifest{Revision: 1, Photos: []models.CatalogManifestEntry{}}, nil
	}
	return f.manifest, nil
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

func (f *generationRepositoryFixture) StageGenerationDeletion(_ context.Context, _ string, deletion models.GenerationDeletion) error {
	f.deletions = append(f.deletions, deletion)
	return nil
}

func (f *generationRepositoryFixture) PublishGeneration(_ context.Context, _ string, settings models.SiteSettings) (int64, error) {
	f.settings = settings
	return 2, nil
}

func (f *generationRepositoryFixture) UpdateSiteSettings(_ context.Context, settings models.SiteSettings) error {
	f.updatedSettings = &settings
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
	storeStarted      chan<- struct{}
	allowStore        <-chan struct{}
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
	if f.storeStarted != nil {
		f.storeStarted <- struct{}{}
		<-f.allowStore
	}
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
	registerGenerationRoutes(mux, generations.NewService(repository), &generationObjectServiceFixture{}, testLogger{})
	leaseToken := acquireTestPublicationLease(t, mux)

	begin := httptest.NewRecorder()
	beginRequest := httptest.NewRequest(http.MethodPost, "/private/v1/generations", bytes.NewBufferString(`{"id":"generation-1","fingerprint":"fingerprint-1","expectedPhotos":1,"scopePath":".","status":"published"}`))
	beginRequest.Header.Set("Content-Type", "application/json")
	setTestPublicationLease(beginRequest, leaseToken)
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
	setTestPublicationLease(photoRequest, leaseToken)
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
	setTestPublicationLease(albumRequest, leaseToken)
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
	setTestPublicationLease(publishRequest, leaseToken)
	mux.ServeHTTP(publish, publishRequest)
	if publish.Code != http.StatusOK {
		t.Fatalf("publish status = %d, want 200", publish.Code)
	}
	if repository.settings.FeaturedTitle != "Selected" || len(repository.settings.FeaturedPhotos) != 1 || repository.settings.FeaturedPhotos[0] != "photo-1" {
		t.Fatalf("published settings = %#v, want forwarded settings", repository.settings)
	}

	fail := httptest.NewRecorder()
	failRequest := httptest.NewRequest(http.MethodPost, "/private/v1/generations/generation-1/fail", bytes.NewBufferString(`{"error":"thumbnail failed"}`))
	failRequest.Header.Set("Content-Type", "application/json")
	setTestPublicationLease(failRequest, leaseToken)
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
	registerGenerationRoutes(mux, generations.NewService(repository), &generationObjectServiceFixture{}, testLogger{})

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

func TestCatalogManifestRouteReturnsCompactSnapshot(t *testing.T) {
	repository := &generationRepositoryFixture{manifest: models.CatalogManifest{
		Revision: 7,
		Photos: []models.CatalogManifestEntry{{
			SourcePath:       "Travel/photo.jpg",
			OriginalKey:      "library/Travel/photo.jpg",
			ThumbnailKey:     "thumbnails/v1/photo.webp",
			Fingerprint:      "fingerprint",
			ThumbnailVersion: "sharp-webp-v1",
		}},
	}}
	mux := http.NewServeMux()
	registerGenerationRoutes(mux, generations.NewService(repository), &generationObjectServiceFixture{}, testLogger{})

	request := httptest.NewRequest(http.MethodGet, "/private/v1/catalog/manifest", nil)
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("manifest status = %d, want 200", response.Code)
	}
	var payload struct {
		Revision int64 `json:"revision"`
		Photos   []struct {
			SourcePath       string `json:"sourcePath"`
			OriginalKey      string `json:"originalKey"`
			ThumbnailKey     string `json:"thumbnailKey"`
			Fingerprint      string `json:"fingerprint"`
			ThumbnailVersion string `json:"thumbnailVersion"`
		} `json:"photos"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("manifest response = %q: %v", response.Body.String(), err)
	}
	if payload.Revision != 7 || len(payload.Photos) != 1 || payload.Photos[0].SourcePath != "Travel/photo.jpg" {
		t.Fatalf("manifest payload = %#v, want revision and compact photo", payload)
	}
	if payload.Photos[0].OriginalKey != "library/Travel/photo.jpg" || payload.Photos[0].Fingerprint != "fingerprint" {
		t.Fatalf("manifest entry = %#v, want object fingerprint fields", payload.Photos[0])
	}
}

func TestDeltaGenerationRejectsStaleRevisionBeforeWrites(t *testing.T) {
	repository := &generationRepositoryFixture{}
	mux := http.NewServeMux()
	registerGenerationRoutes(mux, generations.NewService(repository), &generationObjectServiceFixture{}, testLogger{})
	leaseToken := acquireTestPublicationLease(t, mux)

	request := httptest.NewRequest(http.MethodPost, "/private/v1/generations", bytes.NewBufferString(`{"id":"delta-1","fingerprint":"fingerprint-1","expectedPhotos":0,"mode":"append","expectedCatalogRevision":999,"expectedDeletions":0}`))
	request.Header.Set("Content-Type", "application/json")
	setTestPublicationLease(request, leaseToken)
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	if response.Code != http.StatusConflict {
		t.Fatalf("stale delta status = %d, want 409", response.Code)
	}
	if repository.begin.ID != "" {
		t.Fatalf("stale delta was accepted as %#v", repository.begin)
	}
}

func TestDeltaGenerationStagesDeletionAndReturnsRevision(t *testing.T) {
	repository := &generationRepositoryFixture{manifest: models.CatalogManifest{Revision: 1}}
	mux := http.NewServeMux()
	registerGenerationRoutes(mux, generations.NewService(repository), &generationObjectServiceFixture{}, testLogger{})
	leaseToken := acquireTestPublicationLease(t, mux)

	begin := httptest.NewRecorder()
	beginRequest := httptest.NewRequest(http.MethodPost, "/private/v1/generations", bytes.NewBufferString(`{"id":"delta-1","fingerprint":"fingerprint-1","expectedPhotos":0,"mode":"delta","expectedCatalogRevision":1,"expectedDeletions":1}`))
	beginRequest.Header.Set("Content-Type", "application/json")
	setTestPublicationLease(beginRequest, leaseToken)
	mux.ServeHTTP(begin, beginRequest)
	if begin.Code != http.StatusAccepted {
		t.Fatalf("delta begin status = %d, want 202", begin.Code)
	}

	deletion := httptest.NewRecorder()
	deletionRequest := httptest.NewRequest(http.MethodPost, "/private/v1/generations/delta-1/deletions", bytes.NewBufferString(`{"sourcePath":"Travel/old.jpg"}`))
	deletionRequest.Header.Set("Content-Type", "application/json")
	setTestPublicationLease(deletionRequest, leaseToken)
	mux.ServeHTTP(deletion, deletionRequest)
	if deletion.Code != http.StatusNoContent {
		t.Fatalf("deletion stage status = %d, want 204", deletion.Code)
	}

	publish := httptest.NewRecorder()
	publishRequest := httptest.NewRequest(http.MethodPost, "/private/v1/generations/delta-1/publish", bytes.NewBufferString(`{}`))
	publishRequest.Header.Set("Content-Type", "application/json")
	setTestPublicationLease(publishRequest, leaseToken)
	mux.ServeHTTP(publish, publishRequest)
	if publish.Code != http.StatusOK {
		t.Fatalf("delta publish status = %d, want 200", publish.Code)
	}
	var payload struct {
		Revision int64 `json:"revision"`
	}
	if err := json.Unmarshal(publish.Body.Bytes(), &payload); err != nil {
		t.Fatalf("delta publish response = %q: %v", publish.Body.String(), err)
	}
	if payload.Revision != 2 {
		t.Fatalf("published revision = %d, want 2", payload.Revision)
	}
}

func TestGenerationObjectRoutesUseSeekableBodiesAndValidateUploads(t *testing.T) {
	repository := &generationRepositoryFixture{}
	service := &generationObjectServiceFixture{mediaServiceFixture: mediaServiceFixture{body: []byte("stored")}}
	mux := http.NewServeMux()
	registerGenerationRoutes(mux, generations.NewService(repository), service, testLogger{})
	leaseToken := acquireTestPublicationLease(t, mux)

	contents := []byte("original bytes")
	request := httptest.NewRequest(http.MethodPut, "/private/v1/originals/library/photo.jpg", bytes.NewReader(contents))
	request.Header.Set("Content-Type", "image/jpeg; charset=binary")
	setTestPublicationLease(request, leaseToken)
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
	setTestPublicationLease(thumbnailRequest, leaseToken)
	mux.ServeHTTP(thumbnail, thumbnailRequest)
	if thumbnail.Code != http.StatusCreated || service.storedContentType != "image/webp" {
		t.Fatalf("thumbnail response = %d, stored type = %q", thumbnail.Code, service.storedContentType)
	}

	invalidType := httptest.NewRecorder()
	invalidTypeRequest := httptest.NewRequest(http.MethodPut, "/private/v1/originals/library/text.txt", bytes.NewBufferString("not an image"))
	invalidTypeRequest.Header.Set("Content-Type", "text/plain")
	setTestPublicationLease(invalidTypeRequest, leaseToken)
	mux.ServeHTTP(invalidType, invalidTypeRequest)
	if invalidType.Code != http.StatusBadRequest {
		t.Fatalf("invalid content type status = %d, want 400", invalidType.Code)
	}

	invalidLength := httptest.NewRecorder()
	invalidLengthRequest := httptest.NewRequest(http.MethodPut, "/private/v1/originals/library/short.jpg", bytes.NewBufferString("short"))
	invalidLengthRequest.Header.Set("Content-Type", "image/jpeg")
	setTestPublicationLease(invalidLengthRequest, leaseToken)
	invalidLengthRequest.ContentLength++
	mux.ServeHTTP(invalidLength, invalidLengthRequest)
	if invalidLength.Code != http.StatusBadRequest {
		t.Fatalf("invalid length status = %d, want 400", invalidLength.Code)
	}

	deleteResponse := httptest.NewRecorder()
	deleteRequest := httptest.NewRequest(http.MethodDelete, "/private/v1/originals/library/photo.jpg", nil)
	setTestPublicationLease(deleteRequest, leaseToken)
	mux.ServeHTTP(deleteResponse, deleteRequest)
	if deleteResponse.Code != http.StatusNoContent || service.deletedKey != "library/photo.jpg" {
		t.Fatalf("delete response = %d, deleted key = %q", deleteResponse.Code, service.deletedKey)
	}
}

func TestGenerationRoutesRejectIncompletePayloads(t *testing.T) {
	repository := &generationRepositoryFixture{}
	mux := http.NewServeMux()
	registerGenerationRoutes(mux, generations.NewService(repository), &generationObjectServiceFixture{}, testLogger{})
	leaseToken := acquireTestPublicationLease(t, mux)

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
			setTestPublicationLease(request, leaseToken)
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
	registerGenerationRoutes(mux, generations.NewService(repository), &generationObjectServiceFixture{}, testLogger{})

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
