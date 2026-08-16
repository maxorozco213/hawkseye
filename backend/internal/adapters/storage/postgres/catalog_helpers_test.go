package postgres

import (
	"database/sql"
	"testing"
	"time"
)

func TestCatalogHelpers(t *testing.T) {
	if got := defaultAlbumSource(""); got != "filesystem" {
		t.Fatalf("defaultAlbumSource(\"\") = %q", got)
	}
	if got := defaultAlbumSource("generated"); got != "generated" {
		t.Fatalf("defaultAlbumSource(generated) = %q", got)
	}
	if got := lastPathPart("/albums/portraits/"); got != "portraits" {
		t.Fatalf("lastPathPart = %q", got)
	}
	if got := slugify(" Night Market "); got != "night-market" {
		t.Fatalf("slugify = %q", got)
	}
	if got := formatTime(sql.NullTime{}); got != "" {
		t.Fatalf("formatTime(invalid) = %q", got)
	}
	value := time.Date(2026, time.July, 4, 12, 0, 0, 0, time.UTC)
	if got := formatTime(sql.NullTime{Time: value, Valid: true}); got != "2026-07-04T12:00:00Z" {
		t.Fatalf("formatTime(valid) = %q", got)
	}
}
