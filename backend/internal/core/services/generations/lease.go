package generations

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strings"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

// AcquireLease grants the caller exclusive publication rights for LeaseTTL.
// It fails with models.ErrPublicationLeaseHeld while another lease is live.
func (s *Service) AcquireLease(ctx context.Context) (models.PublicationLease, error) {
	tokenBytes := make([]byte, 32)
	if _, err := rand.Read(tokenBytes); err != nil {
		return models.PublicationLease{}, fmt.Errorf("%w: %w", ErrLeaseToken, err)
	}
	return s.repository.AcquirePublicationLease(ctx, hex.EncodeToString(tokenBytes), LeaseTTL)
}

func (s *Service) RenewLease(ctx context.Context, token string) (models.PublicationLease, error) {
	return s.repository.RenewPublicationLease(ctx, strings.TrimSpace(token), LeaseTTL)
}

func (s *Service) ReleaseLease(ctx context.Context, token string) error {
	return s.repository.ReleasePublicationLease(ctx, strings.TrimSpace(token))
}

// LockMutation verifies token is the live lease and blocks lease expiry or
// takeover until the returned guard is released. Every catalog or media
// mutation must run while holding the guard.
func (s *Service) LockMutation(ctx context.Context, token string) (interfaces.PublicationMutationGuard, error) {
	token = strings.TrimSpace(token)
	if token == "" {
		return nil, models.ErrPublicationLeaseLost
	}
	return s.repository.LockPublicationMutation(ctx, token)
}
