package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"photo-portfolio/auth/internal/core/models"
)

var nonSlugCharacter = regexp.MustCompile(`[^a-z0-9]+`)

func (r *Repository) IndexPhotos(ctx context.Context, index models.PhotoIndex) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin photo index: %w", err)
	}
	defer tx.Rollback()

	if _, err := tx.ExecContext(ctx, `
		CREATE TEMP TABLE desired_photo_keys (
			storage_key TEXT PRIMARY KEY
		) ON COMMIT DROP
	`); err != nil {
		return fmt.Errorf("prepare authoritative photo index: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		CREATE TEMP TABLE desired_album_paths (
			path TEXT PRIMARY KEY
		) ON COMMIT DROP
	`); err != nil {
		return fmt.Errorf("prepare authoritative album index: %w", err)
	}
	for _, photo := range index.Photos {
		if _, err := tx.ExecContext(ctx,
			"INSERT INTO desired_photo_keys (storage_key) VALUES ($1) ON CONFLICT DO NOTHING",
			photo.Key,
		); err != nil {
			return fmt.Errorf("record desired photo %s: %w", photo.Key, err)
		}
	}
	for _, album := range index.Albums {
		if _, err := tx.ExecContext(ctx,
			"INSERT INTO desired_album_paths (path) VALUES ($1) ON CONFLICT DO NOTHING",
			album.Path,
		); err != nil {
			return fmt.Errorf("record desired album %s: %w", album.Path, err)
		}
	}

	albums := append([]models.CatalogAlbum(nil), index.Albums...)
	sort.Slice(albums, func(i, j int) bool {
		return strings.Count(albums[i].Path, "/") < strings.Count(albums[j].Path, "/")
	})
	for _, album := range albums {
		var parentID any
		if album.Parent != "" {
			var id int64
			if err := tx.QueryRowContext(ctx, "SELECT id FROM albums WHERE path = $1", album.Parent).Scan(&id); err != nil {
				return fmt.Errorf("find parent album %s: %w", album.Parent, err)
			}
			parentID = id
		}
		slug := album.Path[strings.LastIndex(album.Path, "/")+1:]
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO albums (parent_id, slug, path, title)
			VALUES ($1, $2, $3, $4)
			ON CONFLICT (path) DO UPDATE SET
				parent_id = EXCLUDED.parent_id,
				title = EXCLUDED.title,
				updated_at = NOW()
		`, parentID, slug, album.Path, album.Title); err != nil {
			return fmt.Errorf("index album %s: %w", album.Path, err)
		}
	}

	for _, photo := range index.Photos {
		metadata, err := json.Marshal(photo.Metadata)
		if err != nil {
			return fmt.Errorf("encode metadata for %s: %w", photo.Key, err)
		}

		var photoID int64
		if err := tx.QueryRowContext(ctx, `
			INSERT INTO photos (
				storage_key, title, alt_text, description, captured_at, location,
				content_type, byte_size, featured, metadata
			) VALUES ($1, $2, $3, NULLIF($4, ''), NULLIF($5, '')::TIMESTAMPTZ,
				NULLIF($6, ''), $7, $8, $9, $10)
			ON CONFLICT (storage_key) DO UPDATE SET
				title = EXCLUDED.title,
				alt_text = EXCLUDED.alt_text,
				description = EXCLUDED.description,
				captured_at = EXCLUDED.captured_at,
				location = EXCLUDED.location,
				content_type = EXCLUDED.content_type,
				byte_size = EXCLUDED.byte_size,
				featured = EXCLUDED.featured,
				metadata = EXCLUDED.metadata,
				updated_at = NOW()
			RETURNING id
		`, photo.Key, photo.Title, photo.Alt, photo.Description, photo.CapturedAt,
			photo.Location, photo.ContentType, photo.Size, photo.Featured, metadata,
		).Scan(&photoID); err != nil {
			return fmt.Errorf("index photo %s: %w", photo.Key, err)
		}

		if _, err := tx.ExecContext(ctx, "DELETE FROM photo_tags WHERE photo_id = $1", photoID); err != nil {
			return fmt.Errorf("clear tags for %s: %w", photo.Key, err)
		}
		for _, tag := range photo.Tags {
			slug := slugify(tag)
			var tagID int64
			if err := tx.QueryRowContext(ctx, `
				INSERT INTO tags (slug, name) VALUES ($1, $2)
				ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
				RETURNING id
			`, slug, tag).Scan(&tagID); err != nil {
				return fmt.Errorf("index tag %s: %w", tag, err)
			}
			if _, err := tx.ExecContext(ctx,
				"INSERT INTO photo_tags (photo_id, tag_id) VALUES ($1, $2)",
				photoID, tagID,
			); err != nil {
				return fmt.Errorf("link tag %s: %w", tag, err)
			}
		}

		if _, err := tx.ExecContext(ctx, "DELETE FROM photo_albums WHERE photo_id = $1", photoID); err != nil {
			return fmt.Errorf("clear albums for %s: %w", photo.Key, err)
		}
		for position, albumPath := range photo.Albums {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO photo_albums (photo_id, album_id, position)
				SELECT $1, id, $2 FROM albums WHERE path = $3
			`, photoID, position, albumPath); err != nil {
				return fmt.Errorf("link album %s: %w", albumPath, err)
			}
		}
	}

	if _, err := tx.ExecContext(ctx, `
		DELETE FROM photos
		WHERE NOT EXISTS (
			SELECT 1 FROM desired_photo_keys desired
			WHERE desired.storage_key = photos.storage_key
		)
	`); err != nil {
		return fmt.Errorf("remove stale photos: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM albums
		WHERE NOT EXISTS (
			SELECT 1 FROM desired_album_paths desired
			WHERE desired.path = albums.path
		)
	`); err != nil {
		return fmt.Errorf("remove stale albums: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM tags
		WHERE NOT EXISTS (
			SELECT 1 FROM photo_tags WHERE photo_tags.tag_id = tags.id
		)
	`); err != nil {
		return fmt.Errorf("remove orphaned tags: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit photo index: %w", err)
	}
	return nil
}

func (r *Repository) ListPhotos(ctx context.Context) ([]models.CatalogPhoto, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT
			p.storage_key, p.title, p.alt_text, COALESCE(p.description, ''),
			p.captured_at, COALESCE(p.location, ''), p.content_type, p.byte_size,
			p.featured, p.metadata,
			COALESCE((SELECT JSON_AGG(t.name ORDER BY t.name) FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.photo_id = p.id), '[]'::JSON),
			COALESCE((SELECT JSON_AGG(a.path ORDER BY pa.position, a.path) FROM photo_albums pa JOIN albums a ON a.id = pa.album_id WHERE pa.photo_id = p.id), '[]'::JSON),
			(SELECT COUNT(*) FROM photo_likes pl WHERE pl.photo_id = p.id)
		FROM photos p
		ORDER BY p.captured_at DESC NULLS LAST, p.id DESC
	`)
	if err != nil {
		return nil, fmt.Errorf("list photos: %w", err)
	}
	defer rows.Close()

	photos := make([]models.CatalogPhoto, 0)
	for rows.Next() {
		var photo models.CatalogPhoto
		var capturedAt sql.NullTime
		var metadata []byte
		var tags []byte
		var albums []byte
		if err := rows.Scan(
			&photo.Key, &photo.Title, &photo.Alt, &photo.Description,
			&capturedAt, &photo.Location, &photo.ContentType, &photo.Size,
			&photo.Featured, &metadata, &tags, &albums, &photo.Likes,
		); err != nil {
			return nil, fmt.Errorf("scan photo: %w", err)
		}
		if capturedAt.Valid {
			photo.CapturedAt = capturedAt.Time.Format(time.RFC3339)
		}
		if err := json.Unmarshal(metadata, &photo.Metadata); err != nil {
			return nil, fmt.Errorf("decode metadata for %s: %w", photo.Key, err)
		}
		if err := json.Unmarshal(tags, &photo.Tags); err != nil {
			return nil, fmt.Errorf("decode tags for %s: %w", photo.Key, err)
		}
		if err := json.Unmarshal(albums, &photo.Albums); err != nil {
			return nil, fmt.Errorf("decode albums for %s: %w", photo.Key, err)
		}
		photos = append(photos, photo)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate photos: %w", err)
	}
	return photos, nil
}

func slugify(value string) string {
	value = nonSlugCharacter.ReplaceAllString(strings.ToLower(strings.TrimSpace(value)), "-")
	value = strings.Trim(value, "-")
	if value == "" {
		return "untagged"
	}
	return value
}
