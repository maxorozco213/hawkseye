package auth

import (
	"context"
	"errors"
	"fmt"
	"log/slog"

	"github.com/maximilian/photo-portfolio/auth/internal/interfaces"
)

var ErrNotImplemented = errors.New("not implemented")

type Service struct {
	users  interfaces.UserRepository
	tokens interfaces.TokenIssuer
	blobs  interfaces.BlobStore
	logger *slog.Logger
}

func NewService(users interfaces.UserRepository, tokens interfaces.TokenIssuer, blobs interfaces.BlobStore, logger *slog.Logger) *Service {
	return &Service{
		users:  users,
		tokens: tokens,
		blobs:  blobs,
		logger: logger,
	}
}

func (s *Service) Health(ctx context.Context) error {
	if err := s.users.Health(ctx); err != nil {
		return fmt.Errorf("database: %w", err)
	}
	if err := s.tokens.Health(ctx); err != nil {
		return fmt.Errorf("token issuer: %w", err)
	}
	if err := s.blobs.Health(ctx); err != nil {
		return fmt.Errorf("object storage: %w", err)
	}
	return nil
}

func (s *Service) SignUp(ctx context.Context, email, password string) (interfaces.User, error) {
	s.logger.Info("sign-up invoked", "email", email)
	return interfaces.User{}, fmt.Errorf("%w: signup", ErrNotImplemented)
}

func (s *Service) Login(ctx context.Context, email, password string) (string, error) {
	s.logger.Info("login invoked", "email", email)
	return "", fmt.Errorf("%w: login", ErrNotImplemented)
}

func (s *Service) ValidateToken(ctx context.Context, token string) (interfaces.User, error) {
	s.logger.Info("validate token invoked")
	userID, err := s.tokens.ValidateToken(ctx, token)
	if err != nil {
		return interfaces.User{}, err
	}
	user, err := s.users.FindByID(ctx, userID)
	if err != nil {
		return interfaces.User{}, fmt.Errorf("fetch user by id: %w", err)
	}
	return user, fmt.Errorf("%w: enrich user response", ErrNotImplemented)
}

type Repository interface {
	interfaces.UserRepository
	Close(ctx context.Context) error
}
