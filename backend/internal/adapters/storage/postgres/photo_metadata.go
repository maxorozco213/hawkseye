package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"photo-portfolio/auth/internal/core/models"
)

func (r *Repository) UpdatePhotoMetadata(ctx context.Context, update models.PhotoMetadataUpdate) error {
	metadata, err := json.Marshal(update.Metadata)
	if err != nil {
		return fmt.Errorf("encode photo metadata: %w", err)
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var fingerprint string
	if err = tx.QueryRowContext(ctx, `SELECT source_fingerprint FROM photos WHERE source_path=$1 FOR UPDATE`, update.SourcePath).Scan(&fingerprint); err != nil {
		return err
	}
	if fingerprint != update.Fingerprint {
		return fmt.Errorf("source fingerprint changed")
	}
	// Empty dates retain any existing capture date; extracted fields merge into
	// existing metadata. Media, relationships and created_at are untouched.
	result, err := tx.ExecContext(ctx, `UPDATE photos SET
  captured_at=COALESCE(NULLIF($2,'')::timestamptz,captured_at), metadata=metadata || $3::jsonb
  WHERE source_path=$1 AND (captured_at IS DISTINCT FROM COALESCE(NULLIF($2,'')::timestamptz,captured_at)
   OR metadata IS DISTINCT FROM metadata || $3::jsonb)`, update.SourcePath, update.CapturedAt, string(metadata))
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count > 0 {
		if _, err = tx.ExecContext(ctx, `UPDATE catalog_revision SET revision=revision+1 WHERE id=1`); err != nil {
			return err
		}
	}
	return tx.Commit()
}
