package interfaces

import (
	"context"
	users "photo-portfolio/auth/internal/core/models"
)

type AuthService interface {
	Health(ctx context.Context) error
	SignUp(ctx context.Context, email, password string) (users.User, error)
	Login(ctx context.Context, email, password string) (string, error)
	ValidateToken(ctx context.Context, token string) (users.User, error)
}

type TokenIssuer interface {
	Health(ctx context.Context) error
	IssueToken(ctx context.Context, userID string) (string, error)
	ValidateToken(ctx context.Context, token string) (string, error)
}
