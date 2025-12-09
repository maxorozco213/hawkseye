package token

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"log/slog"
	"sync"
)

type MemoryIssuer struct {
	logger *slog.Logger
	mu     sync.RWMutex
	claims map[string]string
}

func NewMemoryIssuer(logger *slog.Logger) *MemoryIssuer {
	return &MemoryIssuer{
		logger: logger,
		claims: make(map[string]string),
	}
}

func (m *MemoryIssuer) Health(context.Context) error {
	return nil
}

func (m *MemoryIssuer) IssueToken(ctx context.Context, userID string) (string, error) {
	select {
	case <-ctx.Done():
		return "", ctx.Err()
	default:
	}

	token := randomToken()

	m.mu.Lock()
	m.claims[token] = userID
	m.mu.Unlock()

	m.logger.Debug("issued in-memory token", "user_id", userID)
	return token, nil
}

func (m *MemoryIssuer) ValidateToken(ctx context.Context, token string) (string, error) {
	select {
	case <-ctx.Done():
		return "", ctx.Err()
	default:
	}

	m.mu.RLock()
	defer m.mu.RUnlock()
	userID, ok := m.claims[token]
	if !ok {
		return "", errors.New("token not found")
	}
	return userID, nil
}

func randomToken() string {
	var buf [32]byte
	_, _ = rand.Read(buf[:])
	return hex.EncodeToString(buf[:])
}
