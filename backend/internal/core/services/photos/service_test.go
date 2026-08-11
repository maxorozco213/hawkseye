package photos

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"strings"
	"testing"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

type memoryBlobStore struct {
	objects   map[string][]byte
	types     map[string]string
	deleteErr error
}

type memoryCatalog struct {
	index models.PhotoIndex
}

func (m *memoryCatalog) IndexPhotos(_ context.Context, index models.PhotoIndex) error {
	m.index = index
	return nil
}

func (m *memoryCatalog) ListPhotos(context.Context) ([]models.CatalogPhoto, error) {
	return m.index.Photos, nil
}

func newMemoryBlobStore() *memoryBlobStore {
	return &memoryBlobStore{objects: make(map[string][]byte), types: make(map[string]string)}
}

func (m *memoryBlobStore) Health(context.Context) error { return nil }

func (m *memoryBlobStore) PutObject(_ context.Context, bucket, key string, body io.Reader, _ int64, contentType string) error {
	data, err := io.ReadAll(body)
	if err != nil {
		return err
	}
	m.objects[bucket+"/"+key] = data
	m.types[bucket+"/"+key] = contentType
	return nil
}

func (m *memoryBlobStore) HeadObject(_ context.Context, bucket, key string) (interfaces.BlobInfo, error) {
	data := m.objects[bucket+"/"+key]
	return interfaces.BlobInfo{
		ContentType:   m.types[bucket+"/"+key],
		ContentLength: int64(len(data)),
	}, nil
}

func (m *memoryBlobStore) GetObject(_ context.Context, bucket, key string) (interfaces.Blob, error) {
	data := m.objects[bucket+"/"+key]
	return interfaces.Blob{
		Body:          io.NopCloser(bytes.NewReader(data)),
		ContentType:   m.types[bucket+"/"+key],
		ContentLength: int64(len(data)),
	}, nil
}

func (m *memoryBlobStore) DeleteObject(_ context.Context, bucket, key string) error {
	if m.deleteErr != nil {
		return m.deleteErr
	}
	delete(m.objects, bucket+"/"+key)
	delete(m.types, bucket+"/"+key)
	return nil
}

func TestUploadStoresSanitizedPhoto(t *testing.T) {
	store := newMemoryBlobStore()
	service := NewService(store, &memoryCatalog{}, "photos", slog.New(slog.NewTextHandler(io.Discard, nil)))
	body := []byte("image bytes")

	photo, err := service.Upload(context.Background(), " Summer Trip ", "../my photo.PNG", bytes.NewReader(body), int64(len(body)), "image/png")
	if err != nil {
		t.Fatalf("Upload() error = %v", err)
	}
	if !strings.HasPrefix(photo.Key, "Summer-Trip/") || !strings.HasSuffix(photo.Key, "-my-photo.PNG") {
		t.Fatalf("Upload() key = %q, want sanitized album and filename", photo.Key)
	}
	if got := store.objects["photos/"+photo.Key]; !bytes.Equal(got, body) {
		t.Fatalf("stored body = %q, want %q", got, body)
	}
}

func TestUploadRejectsNonImage(t *testing.T) {
	service := NewService(newMemoryBlobStore(), &memoryCatalog{}, "photos", slog.New(slog.NewTextHandler(io.Discard, nil)))

	_, err := service.Upload(context.Background(), "album", "notes.txt", strings.NewReader("hello"), 5, "text/plain")
	if err == nil || !strings.Contains(err.Error(), ErrInvalidPhoto.Error()) {
		t.Fatalf("Upload() error = %v, want ErrInvalidPhoto", err)
	}
}

func TestStoreUsesDeterministicKey(t *testing.T) {
	store := newMemoryBlobStore()
	service := NewService(store, &memoryCatalog{}, "photos", slog.New(slog.NewTextHandler(io.Discard, nil)))
	body := []byte("image bytes")

	photo, err := service.Store(context.Background(), "library/trip/photo.jpg", bytes.NewReader(body), int64(len(body)), "image/jpeg")
	if err != nil {
		t.Fatalf("Store() error = %v", err)
	}
	if photo.Key != "library/trip/photo.jpg" {
		t.Fatalf("Store() key = %q, want deterministic library key", photo.Key)
	}
	if got := store.objects["photos/library/trip/photo.jpg"]; !bytes.Equal(got, body) {
		t.Fatalf("stored body = %q, want %q", got, body)
	}
}

func TestCatalogIndexAndList(t *testing.T) {
	catalog := &memoryCatalog{}
	service := NewService(newMemoryBlobStore(), catalog, "photos", slog.New(slog.NewTextHandler(io.Discard, nil)))
	want := models.CatalogPhoto{Key: "library/photo.jpg", Title: "Photo"}

	removedKeys, err := service.Index(context.Background(), models.PhotoIndex{Photos: []models.CatalogPhoto{want}})
	if err != nil {
		t.Fatalf("Index() error = %v", err)
	}
	if len(removedKeys) != 0 {
		t.Fatalf("Index() removed keys = %#v", removedKeys)
	}
	got, err := service.List(context.Background())
	if err != nil {
		t.Fatalf("List() error = %v", err)
	}
	if len(got) != 1 || got[0].Key != want.Key {
		t.Fatalf("List() = %#v, want key %q", got, want.Key)
	}
}

func TestCatalogIndexDeletesRemovedOriginal(t *testing.T) {
	store := newMemoryBlobStore()
	store.objects["photos/library/removed.jpg"] = []byte("image")
	catalog := &memoryCatalog{index: models.PhotoIndex{Photos: []models.CatalogPhoto{{Key: "library/removed.jpg"}}}}
	service := NewService(store, catalog, "photos", slog.New(slog.NewTextHandler(io.Discard, nil)))

	removedKeys, err := service.Index(context.Background(), models.PhotoIndex{})
	if err != nil {
		t.Fatalf("Index() error = %v", err)
	}
	if len(removedKeys) != 1 || removedKeys[0] != "library/removed.jpg" {
		t.Fatalf("Index() removed keys = %#v", removedKeys)
	}
	if _, exists := store.objects["photos/library/removed.jpg"]; exists {
		t.Fatal("Index() left removed original in blob storage")
	}
	if len(catalog.index.Photos) != 0 {
		t.Fatalf("Index() catalog = %#v, want empty catalog", catalog.index.Photos)
	}
}

func TestCatalogIndexKeepsCatalogWhenOriginalDeletionFails(t *testing.T) {
	store := newMemoryBlobStore()
	store.deleteErr = errors.New("storage unavailable")
	existing := models.CatalogPhoto{Key: "library/removed.jpg"}
	catalog := &memoryCatalog{index: models.PhotoIndex{Photos: []models.CatalogPhoto{existing}}}
	service := NewService(store, catalog, "photos", slog.New(slog.NewTextHandler(io.Discard, nil)))

	if _, err := service.Index(context.Background(), models.PhotoIndex{}); err == nil {
		t.Fatal("Index() error = nil, want storage deletion error")
	}
	if len(catalog.index.Photos) != 1 || catalog.index.Photos[0].Key != existing.Key {
		t.Fatalf("Index() catalog = %#v, want existing photo retained for retry", catalog.index.Photos)
	}
}
