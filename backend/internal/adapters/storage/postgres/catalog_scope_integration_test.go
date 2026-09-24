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
		SELECT id, 'smith', 'scope-review-clients/smith', 'Smith', 1, 'filesystem' FROM albums WHERE path = 'scope-review-clients'
		UNION ALL
		SELECT id, 'jones', 'scope-review-clients/jones', 'Jones', 1, 'filesystem' FROM albums WHERE path = 'scope-review-clients';
		INSERT INTO albums (parent_id, slug, path, title, depth, source)
		SELECT id, 'nested', 'scope-review-clients/smith/nested', 'Nested', 2, 'filesystem' FROM albums WHERE path = 'scope-review-clients/smith';
		INSERT INTO photos (
			storage_key, source_path, filesystem_album_path, original_key, thumbnail_key,
			source_fingerprint, generation_id, thumbnail_version, photo_id, title,
			alt_text, content_type, byte_size, metadata
		) VALUES
			('scope-review-one.jpg', 'Clients/Smith/one.jpg', 'scope-review-clients/smith', 'scope-review-one.jpg', 'scope-review-one.webp', 'one', 'scope-review-test', 'v1', 'scope-review-one', 'First client', '', 'image/jpeg', 1, '{}'),
			('scope-review-nested.jpg', 'Clients/Smith/Nested/two.jpg', 'scope-review-clients/smith/nested', 'scope-review-nested.jpg', 'scope-review-nested.webp', 'nested', 'scope-review-test', 'v1', 'scope-review-nested', 'Nested client', '', 'image/jpeg', 1, '{}'),
			('scope-review-jones.jpg', 'Clients/Jones/private.jpg', 'scope-review-clients/jones', 'scope-review-jones.jpg', 'scope-review-jones.webp', 'jones', 'scope-review-test', 'v1', 'scope-review-jones', 'Jones private', '', 'image/jpeg', 1, '{}'),
			('scope-review-private.jpg', 'Private/private.jpg', 'scope-review-private', 'scope-review-private.jpg', 'scope-review-private.webp', 'private', 'scope-review-test', 'v1', 'scope-review-private', 'Private', '', 'image/jpeg', 1, '{}'),
			('scope-review-two.jpg', 'Clients/Smith/two.jpg', 'scope-review-clients/smith', 'scope-review-two.jpg', 'scope-review-two.webp', 'two', 'scope-review-test', 'v1', 'scope-review-two', 'Second client', '', 'image/jpeg', 1, '{}');
		INSERT INTO photo_albums (photo_id, album_id, position)
		SELECT photo.id, album.id, album.depth
		FROM photos photo
		JOIN albums album ON
			(photo.photo_id IN ('scope-review-one', 'scope-review-two') AND album.path IN ('scope-review-clients', 'scope-review-clients/smith')) OR
			(photo.photo_id = 'scope-review-nested' AND album.path IN ('scope-review-clients', 'scope-review-clients/smith', 'scope-review-clients/smith/nested')) OR
			(photo.photo_id = 'scope-review-jones' AND album.path IN ('scope-review-clients', 'scope-review-clients/jones')) OR
			(photo.photo_id = 'scope-review-private' AND album.path = 'scope-review-private');
		UPDATE albums SET cover_key = CASE path
			WHEN 'scope-review-clients' THEN 'scope-review-jones.webp'
			WHEN 'scope-review-clients/smith' THEN 'scope-review-nested.webp'
			WHEN 'scope-review-clients/smith/nested' THEN 'scope-review-nested.webp'
			WHEN 'scope-review-clients/jones' THEN 'scope-review-jones.webp'
			ELSE cover_key
		END;
		UPDATE site_settings SET value = '{"title":"Featured","subtitle":"","photos":["Clients/Smith/two.jpg","Clients/Smith/Nested/two.jpg","Clients/Smith/one.jpg","Clients/Smith/one.jpg","missing.jpg"]}'::jsonb
		WHERE name = 'featured';
        UPDATE photos SET captured_at = CASE photo_id
            WHEN 'scope-review-one' THEN '2026-01-01'::timestamptz
            WHEN 'scope-review-two' THEN '2025-01-01'::timestamptz
            ELSE NULL END,
            created_at = CASE photo_id
            WHEN 'scope-review-one' THEN '2024-01-01'::timestamptz
            WHEN 'scope-review-two' THEN '2024-02-01'::timestamptz
            WHEN 'scope-review-nested' THEN '2024-02-01'::timestamptz
            ELSE '2024-03-01'::timestamptz END
        WHERE generation_id = 'scope-review-test';
	`); err != nil {
		t.Fatalf("seed scoped catalog: %v", err)
	}

	albums, err := repository.ListScopedAlbums(ctx, []string{"scope-review-clients/smith"})
	if err != nil {
		t.Fatalf("list scoped albums: %v", err)
	}
	if len(albums) != 3 {
		t.Fatalf("scoped albums = %#v", albums)
	}
	if albums[0].Path != "scope-review-clients" || albums[0].PhotoCount != 3 || albums[0].CoverKey == "" || albums[0].CoverKey == "scope-review-jones.webp" || albums[0].Description != "" {
		t.Fatalf("scoped ancestor = %#v, want permitted aggregate without private metadata", albums[0])
	}
	if albums[1].Path != "scope-review-clients/smith" || albums[1].PhotoCount != 3 || albums[1].CoverKey != "scope-review-nested.webp" {
		t.Fatalf("scoped grant root = %#v, want propagated subtree metadata", albums[1])
	}
	if albums[2].Path != "scope-review-clients/smith/nested" || albums[2].PhotoCount != 1 || albums[2].CoverKey != "scope-review-nested.webp" {
		t.Fatalf("scoped descendant = %#v, want full metadata", albums[2])
	}

	photos, err := repository.ListScopedPhotosPage(ctx, []string{"scope-review-clients/smith"}, 10, 0)
	if err != nil {
		t.Fatalf("list scoped page: %v", err)
	}
	if len(photos) != 3 {
		t.Fatalf("scoped page = %#v, want grant-root and descendant photos", photos)
	}
	for _, photo := range photos {
		if photo.FilesystemAlbumPath != "scope-review-clients/smith" && photo.FilesystemAlbumPath != "scope-review-clients/smith/nested" {
			t.Fatalf("scoped page leaked sibling photo %#v", photo)
		}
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
	if len(featured) != 3 || featured[0].PhotoID != "scope-review-one" || featured[1].PhotoID != "scope-review-two" || featured[2].PhotoID != "scope-review-nested" {
		t.Fatalf("featured photos = %#v, want capture date order with undated photos last and no duplicates", featured)
	}
	recent, err := repository.ListRecentPhotos(ctx, []string{"scope-review-clients/smith"})
	if err != nil {
		t.Fatal(err)
	}
	if len(recent) != 3 || recent[0].PhotoID != "scope-review-one" || recent[1].PhotoID != "scope-review-two" || recent[2].PhotoID != "scope-review-nested" {
		t.Fatalf("recent photos = %#v, want capture date order with undated photos last", recent)
	}
	empty, err := repository.ListRecentPhotos(ctx, []string{})
	if err != nil || len(empty) != 0 {
		t.Fatalf("empty grants = %#v, %v", empty, err)
	}
	// Flood a permitted subtree to verify the database limit across albums.
	if _, err := repository.db.ExecContext(ctx, `
        INSERT INTO photos (storage_key, source_path, filesystem_album_path, original_key,
            thumbnail_key, generation_id, photo_id, title, captured_at)
        SELECT 'scope-review-bulk-' || n, 'ScopeReviewBulk/' || n || '.jpg',
            CASE WHEN n % 2 = 0 THEN 'scope-review-clients/smith' ELSE 'scope-review-clients/smith/nested' END,
            'scope-review-bulk-' || n, 'scope-review-bulk-' || n || '.webp',
            'scope-review-test', 'scope-review-bulk-' || n, 'Bulk',
            '2030-01-01'::timestamptz + n * interval '1 second'
        FROM generate_series(1, 105) n
    `); err != nil {
		t.Fatal(err)
	}
	recent, err = repository.ListRecentPhotos(ctx, []string{"scope-review-clients/smith"})
	if err != nil {
		t.Fatal(err)
	}
	if len(recent) != 100 || recent[0].PhotoID != "scope-review-bulk-105" || recent[99].PhotoID != "scope-review-bulk-6" {
		t.Fatalf("latest 100 = %#v", recent)
	}

}
