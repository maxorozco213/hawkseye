package postgres

import (
	"context"
	"database/sql"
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
	var capturedAt sql.NullTime
	if err = tx.QueryRowContext(ctx, `SELECT source_fingerprint, captured_at FROM photos WHERE source_path=$1 FOR UPDATE`, update.SourcePath).Scan(&fingerprint, &capturedAt); err != nil {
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
		if update.CapturedAt != "" {
			var captureChanged bool
			if err := tx.QueryRowContext(ctx, `SELECT captured_at IS DISTINCT FROM $2 FROM photos WHERE source_path = $1`, update.SourcePath, capturedAt).Scan(&captureChanged); err != nil {
				return err
			}
			if captureChanged {
				if err := refreshAlbumThumbnailPools(ctx, tx); err != nil {
					return err
				}
			}
		}
	}
	return tx.Commit()
}
