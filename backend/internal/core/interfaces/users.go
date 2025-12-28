package interfaces

type UserRepository interface {
	Health(ctx context.Context) error
	CreateUser(ctx context.Context, email, passwordHash string) (User, error)
	FindByEmail(ctx context.Context, email string) (User, string, error)
	FindByID(ctx context.Context, id string) (User, error)
}
