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

	want := []string{"0001_photo_library.sql", "0002_garage_photo_catalog.sql"}
	if !reflect.DeepEqual(names, want) {
		t.Fatalf("embedded migrations = %v, want %v", names, want)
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
