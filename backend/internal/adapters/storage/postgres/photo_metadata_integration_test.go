package postgres

import (
	"context"
	"io"
	"log/slog"
	"os"
	"photo-portfolio/auth/internal/core/models"
	"testing"
)

func TestMetadataRefreshPreservesPhotoAndIsIdempotent(t *testing.T) {
	url := os.Getenv("POSTGRES_TEST_URL")
	if url == "" {
		t.Skip("POSTGRES_TEST_URL not set")
	}
	ctx := context.Background()
	r, err := New(ctx, url, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close(ctx)
	_, err = r.db.ExecContext(ctx, `INSERT INTO photos(storage_key,source_path,original_key,thumbnail_key,title,source_fingerprint,metadata,created_at)
 VALUES ('metadata-test','metadata-test.jpg','metadata-test','metadata-thumb','Preserved','abc','{"subject":["forest"]}','2020-01-01')`)
	if err != nil {
		t.Fatal(err)
	}
	defer r.db.ExecContext(ctx, `DELETE FROM photos WHERE source_path='metadata-test.jpg'`)
	var before, after int64
	r.db.QueryRowContext(ctx, `SELECT revision FROM catalog_revision WHERE id=1`).Scan(&before)
	update := models.PhotoMetadataUpdate{SourcePath: "metadata-test.jpg", Fingerprint: "abc", CapturedAt: "2025-05-11T14:30:00Z", Metadata: models.Metadata{"FocalLength": {"50"}, "metadataExtractionVersion": {"1"}}}
	if err = r.UpdatePhotoMetadata(ctx, update); err != nil {
		t.Fatal(err)
	}
	if err = r.UpdatePhotoMetadata(ctx, update); err != nil {
		t.Fatal(err)
	}
	r.db.QueryRowContext(ctx, `SELECT revision FROM catalog_revision WHERE id=1`).Scan(&after)
	if after != before+1 {
		t.Fatalf("revision %d -> %d; retry should not increment", before, after)
	}
	var preserved bool
	err = r.db.QueryRowContext(ctx, `SELECT original_key='metadata-test' AND thumbnail_key='metadata-thumb' AND title='Preserved'
 AND created_at='2020-01-01'::timestamptz AND captured_at='2025-05-11T14:30:00Z'::timestamptz
 AND metadata->'subject'='["forest"]'::jsonb AND metadata->'FocalLength'='["50"]'::jsonb FROM photos WHERE source_path='metadata-test.jpg'`).Scan(&preserved)
	if err != nil || !preserved {
		t.Fatalf("preservation=%v error=%v", preserved, err)
	}
	update.Fingerprint = "wrong"
	if err = r.UpdatePhotoMetadata(ctx, update); err == nil {
		t.Fatal("accepted stale fingerprint")
	}
}
