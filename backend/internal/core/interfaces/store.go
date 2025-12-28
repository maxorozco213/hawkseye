package interfaces

import "context"

type BlobStore interface {
	Health(ctx context.Context) error
	PutObject(ctx context.Context, bucket, key string, body []byte) error
	DeleteObject(ctx context.Context, bucket, key string) error
}
