package interfaces

import (
	"context"
	"io"

	"photo-portfolio/auth/internal/core/models"
)

type PhotoService interface {
	Upload(ctx context.Context, album, filename string, body io.Reader, size int64, contentType string) (models.Photo, error)
	Store(ctx context.Context, key string, body io.Reader, size int64, contentType string) (models.Photo, error)
	Stat(ctx context.Context, key string) (BlobInfo, error)
	Open(ctx context.Context, key string) (Blob, error)
	Delete(ctx context.Context, key string) error
}
