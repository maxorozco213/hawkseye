package interfaces

import (
	"context"
	"time"
)

type User struct {
	ID        string
	Email     string
	CreatedAt time.Time
}

type AuthService interface {
	Health(ctx context.Context) error
	SignUp(ctx context.Context, email, password string) (User, error)
	Login(ctx context.Context, email, password string) (string, error)
	ValidateToken(ctx context.Context, token string) (User, error)
}

type UserRepository interface {
	Health(ctx context.Context) error
	CreateUser(ctx context.Context, email, passwordHash string) (User, error)
	FindByEmail(ctx context.Context, email string) (User, string, error)
	FindByID(ctx context.Context, id string) (User, error)
}

type TokenIssuer interface {
	Health(ctx context.Context) error
	IssueToken(ctx context.Context, userID string) (string, error)
	ValidateToken(ctx context.Context, token string) (string, error)
}

type BlobStore interface {
	Health(ctx context.Context) error
	PutObject(ctx context.Context, bucket, key string, body []byte) error
	DeleteObject(ctx context.Context, bucket, key string) error
}
