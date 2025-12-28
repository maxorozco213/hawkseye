package interfaces

import (
	"context"
	users "photo-portfolio/auth/internal/core/models"
)

type UserRepository interface {
	Health(ctx context.Context) error
	CreateUser(ctx context.Context, email, passwordHash string) (users.User, error)
	FindByEmail(ctx context.Context, email string) (users.User, string, error)
	FindByID(ctx context.Context, id string) (users.User, error)
}
