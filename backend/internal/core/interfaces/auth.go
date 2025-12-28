package interfaces

type AuthService interface {
	Health(ctx context.Context) error
	SignUp(ctx context.Context, email, password string) (User, error)
	Login(ctx context.Context, email, password string) (string, error)
	ValidateToken(ctx context.Context, token string) (User, error)
}

type TokenIssuer interface {
	Health(ctx context.Context) error
	IssueToken(ctx context.Context, userID string) (string, error)
	ValidateToken(ctx context.Context, token string) (string, error)
}