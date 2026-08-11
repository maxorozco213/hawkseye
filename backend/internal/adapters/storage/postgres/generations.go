package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"

	"photo-portfolio/auth/internal/core/models"
)

func (r *Repository) BeginGeneration(ctx context.Context, generation models.Generation) error {
	if generation.Status == "" {
		generation.Status = "building"
	}
	var previousStatus, previousFingerprint, previousScope string
	statusErr := r.db.QueryRowContext(ctx, "SELECT status, fingerprint, COALESCE(scope_path, '') FROM photo_generations WHERE id = $1", generation.ID).Scan(&previousStatus, &previousFingerprint, &previousScope)
	if statusErr != nil && statusErr != sql.ErrNoRows {
		return fmt.Errorf("inspect generation %s: %w", generation.ID, statusErr)
	}
	if statusErr == nil && (previousStatus != "building" || previousFingerprint != generation.Fingerprint || previousScope != generation.ScopePath) {
		if _, err := r.db.ExecContext(ctx, "DELETE FROM generation_photos WHERE generation_id = $1", generation.ID); err != nil {
			return fmt.Errorf("clear generation photos %s: %w", generation.ID, err)
		}
		if _, err := r.db.ExecContext(ctx, "DELETE FROM generation_albums WHERE generation_id = $1", generation.ID); err != nil {
			return fmt.Errorf("clear generation albums %s: %w", generation.ID, err)
		}
		if _, err := r.db.ExecContext(ctx, "UPDATE photo_generations SET completed_photos = 0 WHERE id = $1", generation.ID); err != nil {
			return fmt.Errorf("reset generation progress %s: %w", generation.ID, err)
		}
	}
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO photo_generations (id, fingerprint, scope_path, status, expected_photos, completed_photos, error)
		VALUES ($1, $2, $3, $4, $5, 0, NULL)
		ON CONFLICT (id) DO UPDATE SET
			fingerprint = EXCLUDED.fingerprint,
			scope_path = EXCLUDED.scope_path,
			status = EXCLUDED.status,
			expected_photos = EXCLUDED.expected_photos,
			error = NULL,
			updated_at = NOW()
	`, generation.ID, generation.Fingerprint, generation.ScopePath, generation.Status, generation.ExpectedPhotos)
	if err != nil {
		return fmt.Errorf("begin generation %s: %w", generation.ID, err)
	}
	return nil
}

func (r *Repository) GetGeneration(ctx context.Context, id string) (models.Generation, error) {
	var generation models.Generation
	if err := r.db.QueryRowContext(ctx, `
		SELECT id, status, fingerprint, COALESCE(scope_path, ''), expected_photos, completed_photos,
			error, created_at, COALESCE(published_at, '0001-01-01'::TIMESTAMPTZ)
		FROM photo_generations WHERE id = $1
	`, id).Scan(
		&generation.ID, &generation.Status, &generation.Fingerprint, &generation.ScopePath,
		&generation.ExpectedPhotos, &generation.CompletedPhotos, &generation.Error,
		&generation.CreatedAt, &generation.PublishedAt,
	); err != nil {
		if err == sql.ErrNoRows {
			return models.Generation{}, models.ErrNotFound
		}
		return models.Generation{}, fmt.Errorf("load generation %s: %w", id, err)
	}
	return generation, nil
}

func (r *Repository) ListGenerationPhotos(ctx context.Context, id string) ([]models.GenerationPhoto, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT photo_id, source_path, original_key, thumbnail_key, source_fingerprint,
			width, height, thumbnail_version, title, alt_text, COALESCE(description, ''),
			captured_at, COALESCE(location, ''), content_type, byte_size, featured,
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
			&photo.ContentType, &photo.Size, &photo.Featured, &metadata, &tags, &albums,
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
			description, captured_at, location, content_type, byte_size, featured,
			metadata, tags, album_paths, status, error
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULLIF($12, ''),
			NULLIF($13, '')::TIMESTAMPTZ, NULLIF($14, ''), $15, $16, $17, $18, $19,
			$20, $21, NULLIF($22, ''))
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
			featured = EXCLUDED.featured,
			metadata = EXCLUDED.metadata,
			tags = EXCLUDED.tags,
			album_paths = EXCLUDED.album_paths,
			status = EXCLUDED.status,
			error = EXCLUDED.error,
			updated_at = NOW()
	`, generationID, photo.ID, photo.SourcePath, photo.OriginalKey, photo.ThumbnailKey,
		photo.Fingerprint, photo.Width, photo.Height, photo.ThumbnailVersion, photo.Title,
		photo.Alt, photo.Description, photo.CapturedAt, photo.Location, photo.ContentType,
		photo.Size, photo.Featured, metadata, tags, albums, status, photo.Error)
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
		generationAlbumSource(album), tags)
	if err != nil {
		return fmt.Errorf("stage generation album %s: %w", album.Path, err)
	}
	return nil
}

func (r *Repository) PublishGeneration(ctx context.Context, id string, settings models.SiteSettings) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin generation publication: %w", err)
	}
	defer tx.Rollback()

	var generationStatus, scopePath string
	var expected, completed int
	if err := tx.QueryRowContext(ctx, `
		SELECT status, COALESCE(scope_path, ''), expected_photos, completed_photos
		FROM photo_generations WHERE id = $1 FOR UPDATE
	`, id).Scan(&generationStatus, &scopePath, &expected, &completed); err != nil {
		if err == sql.ErrNoRows {
			return models.ErrNotFound
		}
		return fmt.Errorf("lock generation %s: %w", id, err)
	}
	if generationStatus != "building" {
		return fmt.Errorf("generation %s is %s", id, generationStatus)
	}
	if expected != completed {
		return fmt.Errorf("generation %s is incomplete: %d of %d photos", id, completed, expected)
	}
	var failed int
	if err := tx.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM generation_photos WHERE generation_id = $1 AND status <> 'ready'", id,
	).Scan(&failed); err != nil {
		return fmt.Errorf("check generation photo failures: %w", err)
	}
	if failed > 0 {
		return fmt.Errorf("generation %s contains failed photos", id)
	}

	var stagedPhotos int
	if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM generation_photos WHERE generation_id = $1", id).Scan(&stagedPhotos); err != nil {
		return fmt.Errorf("count staged photos: %w", err)
	}
	if stagedPhotos != expected {
		return fmt.Errorf("generation %s has %d staged photos, expected %d", id, stagedPhotos, expected)
	}
	if scopePath != "" {
		query := `DELETE FROM photos WHERE source_path = $1 OR source_path LIKE $2`
		args := []any{scopePath, scopePath + "/%"}
		if scopePath == "." {
			query = `DELETE FROM photos WHERE POSITION('/' IN source_path) = 0`
			args = nil
		}
		if _, err := tx.ExecContext(ctx, query, args...); err != nil {
			return fmt.Errorf("remove scoped photos %s: %w", scopePath, err)
		}
	}

	rows, err := tx.QueryContext(ctx, `
		SELECT photo_id, source_path, original_key, thumbnail_key, source_fingerprint,
			width, height, thumbnail_version, title, alt_text, COALESCE(description, ''), captured_at,
			COALESCE(location, ''), content_type, byte_size, featured, metadata, tags, album_paths
		FROM generation_photos WHERE generation_id = $1 ORDER BY source_path
	`, id)
	if err != nil {
		return fmt.Errorf("read staged photos: %w", err)
	}
	type stagedPhoto struct {
		photo                  models.GenerationPhoto
		metadata, tags, albums []byte
		capturedAt             sql.NullTime
	}
	staged := make([]stagedPhoto, 0, expected)
	for rows.Next() {
		var entry stagedPhoto
		if err := rows.Scan(
			&entry.photo.ID, &entry.photo.SourcePath, &entry.photo.OriginalKey,
			&entry.photo.ThumbnailKey, &entry.photo.Fingerprint, &entry.photo.Width,
			&entry.photo.Height, &entry.photo.ThumbnailVersion, &entry.photo.Title,
			&entry.photo.Alt, &entry.photo.Description, &entry.capturedAt,
			&entry.photo.Location, &entry.photo.ContentType, &entry.photo.Size,
			&entry.photo.Featured, &entry.metadata, &entry.tags, &entry.albums,
		); err != nil {
			rows.Close()
			return fmt.Errorf("scan staged photo: %w", err)
		}
		staged = append(staged, entry)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return fmt.Errorf("iterate staged photos: %w", err)
	}
	rows.Close()

	for _, entry := range staged {
		photo := entry.photo
		// A changed photo keeps its source path but receives a generation-scoped
		// object key. Remove the old active row inside the publication
		// transaction so the legacy source_path uniqueness constraint cannot
		// reject the replacement. A rollback leaves the previous catalog intact.
		if _, err := tx.ExecContext(ctx, `
			DELETE FROM photos
			WHERE source_path = $1 AND original_key <> $2
		`, photo.SourcePath, photo.OriginalKey); err != nil {
			return fmt.Errorf("replace active photo %s: %w", photo.ID, err)
		}
		var photoRowID int64
		if err := tx.QueryRowContext(ctx, `
			INSERT INTO photos (
				storage_key, source_path, original_key, thumbnail_key, source_fingerprint,
				generation_id, thumbnail_version, photo_id, title, alt_text, description,
				captured_at, location, content_type, byte_size, width, height, featured, metadata
			) VALUES ($1, $2, $1, $3, $4, $5, $6, $7, $8, $9, NULLIF($10, ''),
				NULLIF($11, '')::TIMESTAMPTZ, NULLIF($12, ''), $13, $14, $15, $16, $17, $18)
			ON CONFLICT (original_key) DO UPDATE SET
				storage_key = EXCLUDED.storage_key,
				source_path = EXCLUDED.source_path,
				thumbnail_key = EXCLUDED.thumbnail_key,
				source_fingerprint = EXCLUDED.source_fingerprint,
				generation_id = EXCLUDED.generation_id,
				thumbnail_version = EXCLUDED.thumbnail_version,
				photo_id = EXCLUDED.photo_id,
				title = EXCLUDED.title,
				alt_text = EXCLUDED.alt_text,
				description = EXCLUDED.description,
				captured_at = EXCLUDED.captured_at,
				location = EXCLUDED.location,
				content_type = EXCLUDED.content_type,
				byte_size = EXCLUDED.byte_size,
				width = EXCLUDED.width,
				height = EXCLUDED.height,
				featured = EXCLUDED.featured,
				metadata = EXCLUDED.metadata,
				updated_at = NOW()
			RETURNING id
		`, photo.OriginalKey, photo.SourcePath, photo.ThumbnailKey, photo.Fingerprint, id,
			photo.ThumbnailVersion, photo.ID, photo.Title, photo.Alt, photo.Description, formatTime(entry.capturedAt),
			photo.Location, photo.ContentType, photo.Size, photo.Width, photo.Height,
			photo.Featured, entry.metadata,
		).Scan(&photoRowID); err != nil {
			return fmt.Errorf("publish photo %s: %w", photo.ID, err)
		}

		if _, err := tx.ExecContext(ctx, "DELETE FROM photo_tags WHERE photo_id = $1", photoRowID); err != nil {
			return fmt.Errorf("clear published tags: %w", err)
		}
		var tags []string
		if err := json.Unmarshal(entry.tags, &tags); err != nil {
			return fmt.Errorf("decode published tags: %w", err)
		}
		for _, tag := range tags {
			var tagID int64
			if err := tx.QueryRowContext(ctx, `
				INSERT INTO tags (slug, name) VALUES ($1, $2)
				ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id
			`, slugify(tag), tag).Scan(&tagID); err != nil {
				return fmt.Errorf("publish tag %s: %w", tag, err)
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO photo_tags (photo_id, tag_id) VALUES ($1, $2)", photoRowID, tagID); err != nil {
				return fmt.Errorf("link published tag: %w", err)
			}
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM photo_albums WHERE photo_id = $1", photoRowID); err != nil {
			return fmt.Errorf("clear published albums: %w", err)
		}
	}

	albumRows, err := tx.QueryContext(ctx, `
		SELECT path, COALESCE(parent_path, ''), title, COALESCE(description, ''), date, end_date,
			COALESCE(location, ''), cover_key, depth, featured, source, tags
		FROM generation_albums WHERE generation_id = $1 ORDER BY depth, path
	`, id)
	if err != nil {
		return fmt.Errorf("read staged albums: %w", err)
	}
	type stagedAlbum struct {
		album         models.GenerationAlbum
		date, endDate sql.NullTime
		tags          []byte
	}
	albums := make([]stagedAlbum, 0)
	for albumRows.Next() {
		var entry stagedAlbum
		if err := albumRows.Scan(
			&entry.album.Path, &entry.album.Parent, &entry.album.Title,
			&entry.album.Description, &entry.date, &entry.endDate, &entry.album.Location,
			&entry.album.CoverKey, &entry.album.Depth, &entry.album.Featured,
			&entry.album.Source, &entry.tags,
		); err != nil {
			albumRows.Close()
			return fmt.Errorf("scan staged album: %w", err)
		}
		albums = append(albums, entry)
	}
	if err := albumRows.Err(); err != nil {
		albumRows.Close()
		return fmt.Errorf("iterate staged albums: %w", err)
	}
	albumRows.Close()
	for _, entry := range albums {
		var parentID any
		if entry.album.Parent != "" {
			var id int64
			if err := tx.QueryRowContext(ctx, "SELECT id FROM albums WHERE path = $1", entry.album.Parent).Scan(&id); err != nil {
				return fmt.Errorf("find staged album parent: %w", err)
			}
			parentID = id
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO albums (
				parent_id, slug, path, title, description, date, end_date, location,
				cover_key, depth, featured, source, tags
			) VALUES ($1, $2, $3, $4, NULLIF($5, ''), $6, $7, NULLIF($8, ''), $9, $10, $11, $12, $13)
			ON CONFLICT (path) DO UPDATE SET
				parent_id = EXCLUDED.parent_id, title = EXCLUDED.title,
				description = EXCLUDED.description, date = EXCLUDED.date,
				end_date = EXCLUDED.end_date, location = EXCLUDED.location,
				cover_key = EXCLUDED.cover_key, depth = EXCLUDED.depth,
				featured = EXCLUDED.featured, source = EXCLUDED.source,
				tags = EXCLUDED.tags, updated_at = NOW()
		`, parentID, lastPathPart(entry.album.Path), entry.album.Path, entry.album.Title,
			entry.album.Description, nullableTime(entry.date), nullableTime(entry.endDate),
			entry.album.Location, entry.album.CoverKey, entry.album.Depth, entry.album.Featured,
			generationAlbumSource(entry.album), entry.tags)
		if err != nil {
			return fmt.Errorf("publish album %s: %w", entry.album.Path, err)
		}
	}
	// Photo relationships are written after albums exist. This also makes a
	// retry idempotent when the staged generation was assembled in pieces.
	for _, entry := range staged {
		var photoRowID int64
		if err := tx.QueryRowContext(ctx,
			"SELECT id FROM photos WHERE generation_id = $1 AND photo_id = $2",
			id, entry.photo.ID,
		).Scan(&photoRowID); err != nil {
			return fmt.Errorf("find published photo %s: %w", entry.photo.ID, err)
		}
		var albumPaths []string
		if err := json.Unmarshal(entry.albums, &albumPaths); err != nil {
			return fmt.Errorf("decode published album links: %w", err)
		}
		for position, albumPath := range albumPaths {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO photo_albums (photo_id, album_id, position)
				SELECT $1, id, $2 FROM albums WHERE path = $3
				ON CONFLICT (photo_id, album_id) DO UPDATE SET position = EXCLUDED.position
			`, photoRowID, position, albumPath); err != nil {
				return fmt.Errorf("link published album %s: %w", albumPath, err)
			}
		}
	}

	if scopePath == "" {
		if _, err := tx.ExecContext(ctx, `
			DELETE FROM photos WHERE generation_id <> $1
		`, id); err != nil {
			return fmt.Errorf("remove stale published photos: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `
			DELETE FROM albums
			WHERE NOT EXISTS (
				SELECT 1 FROM generation_albums staged
				WHERE staged.generation_id = $1 AND staged.path = albums.path
			)
		`, id); err != nil {
			return fmt.Errorf("remove stale published albums: %w", err)
		}
	} else {
		if _, err := tx.ExecContext(ctx, `
			DELETE FROM albums
			WHERE NOT EXISTS (SELECT 1 FROM photo_albums WHERE photo_albums.album_id = albums.id)
		`); err != nil {
			return fmt.Errorf("remove orphaned scoped albums: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `
			DELETE FROM tags
			WHERE NOT EXISTS (SELECT 1 FROM photo_tags WHERE photo_tags.tag_id = tags.id)
		`); err != nil {
			return fmt.Errorf("remove orphaned scoped tags: %w", err)
		}
	}
	settingsJSON, err := json.Marshal(settings)
	if err != nil {
		return fmt.Errorf("encode published settings: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO site_settings (name, value) VALUES ('featured', $1)
		ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
	`, settingsJSON); err != nil {
		return fmt.Errorf("publish site settings: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE photo_generations SET status = 'published', published_at = NOW(), updated_at = NOW()
		WHERE id = $1
	`, id); err != nil {
		return fmt.Errorf("mark generation published: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit generation publication: %w", err)
	}
	return nil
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

func generationAlbumSource(album models.GenerationAlbum) string {
	if album.Source == "" {
		return "filesystem"
	}
	return album.Source
}

func nullableTime(value sql.NullTime) any {
	if !value.Valid {
		return nil
	}
	return value.Time
}

func lastPathPart(value string) string {
	parts := strings.Split(strings.Trim(value, "/"), "/")
	if len(parts) == 0 {
		return value
	}
	return parts[len(parts)-1]
}
