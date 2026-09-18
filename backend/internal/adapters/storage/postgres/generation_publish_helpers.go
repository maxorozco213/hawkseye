package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"

	"photo-portfolio/auth/internal/core/models"
)

type stagedGenerationPhoto struct {
	photo                  models.GenerationPhoto
	metadata, tags, albums []byte
	capturedAt             sql.NullTime
}

type stagedGenerationAlbum struct {
	album         models.GenerationAlbum
	date, endDate sql.NullTime
	tags          []byte
}

func readStagedGenerationPhotos(ctx context.Context, tx *sql.Tx, id string) ([]stagedGenerationPhoto, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT photo_id, source_path, original_key, thumbnail_key, source_fingerprint,
			width, height, thumbnail_version, title, alt_text, COALESCE(description, ''), captured_at,
			COALESCE(location, ''), content_type, byte_size, metadata, tags, album_paths
		FROM generation_photos WHERE generation_id = $1 ORDER BY source_path
	`, id)
	if err != nil {
		return nil, fmt.Errorf("read staged photos: %w", err)
	}
	defer rows.Close()

	staged := make([]stagedGenerationPhoto, 0)
	for rows.Next() {
		var entry stagedGenerationPhoto
		if err := rows.Scan(
			&entry.photo.ID, &entry.photo.SourcePath, &entry.photo.OriginalKey,
			&entry.photo.ThumbnailKey, &entry.photo.Fingerprint, &entry.photo.Width,
			&entry.photo.Height, &entry.photo.ThumbnailVersion, &entry.photo.Title,
			&entry.photo.Alt, &entry.photo.Description, &entry.capturedAt,
			&entry.photo.Location, &entry.photo.ContentType, &entry.photo.Size,
			&entry.metadata, &entry.tags, &entry.albums,
		); err != nil {
			return nil, fmt.Errorf("scan staged photo: %w", err)
		}
		staged = append(staged, entry)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate staged photos: %w", err)
	}
	return staged, nil
}

func readStagedGenerationAlbums(ctx context.Context, tx *sql.Tx, id string) ([]stagedGenerationAlbum, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT path, COALESCE(parent_path, ''), title, COALESCE(description, ''), date, end_date,
			COALESCE(location, ''), cover_key, depth, featured, source, tags
		FROM generation_albums WHERE generation_id = $1 ORDER BY depth, path
	`, id)
	if err != nil {
		return nil, fmt.Errorf("read staged albums: %w", err)
	}
	defer rows.Close()

	albums := make([]stagedGenerationAlbum, 0)
	for rows.Next() {
		var entry stagedGenerationAlbum
		if err := rows.Scan(
			&entry.album.Path, &entry.album.Parent, &entry.album.Title,
			&entry.album.Description, &entry.date, &entry.endDate, &entry.album.Location,
			&entry.album.CoverKey, &entry.album.Depth, &entry.album.Featured,
			&entry.album.Source, &entry.tags,
		); err != nil {
			return nil, fmt.Errorf("scan staged album: %w", err)
		}
		albums = append(albums, entry)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate staged albums: %w", err)
	}
	return albums, nil
}

func publishGenerationPhoto(ctx context.Context, tx *sql.Tx, generationID string, entry stagedGenerationPhoto) error {
	photo := entry.photo
	filesystemAlbum := models.FilesystemAlbumPath(photo.SourcePath)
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
			storage_key, source_path, filesystem_album_path, original_key, thumbnail_key, source_fingerprint,
			generation_id, thumbnail_version, photo_id, title, alt_text, description,
			captured_at, location, content_type, byte_size, width, height, metadata
		) VALUES ($1, $2, $3, $1, $4, $5, $6, $7, $8, $9, $10, NULLIF($11, ''),
			NULLIF($12, '')::TIMESTAMPTZ, NULLIF($13, ''), $14, $15, $16, $17, $18)
		ON CONFLICT (original_key) DO UPDATE SET
			storage_key = EXCLUDED.storage_key,
			source_path = EXCLUDED.source_path,
			filesystem_album_path = EXCLUDED.filesystem_album_path,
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
			metadata = EXCLUDED.metadata,
			updated_at = NOW()
		RETURNING id
	`, photo.OriginalKey, photo.SourcePath, filesystemAlbum, photo.ThumbnailKey, photo.Fingerprint, generationID,
		photo.ThumbnailVersion, photo.ID, photo.Title, photo.Alt, photo.Description, formatTime(entry.capturedAt),
		photo.Location, photo.ContentType, photo.Size, photo.Width, photo.Height,
		entry.metadata,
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
	return nil
}

func publishGenerationAlbum(ctx context.Context, tx *sql.Tx, entry stagedGenerationAlbum) error {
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
		defaultAlbumSource(entry.album.Source), entry.tags)
	if err != nil {
		return fmt.Errorf("publish album %s: %w", entry.album.Path, err)
	}
	return nil
}

func linkGenerationPhotoAlbums(ctx context.Context, tx *sql.Tx, generationID string, entry stagedGenerationPhoto) error {
	var photoRowID int64
	if err := tx.QueryRowContext(ctx,
		"SELECT id FROM photos WHERE generation_id = $1 AND photo_id = $2",
		generationID, entry.photo.ID,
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
	return nil
}

func prunePublishedGenerationData(ctx context.Context, tx *sql.Tx, id, scopePath string) error {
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
		return nil
	}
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
	return nil
}

func pruneDeltaGenerationData(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM albums
		WHERE NOT EXISTS (SELECT 1 FROM photo_albums WHERE photo_albums.album_id = albums.id)
	`); err != nil {
		return fmt.Errorf("remove orphaned delta albums: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM tags
		WHERE NOT EXISTS (SELECT 1 FROM photo_tags WHERE photo_tags.tag_id = tags.id)
	`); err != nil {
		return fmt.Errorf("remove orphaned delta tags: %w", err)
	}
	return nil
}
