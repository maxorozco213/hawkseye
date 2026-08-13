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
	defer repository.Close(ctx)

	if _, err := repository.db.ExecContext(ctx, `
		INSERT INTO albums (slug, path, title, depth, source) VALUES
			('clients', 'clients', 'Clients', 0, 'filesystem'),
			('private', 'private', 'Private', 0, 'filesystem');
		INSERT INTO albums (parent_id, slug, path, title, depth, source)
		SELECT id, 'smith', 'clients/smith', 'Smith', 1, 'filesystem' FROM albums WHERE path = 'clients';
		INSERT INTO photos (
			storage_key, source_path, filesystem_album_path, original_key, thumbnail_key,
			source_fingerprint, generation_id, thumbnail_version, photo_id, title,
			alt_text, content_type, byte_size, metadata
		) VALUES
			('one.jpg', 'Clients/Smith/one.jpg', 'clients/smith', 'one.jpg', 'one.webp', 'one', 'test', 'v1', 'one', 'First client', '', 'image/jpeg', 1, '{}'),
			('private.jpg', 'Private/private.jpg', 'private', 'private.jpg', 'private.webp', 'private', 'test', 'v1', 'private', 'Private', '', 'image/jpeg', 1, '{}'),
			('two.jpg', 'Clients/Smith/two.jpg', 'clients/smith', 'two.jpg', 'two.webp', 'two', 'test', 'v1', 'two', 'Second client', '', 'image/jpeg', 1, '{}');
		UPDATE albums SET cover_key = 'one.webp' WHERE path = 'clients/smith';
	`); err != nil {
		t.Fatalf("seed scoped catalog: %v", err)
	}

	albums, err := repository.ListScopedAlbums(ctx, []string{"clients/smith"})
	if err != nil {
		t.Fatalf("list scoped albums: %v", err)
	}
	if len(albums) != 2 || albums[0].Path != "clients" || albums[0].PhotoCount != 0 || albums[0].CoverKey != "" || albums[1].Path != "clients/smith" || albums[1].PhotoCount != 2 || albums[1].CoverKey != "one.webp" {
		t.Fatalf("scoped albums = %#v", albums)
	}

	photos, err := repository.ListScopedPhotosPage(ctx, []string{"clients/smith"}, 2, 1)
	if err != nil {
		t.Fatalf("list scoped page: %v", err)
	}
	if len(photos) != 1 || photos[0].FilesystemAlbumPath != "clients/smith" {
		t.Fatalf("scoped page = %#v", photos)
	}

	results, err := repository.SearchScopedPhotosPage(ctx, []string{"clients/smith"}, "Private", 10, 0)
	if err != nil {
		t.Fatalf("search scoped photos: %v", err)
	}
	if len(results) != 0 {
		t.Fatalf("private search results = %#v, want none", results)
	}
}
