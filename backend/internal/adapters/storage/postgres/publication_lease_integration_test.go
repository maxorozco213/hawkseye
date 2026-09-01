package postgres

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"testing"
	"time"

	"photo-portfolio/auth/internal/core/models"
)

func TestPublicationLeaseAllowsOneWriterAndExpiredTakeover(t *testing.T) {
	databaseURL := os.Getenv("POSTGRES_TEST_URL")
	if databaseURL == "" {
		t.Skip("POSTGRES_TEST_URL is not set")
	}
	ctx := context.Background()
	repository, err := New(ctx, databaseURL, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("open repository: %v", err)
	}
	clearLease := func() {
		if _, err := repository.db.ExecContext(ctx, "DELETE FROM publication_leases WHERE lease_name = $1", publicationLeaseName); err != nil {
			t.Errorf("clear publication lease: %v", err)
		}
	}
	clearLease()
	t.Cleanup(func() {
		clearLease()
		if err := repository.Close(ctx); err != nil {
			t.Errorf("close repository: %v", err)
		}
	})

	type result struct {
		token string
		err   error
	}
	start := make(chan struct{})
	results := make(chan result, 2)
	for _, token := range []string{"publisher-a", "publisher-b"} {
		go func() {
			<-start
			_, err := repository.AcquirePublicationLease(ctx, token, time.Minute)
			results <- result{token: token, err: err}
		}()
	}
	close(start)

	var owner string
	conflicts := 0
	for range 2 {
		result := <-results
		if result.err == nil {
			owner = result.token
			continue
		}
		if errors.Is(result.err, models.ErrPublicationLeaseHeld) {
			conflicts++
			continue
		}
		t.Fatalf("acquire publication lease: %v", result.err)
	}
	if owner == "" || conflicts != 1 {
		t.Fatalf("lease race owner = %q, conflicts = %d, want one of each", owner, conflicts)
	}
	if err := repository.ValidatePublicationLease(ctx, owner); err != nil {
		t.Fatalf("validate winning lease: %v", err)
	}
	if _, err := repository.RenewPublicationLease(ctx, owner, time.Minute); err != nil {
		t.Fatalf("renew winning lease: %v", err)
	}
	if _, err := repository.db.ExecContext(ctx, `
		UPDATE publication_leases SET expires_at = NOW() + INTERVAL '100 milliseconds'
		WHERE lease_name = $1
	`, publicationLeaseName); err != nil {
		t.Fatalf("shorten publication lease: %v", err)
	}
	guard, err := repository.LockPublicationMutation(ctx, owner)
	if err != nil {
		t.Fatalf("lock publication mutation: %v", err)
	}
	time.Sleep(150 * time.Millisecond)
	if _, err := repository.AcquirePublicationLease(ctx, "publisher-during-mutation", time.Minute); !errors.Is(err, models.ErrPublicationLeaseHeld) {
		t.Fatalf("in-flight takeover = %v, want held lease", err)
	}
	if err := guard.Release(); err != nil {
		t.Fatalf("release publication mutation lock: %v", err)
	}
	lease, err := repository.AcquirePublicationLease(ctx, "publisher-after-crash", time.Minute)
	if err != nil {
		t.Fatalf("acquire expired publication lease: %v", err)
	}
	if lease.Token != "publisher-after-crash" {
		t.Fatalf("replacement lease token = %q", lease.Token)
	}
	if err := repository.ValidatePublicationLease(ctx, owner); !errors.Is(err, models.ErrPublicationLeaseLost) {
		t.Fatalf("old owner validation = %v, want lost lease", err)
	}
	if err := repository.ReleasePublicationLease(ctx, lease.Token); err != nil {
		t.Fatalf("release replacement lease: %v", err)
	}
}
