package interfaces

import (
	"context"
	"io"
)

type Blob struct {
	Body          io.ReadCloser
	ContentType   string
	ContentLength int64
}

type BlobStore interface {
	Health(ctx context.Context) error
	PutObject(ctx context.Context, bucket, key string, body io.Reader, size int64, contentType string) error
	GetObject(ctx context.Context, bucket, key string) (Blob, error)
	DeleteObject(ctx context.Context, bucket, key string) error
}
