// Package media resolves public media URLs to stored blob keys, enforcing
// the viewer's album permissions.
package media

import (
	"context"
	"path"
	"strings"

	"photo-portfolio/auth/internal/core/models"
	"photo-portfolio/auth/internal/core/services/access"
)

const (
	KindOriginal  = "original"
	KindThumbnail = "thumbnail"
)

// Catalog is the catalog query media resolution needs.
type Catalog interface {
	LookupMedia(ctx context.Context, kind, key string) (models.Media, error)
}

type Service struct {
	catalog Catalog
}

func NewService(catalog Catalog) *Service {
	return &Service{catalog: catalog}
}

// Object is a resolved media file.
type Object struct {
	Media models.Media
	// Key is the blob store key holding the requested variant.
	Key string
}

// Resolve finds the blob for a media key of the given kind. It returns
// models.ErrNotFound when the key is invalid, unknown, has no stored
// variant, or is hidden from the viewer; other errors come from the catalog.
func (s *Service) Resolve(ctx context.Context, kind, rawKey string) (Object, error) {
	key, ok := cleanKey(rawKey)
	if !ok {
		return Object{}, models.ErrNotFound
	}
	media, err := s.catalog.LookupMedia(ctx, kind, key)
	if err != nil {
		return Object{}, err
	}
	if principal, scoped := access.ScopedFromContext(ctx); scoped && !principal.PermitsMedia(media) {
		return Object{}, models.ErrNotFound
	}
	objectKey := media.OriginalKey
	if kind == KindThumbnail {
		objectKey = media.ThumbnailKey
	}
	if objectKey == "" {
		return Object{}, models.ErrNotFound
	}
	return Object{Media: media, Key: objectKey}, nil
}

func cleanKey(value string) (string, bool) {
	value = strings.TrimSpace(value)
	if value == "" || strings.Contains(value, "\\") {
		return "", false
	}
	for _, part := range strings.Split(value, "/") {
		if part == ".." || part == "." || part == "" {
			return "", false
		}
	}
	cleaned := strings.TrimPrefix(path.Clean("/"+value), "/")
	if cleaned == "" || cleaned == "." || strings.HasPrefix(cleaned, "../") || cleaned == ".." || strings.Contains(cleaned, "/../") {
		return "", false
	}
	return cleaned, true
}
