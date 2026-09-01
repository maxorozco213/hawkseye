package postgres

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

const (
	publicationLeaseName       = "photo-publication"
	publicationMutationLockKey = int64(0x70686f746f707562)
)

type postgresPublicationMutationGuard struct {
	tx       *sql.Tx
	released bool
}

func (guard *postgresPublicationMutationGuard) Release() error {
	if guard.released {
		return nil
	}
	guard.released = true
	if err := guard.tx.Rollback(); err != nil && err != sql.ErrTxDone {
		return fmt.Errorf("release publication mutation lock: %w", err)
	}
	return nil
}

func tryPublicationMutationLock(ctx context.Context, tx *sql.Tx) error {
	var locked bool
	if err := tx.QueryRowContext(ctx, "SELECT pg_try_advisory_xact_lock($1)", publicationMutationLockKey).Scan(&locked); err != nil {
		return fmt.Errorf("lock publication mutation: %w", err)
	}
	if !locked {
		return models.ErrPublicationLeaseHeld
	}
	return nil
}

func (r *Repository) AcquirePublicationLease(ctx context.Context, token string, ttl time.Duration) (models.PublicationLease, error) {
	if token == "" || ttl <= 0 {
		return models.PublicationLease{}, fmt.Errorf("invalid publication lease request")
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return models.PublicationLease{}, fmt.Errorf("begin publication lease acquisition: %w", err)
	}
	defer tx.Rollback()
	if err := tryPublicationMutationLock(ctx, tx); err != nil {
		return models.PublicationLease{}, err
	}
	var lease models.PublicationLease
	err = tx.QueryRowContext(ctx, `
		INSERT INTO publication_leases (lease_name, token, expires_at)
		VALUES ($1, $2, NOW() + ($3 * INTERVAL '1 second'))
		ON CONFLICT (lease_name) DO UPDATE SET
			token = EXCLUDED.token,
			expires_at = EXCLUDED.expires_at,
			updated_at = NOW()
		WHERE publication_leases.expires_at <= NOW()
		RETURNING token, expires_at
	`, publicationLeaseName, token, int64(ttl/time.Second)).Scan(&lease.Token, &lease.ExpiresAt)
	if err == sql.ErrNoRows {
		return models.PublicationLease{}, models.ErrPublicationLeaseHeld
	}
	if err != nil {
		return models.PublicationLease{}, fmt.Errorf("acquire publication lease: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return models.PublicationLease{}, fmt.Errorf("commit publication lease acquisition: %w", err)
	}
	return lease, nil
}

func (r *Repository) RenewPublicationLease(ctx context.Context, token string, ttl time.Duration) (models.PublicationLease, error) {
	var lease models.PublicationLease
	err := r.db.QueryRowContext(ctx, `
		UPDATE publication_leases
		SET expires_at = NOW() + ($3 * INTERVAL '1 second'), updated_at = NOW()
		WHERE lease_name = $1 AND token = $2 AND expires_at > NOW()
		RETURNING token, expires_at
	`, publicationLeaseName, token, int64(ttl/time.Second)).Scan(&lease.Token, &lease.ExpiresAt)
	if err == sql.ErrNoRows {
		return models.PublicationLease{}, models.ErrPublicationLeaseLost
	}
	if err != nil {
		return models.PublicationLease{}, fmt.Errorf("renew publication lease: %w", err)
	}
	return lease, nil
}

func (r *Repository) ValidatePublicationLease(ctx context.Context, token string) error {
	var valid bool
	if err := r.db.QueryRowContext(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM publication_leases
			WHERE lease_name = $1 AND token = $2 AND expires_at > NOW()
		)
	`, publicationLeaseName, token).Scan(&valid); err != nil {
		return fmt.Errorf("validate publication lease: %w", err)
	}
	if !valid {
		return models.ErrPublicationLeaseLost
	}
	return nil
}

func (r *Repository) ReleasePublicationLease(ctx context.Context, token string) error {
	result, err := r.db.ExecContext(ctx, `
		DELETE FROM publication_leases WHERE lease_name = $1 AND token = $2
	`, publicationLeaseName, token)
	if err != nil {
		return fmt.Errorf("release publication lease: %w", err)
	}
	removed, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("inspect publication lease release: %w", err)
	}
	if removed == 0 {
		return models.ErrPublicationLeaseLost
	}
	return nil
}

func (r *Repository) LockPublicationMutation(ctx context.Context, token string) (interfaces.PublicationMutationGuard, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	guardContext := context.WithoutCancel(ctx)
	tx, err := r.db.BeginTx(guardContext, nil)
	if err != nil {
		return nil, fmt.Errorf("begin publication mutation lock: %w", err)
	}
	releaseOnError := func(err error) (interfaces.PublicationMutationGuard, error) {
		_ = tx.Rollback()
		return nil, err
	}
	if err := tryPublicationMutationLock(guardContext, tx); err != nil {
		return releaseOnError(err)
	}
	var valid bool
	if err := tx.QueryRowContext(guardContext, `
		SELECT EXISTS (
			SELECT 1 FROM publication_leases
			WHERE lease_name = $1 AND token = $2 AND expires_at > NOW()
		)
	`, publicationLeaseName, token).Scan(&valid); err != nil {
		return releaseOnError(fmt.Errorf("validate locked publication lease: %w", err))
	}
	if !valid {
		return releaseOnError(models.ErrPublicationLeaseLost)
	}
	return &postgresPublicationMutationGuard{tx: tx}, nil
}
