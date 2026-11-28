package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"

	"photo-portfolio/auth/internal/core/models"
)

func (r *Repository) BeginGeneration(ctx context.Context, generation models.Generation) error {
	if generation.Status == "" {
		generation.Status = "building"
	}
	if generation.Mode == "" {
		generation.Mode = models.GenerationModeReplace
	}
	var previousStatus, previousFingerprint, previousScope, previousMode string
	var previousRevision sql.NullInt64
	var previousDeletions int
	statusErr := r.db.QueryRowContext(ctx, `
		SELECT status, fingerprint, COALESCE(scope_path, ''), generation_mode,
			expected_catalog_revision, expected_deletions
		FROM photo_generations WHERE id = $1
	`, generation.ID).Scan(&previousStatus, &previousFingerprint, &previousScope, &previousMode, &previousRevision, &previousDeletions)
	if statusErr != nil && statusErr != sql.ErrNoRows {
		return fmt.Errorf("inspect generation %s: %w", generation.ID, statusErr)
	}
	newRevision := sql.NullInt64{}
	if generation.ExpectedCatalogRevision != nil {
		newRevision = sql.NullInt64{Int64: *generation.ExpectedCatalogRevision, Valid: true}
	}
	if statusErr == nil && (previousStatus != "building" || previousFingerprint != generation.Fingerprint || previousScope != generation.ScopePath || previousMode != string(generation.Mode) || previousRevision != newRevision || previousDeletions != generation.ExpectedDeletions) {
		if _, err := r.db.ExecContext(ctx, "DELETE FROM generation_photos WHERE generation_id = $1", generation.ID); err != nil {
			return fmt.Errorf("clear generation photos %s: %w", generation.ID, err)
		}
		if _, err := r.db.ExecContext(ctx, "DELETE FROM generation_albums WHERE generation_id = $1", generation.ID); err != nil {
			return fmt.Errorf("clear generation albums %s: %w", generation.ID, err)
		}
		if _, err := r.db.ExecContext(ctx, "UPDATE photo_generations SET completed_photos = 0 WHERE id = $1", generation.ID); err != nil {
			return fmt.Errorf("reset generation progress %s: %w", generation.ID, err)
		}
		if _, err := r.db.ExecContext(ctx, "DELETE FROM generation_deletions WHERE generation_id = $1", generation.ID); err != nil {
			return fmt.Errorf("clear generation deletions %s: %w", generation.ID, err)
		}
	}
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO photo_generations (
			id, fingerprint, scope_path, generation_mode, expected_catalog_revision,
			expected_deletions, status, expected_photos, completed_photos, error
		)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, NULL)
		ON CONFLICT (id) DO UPDATE SET
			fingerprint = EXCLUDED.fingerprint,
			scope_path = EXCLUDED.scope_path,
			generation_mode = EXCLUDED.generation_mode,
			expected_catalog_revision = EXCLUDED.expected_catalog_revision,
			expected_deletions = EXCLUDED.expected_deletions,
			status = EXCLUDED.status,
			expected_photos = EXCLUDED.expected_photos,
			error = NULL,
			updated_at = NOW()
	`, generation.ID, generation.Fingerprint, generation.ScopePath, generation.Mode, newRevision,
		generation.ExpectedDeletions, generation.Status, generation.ExpectedPhotos)
	if err != nil {
		return fmt.Errorf("begin generation %s: %w", generation.ID, err)
	}
	return nil
}

func (r *Repository) StageGenerationDeletion(ctx context.Context, generationID string, deletion models.GenerationDeletion) error {
	if _, err := r.db.ExecContext(ctx, `
		INSERT INTO generation_deletions (generation_id, source_path)
		VALUES ($1, $2)
		ON CONFLICT (generation_id, source_path) DO NOTHING
	`, generationID, deletion.SourcePath); err != nil {
		return fmt.Errorf("stage generation deletion %s: %w", deletion.SourcePath, err)
	}
	return nil
}

func (r *Repository) GetGeneration(ctx context.Context, id string) (models.Generation, error) {
	var generation models.Generation
	var mode string
	var expectedRevision sql.NullInt64
	if err := r.db.QueryRowContext(ctx, `
		SELECT id, status, fingerprint, COALESCE(scope_path, ''), generation_mode,
			expected_catalog_revision, expected_deletions, expected_photos, completed_photos,
			error, created_at, COALESCE(published_at, '0001-01-01'::TIMESTAMPTZ)
		FROM photo_generations WHERE id = $1
	`, id).Scan(
		&generation.ID, &generation.Status, &generation.Fingerprint, &generation.ScopePath, &mode,
		&expectedRevision, &generation.ExpectedDeletions, &generation.ExpectedPhotos, &generation.CompletedPhotos, &generation.Error,
		&generation.CreatedAt, &generation.PublishedAt,
	); err != nil {
		if err == sql.ErrNoRows {
			return models.Generation{}, models.ErrNotFound
		}
		return models.Generation{}, fmt.Errorf("load generation %s: %w", id, err)
	}
	generation.Mode = models.GenerationMode(mode)
	if expectedRevision.Valid {
		revision := expectedRevision.Int64
		generation.ExpectedCatalogRevision = &revision
	}
	return generation, nil
}

func (r *Repository) ListGenerationPhotos(ctx context.Context, id string) ([]models.GenerationPhoto, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT photo_id, source_path, original_key, thumbnail_key, source_fingerprint,
			width, height, thumbnail_version, title, alt_text, COALESCE(description, ''),
			captured_at, COALESCE(location, ''), content_type, byte_size,
			metadata, tags, album_paths, status, COALESCE(error, '')
		FROM generation_photos WHERE generation_id = $1 ORDER BY source_path
	`, id)
	if err != nil {
		return nil, fmt.Errorf("list generation photos: %w", err)
	}
	defer rows.Close()

	photos := make([]models.GenerationPhoto, 0)
	for rows.Next() {
		var photo models.GenerationPhoto
		var capturedAt sql.NullTime
		var metadata, tags, albums []byte
		if err := rows.Scan(
			&photo.ID, &photo.SourcePath, &photo.OriginalKey, &photo.ThumbnailKey,
			&photo.Fingerprint, &photo.Width, &photo.Height, &photo.ThumbnailVersion,
			&photo.Title, &photo.Alt, &photo.Description, &capturedAt, &photo.Location,
			&photo.ContentType, &photo.Size, &metadata, &tags, &albums,
			&photo.Status, &photo.Error,
		); err != nil {
			return nil, fmt.Errorf("scan generation photo: %w", err)
		}
		photo.CapturedAt = formatTime(capturedAt)
		if err := json.Unmarshal(metadata, &photo.Metadata); err != nil {
			return nil, fmt.Errorf("decode generation metadata: %w", err)
		}
		if err := json.Unmarshal(tags, &photo.Tags); err != nil {
			return nil, fmt.Errorf("decode generation tags: %w", err)
		}
		if err := json.Unmarshal(albums, &photo.Albums); err != nil {
			return nil, fmt.Errorf("decode generation albums: %w", err)
		}
		photos = append(photos, photo)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate generation photos: %w", err)
	}
	return photos, nil
}

func (r *Repository) UpsertGenerationPhoto(ctx context.Context, generationID string, photo models.GenerationPhoto) error {
	metadata, err := json.Marshal(photo.Metadata)
	if err != nil {
		return fmt.Errorf("encode generation metadata: %w", err)
	}
	tags, err := json.Marshal(photo.Tags)
	if err != nil {
		return fmt.Errorf("encode generation tags: %w", err)
	}
	albums, err := json.Marshal(photo.Albums)
	if err != nil {
		return fmt.Errorf("encode generation albums: %w", err)
	}
	status := photo.Status
	if status == "" {
		status = "ready"
	}
	_, err = r.db.ExecContext(ctx, `
		INSERT INTO generation_photos (
			generation_id, photo_id, source_path, original_key, thumbnail_key,
			source_fingerprint, width, height, thumbnail_version, title, alt_text,
			description, captured_at, location, content_type, byte_size,
			metadata, tags, album_paths, status, error
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULLIF($12, ''),
			NULLIF($13, '')::TIMESTAMPTZ, NULLIF($14, ''), $15, $16, $17, $18,
			$19, $20, NULLIF($21, ''))
		ON CONFLICT (generation_id, photo_id) DO UPDATE SET
			source_path = EXCLUDED.source_path,
			original_key = EXCLUDED.original_key,
			thumbnail_key = EXCLUDED.thumbnail_key,
			source_fingerprint = EXCLUDED.source_fingerprint,
			width = EXCLUDED.width,
			height = EXCLUDED.height,
			thumbnail_version = EXCLUDED.thumbnail_version,
			title = EXCLUDED.title,
			alt_text = EXCLUDED.alt_text,
			description = EXCLUDED.description,
			captured_at = EXCLUDED.captured_at,
			location = EXCLUDED.location,
			content_type = EXCLUDED.content_type,
			byte_size = EXCLUDED.byte_size,
			metadata = EXCLUDED.metadata,
			tags = EXCLUDED.tags,
			album_paths = EXCLUDED.album_paths,
			status = EXCLUDED.status,
			error = EXCLUDED.error,
			updated_at = NOW()
	`, generationID, photo.ID, photo.SourcePath, photo.OriginalKey, photo.ThumbnailKey,
		photo.Fingerprint, photo.Width, photo.Height, photo.ThumbnailVersion, photo.Title,
		photo.Alt, photo.Description, photo.CapturedAt, photo.Location, photo.ContentType,
		photo.Size, metadata, tags, albums, status, photo.Error)
	if err != nil {
		return fmt.Errorf("stage generation photo %s: %w", photo.ID, err)
	}
	_, err = r.db.ExecContext(ctx, `
		UPDATE photo_generations SET completed_photos = (
			SELECT COUNT(*) FROM generation_photos WHERE generation_id = $1 AND status = 'ready'
		), updated_at = NOW() WHERE id = $1
	`, generationID)
	if err != nil {
		return fmt.Errorf("update generation progress: %w", err)
	}
	return nil
}

func (r *Repository) UpsertGenerationAlbum(ctx context.Context, generationID string, album models.GenerationAlbum) error {
	tags, err := json.Marshal(album.Tags)
	if err != nil {
		return fmt.Errorf("encode generation album tags: %w", err)
	}
	_, err = r.db.ExecContext(ctx, `
		INSERT INTO generation_albums (
			generation_id, path, parent_path, title, description, date, end_date,
			location, cover_key, depth, featured, source, tags
		) VALUES ($1, $2, NULLIF($3, ''), $4, NULLIF($5, ''), NULLIF($6, '')::TIMESTAMPTZ,
			NULLIF($7, '')::TIMESTAMPTZ, NULLIF($8, ''), $9, $10, $11, $12, $13)
		ON CONFLICT (generation_id, path) DO UPDATE SET
			parent_path = EXCLUDED.parent_path,
			title = EXCLUDED.title,
			description = EXCLUDED.description,
			date = EXCLUDED.date,
			end_date = EXCLUDED.end_date,
			location = EXCLUDED.location,
			cover_key = EXCLUDED.cover_key,
			depth = EXCLUDED.depth,
			featured = EXCLUDED.featured,
			source = EXCLUDED.source,
			tags = EXCLUDED.tags
	`, generationID, album.Path, album.Parent, album.Title, album.Description, album.Date,
		album.EndDate, album.Location, album.CoverKey, album.Depth, album.Featured,
		defaultAlbumSource(album.Source), tags)
	if err != nil {
		return fmt.Errorf("stage generation album %s: %w", album.Path, err)
	}
	return nil
}

func (r *Repository) PublishGeneration(ctx context.Context, id string, settings models.SiteSettings) (int64, error) {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("begin generation publication: %w", err)
	}
	defer tx.Rollback()

	var generationStatus, scopePath, generationMode string
	var expected, completed, expectedDeletions int
	var expectedRevision sql.NullInt64
	if err := tx.QueryRowContext(ctx, `
		SELECT status, COALESCE(scope_path, ''), generation_mode,
			expected_catalog_revision, expected_deletions, expected_photos, completed_photos
		FROM photo_generations WHERE id = $1 FOR UPDATE
	`, id).Scan(&generationStatus, &scopePath, &generationMode, &expectedRevision, &expectedDeletions, &expected, &completed); err != nil {
		if err == sql.ErrNoRows {
			return 0, models.ErrNotFound
		}
		return 0, fmt.Errorf("lock generation %s: %w", id, err)
	}
	if generationMode == "" {
		generationMode = string(models.GenerationModeReplace)
	}
	if generationStatus != "building" {
		return 0, fmt.Errorf("generation %s is %s", id, generationStatus)
	}
	if expected != completed {
		return 0, fmt.Errorf("generation %s is incomplete: %d of %d photos", id, completed, expected)
	}
	var failed int
	if err := tx.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM generation_photos WHERE generation_id = $1 AND status <> 'ready'", id,
	).Scan(&failed); err != nil {
		return 0, fmt.Errorf("check generation photo failures: %w", err)
	}
	if failed > 0 {
		return 0, fmt.Errorf("generation %s contains failed photos", id)
	}

	var stagedPhotos int
	if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM generation_photos WHERE generation_id = $1", id).Scan(&stagedPhotos); err != nil {
		return 0, fmt.Errorf("count staged photos: %w", err)
	}
	if stagedPhotos != expected {
		return 0, fmt.Errorf("generation %s has %d staged photos, expected %d", id, stagedPhotos, expected)
	}

	var revision int64
	if err := tx.QueryRowContext(ctx, "SELECT revision FROM catalog_revision WHERE id = 1 FOR UPDATE").Scan(&revision); err != nil {
		return 0, fmt.Errorf("lock catalog revision: %w", err)
	}
	if generationMode == string(models.GenerationModeAppend) || generationMode == string(models.GenerationModeDelta) {
		if !expectedRevision.Valid || expectedRevision.Int64 != revision {
			return 0, fmt.Errorf("catalog revision is stale: expected %d, current %d; run --sync-manifest", expectedRevision.Int64, revision)
		}
		var stagedDeletions int
		if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM generation_deletions WHERE generation_id = $1", id).Scan(&stagedDeletions); err != nil {
			return 0, fmt.Errorf("count staged deletions: %w", err)
		}
		if stagedDeletions != expectedDeletions {
			return 0, fmt.Errorf("generation %s has %d staged deletions, expected %d", id, stagedDeletions, expectedDeletions)
		}
		if generationMode == string(models.GenerationModeAppend) && stagedDeletions != 0 {
			return 0, fmt.Errorf("append generation %s contains deletions", id)
		}
	}
	if scopePath != "" {
		if generationMode != string(models.GenerationModeReplace) {
			return 0, fmt.Errorf("delta generation %s cannot use a scope", id)
		}
		query := `DELETE FROM photos WHERE source_path = $1 OR source_path LIKE $2`
		args := []any{scopePath, scopePath + "/%"}
		if scopePath == "." {
			query = `DELETE FROM photos WHERE POSITION('/' IN source_path) = 0`
			args = nil
		}
		if _, err := tx.ExecContext(ctx, query, args...); err != nil {
			return 0, fmt.Errorf("remove scoped photos %s: %w", scopePath, err)
		}
	}

	staged, err := readStagedGenerationPhotos(ctx, tx, id)
	if err != nil {
		return 0, err
	}
	if generationMode == string(models.GenerationModeAppend) {
		for _, entry := range staged {
			var exists bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM photos WHERE source_path = $1)", entry.photo.SourcePath).Scan(&exists); err != nil {
				return 0, fmt.Errorf("check append photo %s: %w", entry.photo.SourcePath, err)
			}
			if exists {
				return 0, fmt.Errorf("append generation cannot replace existing source path %s", entry.photo.SourcePath)
			}
		}
	}
	if generationMode == string(models.GenerationModeDelta) {
		if _, err := tx.ExecContext(ctx, `
			DELETE FROM photos
			WHERE source_path IN (SELECT source_path FROM generation_deletions WHERE generation_id = $1)
		`, id); err != nil {
			return 0, fmt.Errorf("remove delta photos: %w", err)
		}
	}

	for _, entry := range staged {
		if err := publishGenerationPhoto(ctx, tx, id, entry); err != nil {
			return 0, err
		}
	}

	albums, err := readStagedGenerationAlbums(ctx, tx, id)
	if err != nil {
		return 0, err
	}
	for _, entry := range albums {
		if err := publishGenerationAlbum(ctx, tx, entry); err != nil {
			return 0, err
		}
	}
	// Photo relationships are written after albums exist. This also makes a
	// retry idempotent when the staged generation was assembled in pieces.
	for _, entry := range staged {
		if err := linkGenerationPhotoAlbums(ctx, tx, id, entry); err != nil {
			return 0, err
		}
	}

	if generationMode == string(models.GenerationModeReplace) {
		if err := prunePublishedGenerationData(ctx, tx, id, scopePath); err != nil {
			return 0, err
		}
	} else if err := pruneDeltaGenerationData(ctx, tx); err != nil {
		return 0, err
	}
	settingsJSON, err := json.Marshal(settings)
	if err != nil {
		return 0, fmt.Errorf("encode published settings: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO site_settings (name, value) VALUES ('featured', $1)
		ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
	`, settingsJSON); err != nil {
		return 0, fmt.Errorf("publish site settings: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE photo_generations SET status = 'published', published_at = NOW(), updated_at = NOW()
		WHERE id = $1
	`, id); err != nil {
		return 0, fmt.Errorf("mark generation published: %w", err)
	}
	if err := tx.QueryRowContext(ctx, "UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1 RETURNING revision").Scan(&revision); err != nil {
		return 0, fmt.Errorf("advance catalog revision: %w", err)
	}
	if err := refreshAlbumThumbnailPools(ctx, tx); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("commit generation publication: %w", err)
	}
	return revision, nil
}

func (r *Repository) FailGeneration(ctx context.Context, id, message string) error {
	_, err := r.db.ExecContext(ctx, `
		UPDATE photo_generations SET status = 'failed', error = $2, updated_at = NOW() WHERE id = $1
	`, id, message)
	if err != nil {
		return fmt.Errorf("fail generation %s: %w", id, err)
	}
	return nil
}

func nullableTime(value sql.NullTime) any {
	if !value.Valid {
		return nil
	}
	return value.Time
}
