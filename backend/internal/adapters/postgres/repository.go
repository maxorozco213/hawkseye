package postgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"

	"github.com/maximilian/photo-portfolio/auth/internal/interfaces"
)

type Repository struct {
	db     *sql.DB
	logger *slog.Logger
}

func New(ctx context.Context, dsn string, logger *slog.Logger) (*Repository, error) {
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		return nil, fmt.Errorf("open connection: %w", err)
	}

	db.SetMaxIdleConns(2)
	db.SetMaxOpenConns(4)
	db.SetConnMaxLifetime(30 * time.Minute)

	pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	if err := db.PingContext(pingCtx); err != nil {
		return nil, fmt.Errorf("ping database: %w", err)
	}

	return &Repository{db: db, logger: logger}, nil
}

func (r *Repository) Close(ctx context.Context) error {
	if r.db == nil {
		return nil
	}

	closeCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()

	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = r.db.Close()
	}()

	select {
	case <-done:
		return nil
	case <-closeCtx.Done():
		return closeCtx.Err()
	}
}

func (r *Repository) Health(ctx context.Context) error {
	if r.db == nil {
		return errors.New("database not connected")
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	return r.db.PingContext(ctx)
}

func (r *Repository) CreateUser(ctx context.Context, email, passwordHash string) (interfaces.User, error) {
	r.logger.Info("create user placeholder", "email", email)
	return interfaces.User{}, errors.New("create user not implemented")
}

func (r *Repository) FindByEmail(ctx context.Context, email string) (interfaces.User, string, error) {
	r.logger.Info("find user placeholder", "email", email)
	return interfaces.User{}, "", errors.New("find user not implemented")
}

func (r *Repository) FindByID(ctx context.Context, id string) (interfaces.User, error) {
	r.logger.Info("find user by id placeholder", "id", id)
	return interfaces.User{}, errors.New("find user by id not implemented")
}

type Noop struct {
	logger *slog.Logger
}

func NewNoop(logger *slog.Logger) *Noop {
	return &Noop{logger: logger}
}

func (n *Noop) Close(context.Context) error {
	return nil
}

func (n *Noop) Health(context.Context) error {
	return errors.New("database repository not configured")
}

func (n *Noop) CreateUser(context.Context, string, string) (interfaces.User, error) {
	return interfaces.User{}, errors.New("create user not available")
}

func (n *Noop) FindByEmail(context.Context, string) (interfaces.User, string, error) {
	return interfaces.User{}, "", errors.New("find user not available")
}

func (n *Noop) FindByID(context.Context, string) (interfaces.User, error) {
	return interfaces.User{}, errors.New("find user not available")
}
