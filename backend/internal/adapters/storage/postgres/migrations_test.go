package postgres

import (
	"io/fs"
	"reflect"
	"strings"
	"testing"
)

func TestEmbeddedMigrations(t *testing.T) {
	entries, err := fs.ReadDir(migrationFiles, "migrations")
	if err != nil {
		t.Fatalf("read embedded migrations: %v", err)
	}

	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() {
			names = append(names, entry.Name())
		}
	}

	want := []string{"0001_photo_library.sql", "0002_garage_photo_catalog.sql", "0003_generation_aware_catalog.sql", "0004_targeted_generation_scope.sql", "0005_config_only_featured_photos.sql", "0006_photo_filesystem_album.sql", "0007_publication_lease.sql", "0008_catalog_revision_delta.sql", "0009_recent_photos.sql", "0010_capture_date_order.sql", "0011_album_thumbnail_pools.sql"}
	if !reflect.DeepEqual(names, want) {
		t.Fatalf("embedded migrations = %v, want %v", names, want)
	}
}

func TestCatalogRevisionDeltaMigrationDefinesRevisionFenceAndDeletions(t *testing.T) {
	contents, err := migrationFiles.ReadFile("migrations/0008_catalog_revision_delta.sql")
	if err != nil {
		t.Fatalf("read catalog revision migration: %v", err)
	}
	schema := string(contents)
	for _, required := range []string{
		"catalog_revision",
		"revision BIGINT",
		"generation_deletions",
		"expected_catalog_revision",
		"expected_deletions",
		"generation_mode",
	} {
		if !strings.Contains(schema, required) {
			t.Errorf("catalog revision migration does not contain %q", required)
		}
	}
}

func TestPublicationLeaseMigrationDefinesOneGlobalLease(t *testing.T) {
	contents, err := migrationFiles.ReadFile("migrations/0007_publication_lease.sql")
	if err != nil {
		t.Fatalf("read publication lease migration: %v", err)
	}
	schema := string(contents)
	for _, required := range []string{
		"publication_leases",
		"lease_name TEXT PRIMARY KEY",
		"token TEXT NOT NULL",
		"expires_at TIMESTAMPTZ NOT NULL",
	} {
		if !strings.Contains(schema, required) {
			t.Errorf("publication lease migration does not contain %q", required)
		}
	}
}

func TestFilesystemAlbumMigrationBackfillsAndIndexesPhotos(t *testing.T) {
	contents, err := migrationFiles.ReadFile("migrations/0006_photo_filesystem_album.sql")
	if err != nil {
		t.Fatalf("read filesystem album migration: %v", err)
	}
	schema := string(contents)
	for _, required := range []string{
		"lock_timeout = '5s'",
		"statement_timeout = '5min'",
		"filesystem_album_path",
		"a.source = 'filesystem'",
		"ORDER BY a.depth DESC",
		"photos_filesystem_album_path_idx",
	} {
		if !strings.Contains(schema, required) {
			t.Errorf("filesystem album migration does not contain %q", required)
		}
	}
}

func TestTargetedGenerationMigrationDefinesDirectoryScope(t *testing.T) {
	contents, err := migrationFiles.ReadFile("migrations/0004_targeted_generation_scope.sql")
	if err != nil {
		t.Fatalf("read targeted generation migration: %v", err)
	}
	if !strings.Contains(string(contents), "scope_path") {
		t.Fatal("targeted generation migration does not define scope_path")
	}
}

func TestGenerationMigrationDefinesDurableCatalogState(t *testing.T) {
	contents, err := migrationFiles.ReadFile("migrations/0003_generation_aware_catalog.sql")
	if err != nil {
		t.Fatalf("read generation migration: %v", err)
	}
	schema := string(contents)
	for _, name := range []string{"source_path", "original_key", "thumbnail_key", "source_fingerprint", "generation_id", "thumbnail_version", "photo_generations", "generation_photos", "generation_albums"} {
		if !strings.Contains(schema, name) {
			t.Errorf("generation migration does not define %s", name)
		}
	}
}

func TestConfigOnlyFeaturedMigrationDropsPhotoFlagsOnly(t *testing.T) {
	contents, err := migrationFiles.ReadFile("migrations/0005_config_only_featured_photos.sql")
	if err != nil {
		t.Fatalf("read config-only featured migration: %v", err)
	}
	schema := string(contents)
	for _, table := range []string{"photos", "generation_photos"} {
		if !strings.Contains(schema, "ALTER TABLE "+table+" DROP COLUMN featured") {
			t.Errorf("migration does not drop featured from %s", table)
		}
	}
	if strings.Contains(schema, "ALTER TABLE albums DROP COLUMN featured") {
		t.Fatal("migration must retain album featured metadata")
	}
}

func TestPhotoLibraryMigrationDefinesRequiredTables(t *testing.T) {
	contents, err := migrationFiles.ReadFile("migrations/0001_photo_library.sql")
	if err != nil {
		t.Fatalf("read photo library migration: %v", err)
	}

	schema := string(contents)
	for _, table := range []string{
		"photos",
		"albums",
		"tags",
		"photo_albums",
		"photo_tags",
		"photo_likes",
	} {
		if !strings.Contains(schema, "CREATE TABLE "+table+" (") {
			t.Errorf("migration does not define %s", table)
		}
	}
}
