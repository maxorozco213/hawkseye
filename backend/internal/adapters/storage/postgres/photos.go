package postgres

import (
	"context"
	"crypto/md5"
	"database/sql"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"photo-portfolio/auth/internal/core/models"
)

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
		key := catalogOriginalKey(photo)
		if _, err := tx.ExecContext(ctx,
			"INSERT INTO desired_photo_keys (storage_key) VALUES ($1) ON CONFLICT DO NOTHING",
			key,
		); err != nil {
			return fmt.Errorf("record desired photo %s: %w", key, err)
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
	sort.SliceStable(albums, func(i, j int) bool {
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
			INSERT INTO albums (
				parent_id, slug, path, title, description, date, end_date, location,
				cover_key, depth, featured, source, tags
			) VALUES ($1, $2, $3, $4, NULLIF($5, ''), NULLIF($6, '')::TIMESTAMPTZ,
				NULLIF($7, '')::TIMESTAMPTZ, NULLIF($8, ''), $9, $10, $11, $12, $13)
			ON CONFLICT (path) DO UPDATE SET
				parent_id = EXCLUDED.parent_id,
				title = EXCLUDED.title,
				description = EXCLUDED.description,
				date = EXCLUDED.date,
				end_date = EXCLUDED.end_date,
				location = EXCLUDED.location,
				cover_key = EXCLUDED.cover_key,
				depth = EXCLUDED.depth,
				featured = EXCLUDED.featured,
				source = EXCLUDED.source,
				tags = EXCLUDED.tags,
				updated_at = NOW()
			`, parentID, slug, album.Path, album.Title, album.Description, album.Date,
			album.EndDate, album.Location, album.CoverKey, album.Depth, album.Featured,
			defaultAlbumSource(album.Source), jsonValue(album.Tags, "[]")); err != nil {
			return fmt.Errorf("index album %s: %w", album.Path, err)
		}
	}

	for _, photo := range index.Photos {
		metadata, err := json.Marshal(photo.Metadata)
		if err != nil {
			return fmt.Errorf("encode metadata for %s: %w", photo.Key, err)
		}
		originalKey := catalogOriginalKey(photo)
		sourcePath := photo.SourcePath
		if sourcePath == "" {
			sourcePath = strings.TrimPrefix(originalKey, "library/")
		}
		filesystemAlbum := models.FilesystemAlbumPath(sourcePath)
		thumbnailKey := photo.ThumbnailKey
		if thumbnailKey == "" {
			thumbnailKey = originalKey
		}
		photoIdentity := photo.PhotoID
		if photoIdentity == "" {
			photoIdentity = fmt.Sprintf("legacy-%x", md5.Sum([]byte(originalKey)))
		}
		var photoRowID int64
		if err := tx.QueryRowContext(ctx, `
			INSERT INTO photos (
				storage_key, source_path, filesystem_album_path, original_key, thumbnail_key, source_fingerprint,
				generation_id, thumbnail_version, photo_id, title, alt_text, description,
				captured_at, location, content_type, byte_size, width, height, metadata
			) VALUES ($1, $2, $3, $1, $4, $5, 'legacy', $6, $7, $8, $9, NULLIF($10, ''),
				NULLIF($11, '')::TIMESTAMPTZ, NULLIF($12, ''), $13, $14, $15, $16, $17)
			ON CONFLICT (storage_key) DO UPDATE SET
				source_path = EXCLUDED.source_path,
				filesystem_album_path = EXCLUDED.filesystem_album_path,
				original_key = EXCLUDED.original_key,
				thumbnail_key = EXCLUDED.thumbnail_key,
				source_fingerprint = EXCLUDED.source_fingerprint,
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
		`, originalKey, sourcePath, filesystemAlbum, thumbnailKey, photo.Fingerprint, photo.ThumbnailVersion,
			photoIdentity, photo.Title, photo.Alt, photo.Description, photo.CapturedAt,
			photo.Location, photo.ContentType, photo.Size, photo.Width, photo.Height,
			metadata,
		).Scan(&photoRowID); err != nil {
			return fmt.Errorf("index photo %s: %w", originalKey, err)
		}

		if _, err := tx.ExecContext(ctx, "DELETE FROM photo_tags WHERE photo_id = $1", photoRowID); err != nil {
			return fmt.Errorf("clear tags for %s: %w", originalKey, err)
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
				photoRowID, tagID,
			); err != nil {
				return fmt.Errorf("link tag %s: %w", tag, err)
			}
		}

		if _, err := tx.ExecContext(ctx, "DELETE FROM photo_albums WHERE photo_id = $1", photoRowID); err != nil {
			return fmt.Errorf("clear albums for %s: %w", originalKey, err)
		}
		for position, albumPath := range photo.Albums {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO photo_albums (photo_id, album_id, position)
				SELECT $1, id, $2 FROM albums WHERE path = $3
			`, photoRowID, position, albumPath); err != nil {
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

	if index.FeaturedTitle != "" || index.FeaturedSubtitle != "" || index.FeaturedPhotos != nil {
		settings := models.SiteSettings{
			FeaturedTitle:    index.FeaturedTitle,
			FeaturedSubtitle: index.FeaturedSubtitle,
			FeaturedPhotos:   index.FeaturedPhotos,
		}
		if settings.FeaturedTitle == "" {
			settings.FeaturedTitle = "Featured"
		}
		if settings.FeaturedSubtitle == "" {
			settings.FeaturedSubtitle = "A little bit of this, a little bit of that."
		}
		settingsJSON, _ := json.Marshal(settings)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO site_settings (name, value) VALUES ('featured', $1)
			ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
		`, settingsJSON); err != nil {
			return fmt.Errorf("index featured settings: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1
	`); err != nil {
		return fmt.Errorf("advance catalog revision: %w", err)
	}

	if err := refreshAlbumThumbnailPools(ctx, tx); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit photo index: %w", err)
	}
	return nil
}

func (r *Repository) CatalogManifest(ctx context.Context) (models.CatalogManifest, error) {
	var manifest models.CatalogManifest
	if err := r.db.QueryRowContext(ctx, "SELECT revision FROM catalog_revision WHERE id = 1").Scan(&manifest.Revision); err != nil {
		return models.CatalogManifest{}, fmt.Errorf("load catalog revision: %w", err)
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT source_path, original_key, thumbnail_key, source_fingerprint, thumbnail_version
		FROM photos
		WHERE source_path <> ''
		ORDER BY source_path
	`)
	if err != nil {
		return models.CatalogManifest{}, fmt.Errorf("load catalog manifest: %w", err)
	}
	defer rows.Close()
	manifest.Photos = make([]models.CatalogManifestEntry, 0)
	for rows.Next() {
		var entry models.CatalogManifestEntry
		if err := rows.Scan(&entry.SourcePath, &entry.OriginalKey, &entry.ThumbnailKey, &entry.Fingerprint, &entry.ThumbnailVersion); err != nil {
			return models.CatalogManifest{}, fmt.Errorf("scan catalog manifest: %w", err)
		}
		manifest.Photos = append(manifest.Photos, entry)
	}
	if err := rows.Err(); err != nil {
		return models.CatalogManifest{}, fmt.Errorf("iterate catalog manifest: %w", err)
	}
	return manifest, nil
}

func (r *Repository) ListPhotos(ctx context.Context) ([]models.CatalogPhoto, error) {
	return r.listPhotos(ctx, "", nil)
}

func (r *Repository) ListPhotosPage(ctx context.Context, limit, offset int) ([]models.CatalogPhoto, error) {
	return r.listPhotosPage(ctx, "", nil, limit, offset)
}

func (r *Repository) ListPhotosInDirectory(ctx context.Context, path string) ([]models.CatalogPhoto, error) {
	if path == "" {
		return r.ListPhotos(ctx)
	}
	if path == "." {
		return r.listPhotos(ctx, "POSITION('/' IN p.source_path) = 0", nil)
	}
	return r.listPhotos(ctx, "p.source_path = $1 OR p.source_path LIKE $2", []any{path, path + "/%"})
}

func (r *Repository) listPhotos(ctx context.Context, where string, args []any) ([]models.CatalogPhoto, error) {
	return r.listPhotosPage(ctx, where, args, 0, 0)
}

func (r *Repository) listPhotosPage(ctx context.Context, where string, args []any, limit, offset int) ([]models.CatalogPhoto, error) {
	return r.listPhotosPageOrdered(ctx, where, args, limit, offset, "p.captured_at DESC NULLS LAST, p.id DESC")
}

func (r *Repository) ListRecentPhotos(ctx context.Context, albums []string) ([]models.CatalogPhoto, error) {
	var where string
	var args []any
	if albums != nil {
		var err error
		where, args, err = scopedPhotoFilter(albums)
		if err != nil {
			return nil, err
		}
	}
	return r.listPhotosPageOrdered(ctx, where, args, 100, 0, "p.captured_at DESC NULLS LAST, p.id DESC")
}

func (r *Repository) listPhotosPageOrdered(ctx context.Context, where string, args []any, limit, offset int, order string) ([]models.CatalogPhoto, error) {
	query := `
		SELECT
			p.id, p.photo_id, p.storage_key, p.source_path, p.filesystem_album_path, p.original_key,
			p.thumbnail_key, p.source_fingerprint, p.generation_id, p.thumbnail_version,
			p.title, p.alt_text, COALESCE(p.description, ''), p.captured_at,
			COALESCE(p.location, ''), p.content_type, p.byte_size,
			COALESCE(p.width, 0), COALESCE(p.height, 0), p.metadata,
			COALESCE((SELECT JSON_AGG(t.name ORDER BY t.name) FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.photo_id = p.id), '[]'::JSON),
			COALESCE((SELECT JSON_AGG(a.path ORDER BY pa.position, a.path) FROM photo_albums pa JOIN albums a ON a.id = pa.album_id WHERE pa.photo_id = p.id), '[]'::JSON),
			(SELECT COUNT(*) FROM photo_likes pl WHERE pl.photo_id = p.id)
		FROM photos p
	`
	if where != "" {
		query += " WHERE " + where
	}
	query += " ORDER BY " + order
	queryArgs := append([]any(nil), args...)
	if limit > 0 {
		query += fmt.Sprintf(" LIMIT $%d OFFSET $%d", len(queryArgs)+1, len(queryArgs)+2)
		queryArgs = append(queryArgs, limit, offset)
	}
	rows, err := r.db.QueryContext(ctx, query, queryArgs...)
	if err != nil {
		return nil, fmt.Errorf("list photos: %w", err)
	}
	defer rows.Close()

	photos := make([]models.CatalogPhoto, 0)
	for rows.Next() {
		var photo models.CatalogPhoto
		var capturedAt sql.NullTime
		var metadata, tags, albums []byte
		if err := rows.Scan(
			&photo.ID, &photo.PhotoID, &photo.Key, &photo.SourcePath, &photo.FilesystemAlbumPath, &photo.OriginalKey,
			&photo.ThumbnailKey, &photo.Fingerprint, &photo.GenerationID, &photo.ThumbnailVersion,
			&photo.Title, &photo.Alt, &photo.Description, &capturedAt, &photo.Location,
			&photo.ContentType, &photo.Size, &photo.Width, &photo.Height, &metadata,
			&tags, &albums, &photo.Likes,
		); err != nil {
			return nil, fmt.Errorf("scan photo: %w", err)
		}
		if photo.OriginalKey == "" {
			photo.OriginalKey = photo.Key
		}
		if photo.Key == "" {
			photo.Key = photo.OriginalKey
		}
		photo.CapturedAt = formatTime(capturedAt)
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

func catalogOriginalKey(photo models.CatalogPhoto) string {
	if photo.OriginalKey != "" {
		return photo.OriginalKey
	}
	return photo.Key
}

func jsonValue(value any, fallback string) []byte {
	encoded, err := json.Marshal(value)
	if err != nil || string(encoded) == "null" {
		return []byte(fallback)
	}
	return encoded
}
