package postgres

import (
	"context"
	"io"
	"log/slog"
	"os"
	"testing"
)

func TestScopedCatalogQueriesAgainstPostgres(t *testing.T) {
	databaseURL := os.Getenv("POSTGRES_TEST_URL")
	if databaseURL == "" {
		t.Skip("POSTGRES_TEST_URL is not set")
	}
	ctx := context.Background()
	repository, err := New(ctx, databaseURL, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("open repository: %v", err)
	}
	cleanup := func() error {
		_, err := repository.db.ExecContext(ctx, `
			DELETE FROM photos WHERE generation_id = 'scope-review-test';
			DELETE FROM albums WHERE path IN ('scope-review-clients', 'scope-review-private');
		`)
		return err
	}
	if err := cleanup(); err != nil {
		t.Fatalf("clear prior scoped catalog fixture: %v", err)
	}
	var originalFeatured []byte
	if err := repository.db.QueryRowContext(ctx, "SELECT value FROM site_settings WHERE name = 'featured'").Scan(&originalFeatured); err != nil {
		t.Fatalf("load original featured settings: %v", err)
	}
	t.Cleanup(func() {
		if err := cleanup(); err != nil {
			t.Errorf("clean scoped catalog fixture: %v", err)
		}
		if _, err := repository.db.ExecContext(ctx, "UPDATE site_settings SET value = $1 WHERE name = 'featured'", originalFeatured); err != nil {
			t.Errorf("restore featured settings: %v", err)
		}
		if err := repository.Close(ctx); err != nil {
			t.Errorf("close repository: %v", err)
		}
	})

	if _, err := repository.db.ExecContext(ctx, `
		INSERT INTO albums (slug, path, title, depth, source) VALUES
			('scope-review-clients', 'scope-review-clients', 'Clients', 0, 'filesystem'),
			('scope-review-private', 'scope-review-private', 'Private', 0, 'filesystem');
		INSERT INTO albums (parent_id, slug, path, title, depth, source)
		SELECT id, 'smith', 'scope-review-clients/smith', 'Smith', 1, 'filesystem' FROM albums WHERE path = 'scope-review-clients';
		INSERT INTO photos (
			storage_key, source_path, filesystem_album_path, original_key, thumbnail_key,
			source_fingerprint, generation_id, thumbnail_version, photo_id, title,
			alt_text, content_type, byte_size, metadata
		) VALUES
			('scope-review-one.jpg', 'Clients/Smith/one.jpg', 'scope-review-clients/smith', 'scope-review-one.jpg', 'scope-review-one.webp', 'one', 'scope-review-test', 'v1', 'scope-review-one', 'First client', '', 'image/jpeg', 1, '{}'),
			('scope-review-private.jpg', 'Private/private.jpg', 'scope-review-private', 'scope-review-private.jpg', 'scope-review-private.webp', 'private', 'scope-review-test', 'v1', 'scope-review-private', 'Private', '', 'image/jpeg', 1, '{}'),
			('scope-review-two.jpg', 'Clients/Smith/two.jpg', 'scope-review-clients/smith', 'scope-review-two.jpg', 'scope-review-two.webp', 'two', 'scope-review-test', 'v1', 'scope-review-two', 'Second client', '', 'image/jpeg', 1, '{}');
		UPDATE albums SET cover_key = 'scope-review-one.webp' WHERE path = 'scope-review-clients/smith';
		UPDATE site_settings SET value = '{"title":"Featured","subtitle":"","photos":["Clients/Smith/two.jpg","Clients/Smith/one.jpg"]}'::jsonb
		WHERE name = 'featured';
	`); err != nil {
		t.Fatalf("seed scoped catalog: %v", err)
	}

	albums, err := repository.ListScopedAlbums(ctx, []string{"scope-review-clients/smith"})
	if err != nil {
		t.Fatalf("list scoped albums: %v", err)
	}
	if len(albums) != 2 || albums[0].Path != "scope-review-clients" || albums[0].PhotoCount != 0 || albums[0].CoverKey != "" || albums[1].Path != "scope-review-clients/smith" || albums[1].PhotoCount != 2 || albums[1].CoverKey != "scope-review-one.webp" {
		t.Fatalf("scoped albums = %#v", albums)
	}

	photos, err := repository.ListScopedPhotosPage(ctx, []string{"scope-review-clients/smith"}, 2, 1)
	if err != nil {
		t.Fatalf("list scoped page: %v", err)
	}
	if len(photos) != 1 || photos[0].FilesystemAlbumPath != "scope-review-clients/smith" {
		t.Fatalf("scoped page = %#v", photos)
	}

	results, err := repository.SearchScopedPhotosPage(ctx, []string{"scope-review-clients/smith"}, "Private", 10, 0)
	if err != nil {
		t.Fatalf("search scoped photos: %v", err)
	}
	if len(results) != 0 {
		t.Fatalf("private search results = %#v, want none", results)
	}

	featured, err := repository.ListFeaturedPhotos(ctx)
	if err != nil {
		t.Fatalf("list featured photos: %v", err)
	}
	if len(featured) != 2 || featured[0].PhotoID != "scope-review-two" || featured[1].PhotoID != "scope-review-one" {
		t.Fatalf("featured photos = %#v, want configured order without unrelated rows", featured)
	}
}
