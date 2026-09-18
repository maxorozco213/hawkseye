package interfaces

import (
	"context"
	"io"
)

type HealthChecker interface {
	Health(ctx context.Context) error
}

// ServiceHealthChecker adds named dependency results to a readiness response.
type ServiceHealthChecker interface {
	HealthChecks(ctx context.Context) map[string]error
}

type Blob struct {
	Body          io.ReadCloser
	ContentType   string
	ContentLength int64
}

type BlobInfo struct {
	ContentType   string
	ContentLength int64
}

type BlobStore interface {
	Health(ctx context.Context) error
	PutObject(ctx context.Context, bucket, key string, body io.Reader, size int64, contentType string) error
	HeadObject(ctx context.Context, bucket, key string) (BlobInfo, error)
	GetObject(ctx context.Context, bucket, key string) (Blob, error)
	DeleteObject(ctx context.Context, bucket, key string) error
}
