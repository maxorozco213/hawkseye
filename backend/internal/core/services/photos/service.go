package photos

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"path"
	"regexp"
	"sort"
	"strings"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

var (
	ErrInvalidPhoto = errors.New("invalid photo")
	unsafeName      = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)
)

type Service struct {
	blobs   interfaces.BlobStore
	catalog interfaces.PhotoCatalog
	bucket  string
	logger  *slog.Logger
}

func NewService(blobs interfaces.BlobStore, catalog interfaces.PhotoCatalog, bucket string, logger *slog.Logger) *Service {
	return &Service{blobs: blobs, catalog: catalog, bucket: bucket, logger: logger}
}

func (s *Service) Upload(ctx context.Context, album, filename string, body io.Reader, size int64, contentType string) (models.Photo, error) {
	if size <= 0 {
		return models.Photo{}, fmt.Errorf("%w: file is empty", ErrInvalidPhoto)
	}
	if !strings.HasPrefix(contentType, "image/") {
		return models.Photo{}, fmt.Errorf("%w: unsupported content type %q", ErrInvalidPhoto, contentType)
	}

	filename = cleanSegment(path.Base(filename), "photo")
	album = cleanSegment(album, "uploads")
	id, err := randomID()
	if err != nil {
		return models.Photo{}, fmt.Errorf("generate photo id: %w", err)
	}
	key := path.Join(album, id+"-"+filename)
	return s.Store(ctx, key, body, size, contentType)
}

func (s *Service) Store(ctx context.Context, key string, body io.Reader, size int64, contentType string) (models.Photo, error) {
	key, err := normalizeKey(key)
	if err != nil {
		return models.Photo{}, err
	}
	if size <= 0 {
		return models.Photo{}, fmt.Errorf("%w: file is empty", ErrInvalidPhoto)
	}
	if !strings.HasPrefix(contentType, "image/") {
		return models.Photo{}, fmt.Errorf("%w: unsupported content type %q", ErrInvalidPhoto, contentType)
	}

	if err := s.blobs.PutObject(ctx, s.bucket, key, body, size, contentType); err != nil {
		return models.Photo{}, fmt.Errorf("store photo: %w", err)
	}

	s.logger.Info("stored photo", "bucket", s.bucket, "key", key, "size", size)
	return models.Photo{
		Key:         key,
		Filename:    path.Base(key),
		Size:        size,
		ContentType: contentType,
	}, nil
}

func (s *Service) Stat(ctx context.Context, key string) (interfaces.BlobInfo, error) {
	key, err := normalizeKey(key)
	if err != nil {
		return interfaces.BlobInfo{}, err
	}
	return s.blobs.HeadObject(ctx, s.bucket, key)
}

func (s *Service) Open(ctx context.Context, key string) (interfaces.Blob, error) {
	key, err := normalizeKey(key)
	if err != nil {
		return interfaces.Blob{}, err
	}
	return s.blobs.GetObject(ctx, s.bucket, key)
}

func (s *Service) Delete(ctx context.Context, key string) error {
	key, err := normalizeKey(key)
	if err != nil {
		return err
	}
	return s.blobs.DeleteObject(ctx, s.bucket, key)
}

func (s *Service) Index(ctx context.Context, index models.PhotoIndex) ([]string, error) {
	existingPhotos, err := s.catalog.ListPhotos(ctx)
	if err != nil {
		return nil, fmt.Errorf("list existing photo catalog: %w", err)
	}
	desiredKeys := make(map[string]struct{}, len(index.Photos))
	for _, photo := range index.Photos {
		desiredKeys[photo.Key] = struct{}{}
	}
	removedKeys := make([]string, 0)
	for _, photo := range existingPhotos {
		if _, retained := desiredKeys[photo.Key]; retained {
			continue
		}
		if err := s.blobs.DeleteObject(ctx, s.bucket, photo.Key); err != nil {
			return nil, fmt.Errorf("delete removed photo %s: %w", photo.Key, err)
		}
		s.logger.Info("deleted removed photo", "bucket", s.bucket, "key", photo.Key)
		removedKeys = append(removedKeys, photo.Key)
	}
	sort.Strings(removedKeys)

	if err := s.catalog.IndexPhotos(ctx, index); err != nil {
		return nil, fmt.Errorf("index photo catalog: %w", err)
	}
	return removedKeys, nil
}

func (s *Service) List(ctx context.Context) ([]models.CatalogPhoto, error) {
	photos, err := s.catalog.ListPhotos(ctx)
	if err != nil {
		return nil, fmt.Errorf("list photo catalog: %w", err)
	}
	return photos, nil
}

func normalizeKey(key string) (string, error) {
	key = strings.TrimPrefix(path.Clean("/"+key), "/")
	if key == "." || key == "" {
		return "", fmt.Errorf("%w: object key is required", ErrInvalidPhoto)
	}
	return key, nil
}

func cleanSegment(value, fallback string) string {
	value = strings.Trim(unsafeName.ReplaceAllString(strings.TrimSpace(value), "-"), ".-_")
	if value == "" {
		return fallback
	}
	if len(value) > 100 {
		return value[:100]
	}
	return value
}

func randomID() (string, error) {
	var value [12]byte
	if _, err := rand.Read(value[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(value[:]), nil
}
