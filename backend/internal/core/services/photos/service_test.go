package photos

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"strings"
	"testing"

	"photo-portfolio/auth/internal/core/interfaces"
)

type memoryBlobStore struct {
	objects map[string][]byte
	types   map[string]string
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
	delete(m.objects, bucket+"/"+key)
	return nil
}

func TestUploadStoresSanitizedPhoto(t *testing.T) {
	store := newMemoryBlobStore()
	service := NewService(store, "photos", slog.New(slog.NewTextHandler(io.Discard, nil)))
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
	service := NewService(newMemoryBlobStore(), "photos", slog.New(slog.NewTextHandler(io.Discard, nil)))

	_, err := service.Upload(context.Background(), "album", "notes.txt", strings.NewReader("hello"), 5, "text/plain")
	if err == nil || !strings.Contains(err.Error(), ErrInvalidPhoto.Error()) {
		t.Fatalf("Upload() error = %v, want ErrInvalidPhoto", err)
	}
}

func TestStoreUsesDeterministicKey(t *testing.T) {
	store := newMemoryBlobStore()
	service := NewService(store, "photos", slog.New(slog.NewTextHandler(io.Discard, nil)))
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
