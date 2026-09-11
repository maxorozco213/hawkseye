package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"

	"photo-portfolio/auth/internal/core/models"
)

func (r *Repository) ListAlbums(ctx context.Context) ([]models.CatalogAlbum, error) {
	return r.listAlbums(ctx, "", nil)
}

func (r *Repository) FindAlbum(ctx context.Context, path string) (models.CatalogAlbum, error) {
	albums, err := r.listAlbums(ctx, "a.path = $1", []any{path})
	if err != nil {
		return models.CatalogAlbum{}, err
	}
	if len(albums) == 0 {
		return models.CatalogAlbum{}, models.ErrNotFound
	}
	return albums[0], nil
}

func (r *Repository) ListAlbumChildren(ctx context.Context, path string) ([]models.CatalogAlbum, error) {
	return r.listAlbums(ctx, "parent.path = $1", []any{path})
}

func (r *Repository) ListScopedAlbums(ctx context.Context, albumPaths []string) ([]models.CatalogAlbum, error) {
	permissions, err := json.Marshal(albumPaths)
	if err != nil {
		return nil, fmt.Errorf("encode scoped albums: %w", err)
	}
	rows, err := r.db.QueryContext(ctx, `
		WITH permitted(path) AS (
			SELECT jsonb_array_elements_text($1::jsonb)
		), album_access AS (
			SELECT a.id,
				EXISTS (
					SELECT 1 FROM permitted granted
					WHERE a.path = granted.path OR a.path LIKE granted.path || '/%'
				) AS full_access,
				EXISTS (
					SELECT 1 FROM permitted granted
					WHERE granted.path LIKE a.path || '/%'
				) AS navigation_access
			FROM albums a
		)
		SELECT
			a.id, a.path, a.title, COALESCE(parent.path, ''),
			CASE WHEN access.full_access THEN COALESCE(a.description, '') ELSE '' END,
			CASE WHEN access.full_access THEN a.date ELSE NULL END,
			CASE WHEN access.full_access THEN a.end_date ELSE NULL END,
			CASE WHEN access.full_access THEN COALESCE(a.location, '') ELSE '' END,
			COALESCE(
				(
					SELECT a.cover_key FROM photos configured_cover
					WHERE (configured_cover.thumbnail_key = a.cover_key OR configured_cover.original_key = a.cover_key OR configured_cover.storage_key = a.cover_key)
						AND EXISTS (
							SELECT 1 FROM permitted granted
							WHERE configured_cover.filesystem_album_path = granted.path
								OR configured_cover.filesystem_album_path LIKE granted.path || '/%'
						)
					LIMIT 1
				),
				(
					SELECT fallback_cover.thumbnail_key
					FROM photo_albums membership
					JOIN photos fallback_cover ON fallback_cover.id = membership.photo_id
					WHERE membership.album_id = a.id
						AND fallback_cover.thumbnail_key <> ''
						AND EXISTS (
							SELECT 1 FROM permitted granted
							WHERE fallback_cover.filesystem_album_path = granted.path
								OR fallback_cover.filesystem_album_path LIKE granted.path || '/%'
						)
					ORDER BY fallback_cover.source_path, fallback_cover.id
					LIMIT 1
				),
				''
			),
			a.depth,
			CASE WHEN access.full_access THEN a.featured ELSE FALSE END,
			COALESCE(a.source, 'filesystem'),
			CASE WHEN access.full_access THEN a.tags ELSE '[]'::jsonb END,
			(
				SELECT COUNT(*)
				FROM photo_albums membership
				JOIN photos visible_photo ON visible_photo.id = membership.photo_id
				WHERE membership.album_id = a.id
					AND EXISTS (
						SELECT 1 FROM permitted granted
						WHERE visible_photo.filesystem_album_path = granted.path
							OR visible_photo.filesystem_album_path LIKE granted.path || '/%'
					)
			)
		FROM albums a
		LEFT JOIN albums parent ON parent.id = a.parent_id
		JOIN album_access access ON access.id = a.id
		WHERE access.full_access OR access.navigation_access
		ORDER BY a.depth, LOWER(a.title), a.path
	`, string(permissions))
	if err != nil {
		return nil, fmt.Errorf("list scoped albums: %w", err)
	}
	defer rows.Close()

	albums := make([]models.CatalogAlbum, 0)
	for rows.Next() {
		var album models.CatalogAlbum
		var date, endDate sql.NullTime
		var tags []byte
		if err := rows.Scan(
			&album.ID, &album.Path, &album.Title, &album.Parent, &album.Description,
			&date, &endDate, &album.Location, &album.CoverKey, &album.Depth,
			&album.Featured, &album.Source, &tags, &album.PhotoCount,
		); err != nil {
			return nil, fmt.Errorf("scan scoped album: %w", err)
		}
		album.Date = formatTime(date)
		album.EndDate = formatTime(endDate)
		if err := json.Unmarshal(tags, &album.Tags); err != nil {
			return nil, fmt.Errorf("decode tags for scoped album %s: %w", album.Path, err)
		}
		albums = append(albums, album)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate scoped albums: %w", err)
	}
	return albums, nil
}

func (r *Repository) listAlbums(ctx context.Context, where string, args []any) ([]models.CatalogAlbum, error) {
	query := `
		SELECT
			a.id, a.path, a.title, COALESCE(parent.path, ''),
			COALESCE(a.description, ''), a.date, a.end_date,
			COALESCE(a.location, ''), COALESCE(a.cover_key, ''), a.depth,
			a.featured, COALESCE(a.source, 'filesystem'), a.tags,
			(SELECT COUNT(*) FROM photo_albums pa WHERE pa.album_id = a.id)
		FROM albums a
		LEFT JOIN albums parent ON parent.id = a.parent_id
	`
	if where != "" {
		query += " WHERE " + where
	}
	query += " ORDER BY a.depth, LOWER(a.title), a.path"
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list albums: %w", err)
	}
	defer rows.Close()

	albums := make([]models.CatalogAlbum, 0)
	for rows.Next() {
		var album models.CatalogAlbum
		var date, endDate sql.NullTime
		var tags []byte
		if err := rows.Scan(
			&album.ID, &album.Path, &album.Title, &album.Parent, &album.Description,
			&date, &endDate, &album.Location, &album.CoverKey, &album.Depth,
			&album.Featured, &album.Source, &tags, &album.PhotoCount,
		); err != nil {
			return nil, fmt.Errorf("scan album: %w", err)
		}
		album.Date = formatTime(date)
		album.EndDate = formatTime(endDate)
		if err := json.Unmarshal(tags, &album.Tags); err != nil {
			return nil, fmt.Errorf("decode tags for album %s: %w", album.Path, err)
		}
		albums = append(albums, album)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate albums: %w", err)
	}
	return albums, nil
}

func (r *Repository) ListAlbumPhotos(ctx context.Context, path string) ([]models.CatalogPhoto, error) {
	return r.listPhotos(ctx, `EXISTS (
		SELECT 1 FROM photo_albums pa
		JOIN albums album ON album.id = pa.album_id
		WHERE pa.photo_id = p.id AND album.path = $1
	) AND NOT EXISTS (
		SELECT 1 FROM photo_albums child_pa
		JOIN albums child ON child.id = child_pa.album_id
		WHERE child_pa.photo_id = p.id AND child.path LIKE $1 || '/%'
	)`, []any{path})
}

func (r *Repository) ListAlbumPhotosPage(ctx context.Context, path string, limit, offset int) ([]models.CatalogPhoto, error) {
	return r.listPhotosPage(ctx, `EXISTS (
		SELECT 1 FROM photo_albums pa
		JOIN albums album ON album.id = pa.album_id
		WHERE pa.photo_id = p.id AND album.path = $1
	) AND NOT EXISTS (
		SELECT 1 FROM photo_albums child_pa
		JOIN albums child ON child.id = child_pa.album_id
		WHERE child_pa.photo_id = p.id AND child.path LIKE $1 || '/%'
	)`, []any{path}, limit, offset)
}

func (r *Repository) SiteSettings(ctx context.Context) (models.SiteSettings, error) {
	var contents []byte
	if err := r.db.QueryRowContext(ctx,
		"SELECT value FROM site_settings WHERE name = 'featured'").Scan(&contents); err != nil {
		if err == sql.ErrNoRows {
			return models.DefaultSiteSettings(), nil
		}
		return models.SiteSettings{}, fmt.Errorf("load site settings: %w", err)
	}
	settings := models.DefaultSiteSettings()
	if err := json.Unmarshal(contents, &settings); err != nil {
		return models.SiteSettings{}, fmt.Errorf("decode site settings: %w", err)
	}
	if settings.FeaturedTitle == "" {
		settings.FeaturedTitle = "Featured"
	}
	if settings.FeaturedSubtitle == "" {
		settings.FeaturedSubtitle = "A little bit of this, a little bit of that."
	}
	return settings, nil
}

func (r *Repository) UpdateSiteSettings(ctx context.Context, settings models.SiteSettings) error {
	contents, err := json.Marshal(settings)
	if err != nil {
		return fmt.Errorf("encode site settings: %w", err)
	}
	if _, err := r.db.ExecContext(ctx, `
		INSERT INTO site_settings (name, value) VALUES ('featured', $1)
		ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
	`, contents); err != nil {
		return fmt.Errorf("update site settings: %w", err)
	}
	return nil
}

func (r *Repository) ListFeaturedPhotos(ctx context.Context) ([]models.CatalogPhoto, error) {
	settings, err := r.SiteSettings(ctx)
	if err != nil {
		return nil, err
	}
	featuredPaths, err := json.Marshal(settings.FeaturedPhotos)
	if err != nil {
		return nil, fmt.Errorf("encode featured photo paths: %w", err)
	}
	photos, err := r.listPhotos(ctx,
		"p.source_path IN (SELECT jsonb_array_elements_text($1::jsonb))",
		[]any{string(featuredPaths)},
	)
	if err != nil {
		return nil, err
	}
	bySourcePath := make(map[string]models.CatalogPhoto, len(photos))
	for _, photo := range photos {
		bySourcePath[photo.SourcePath] = photo
	}
	result := make([]models.CatalogPhoto, 0, len(settings.FeaturedPhotos))
	seen := make(map[string]struct{}, len(settings.FeaturedPhotos))
	for _, sourcePath := range settings.FeaturedPhotos {
		if sourcePath == "" {
			continue
		}
		if _, ok := seen[sourcePath]; ok {
			continue
		}
		seen[sourcePath] = struct{}{}
		if photo, ok := bySourcePath[sourcePath]; ok {
			result = append(result, photo)
		}
	}
	return result, nil
}

func (r *Repository) SearchPhotos(ctx context.Context, query string) ([]models.CatalogPhoto, error) {
	where, args := searchPhotoFilter(query)
	return r.listPhotos(ctx, where, args)
}

func (r *Repository) SearchPhotosPage(ctx context.Context, query string, limit, offset int) ([]models.CatalogPhoto, error) {
	where, args := searchPhotoFilter(query)
	return r.listPhotosPage(ctx, where, args, limit, offset)
}

func (r *Repository) ListScopedPhotosPage(ctx context.Context, albums []string, limit, offset int) ([]models.CatalogPhoto, error) {
	where, args, err := scopedPhotoFilter(albums)
	if err != nil {
		return nil, err
	}
	return r.listPhotosPage(ctx, where, args, limit, offset)
}

func (r *Repository) ListScopedAlbumPhotosPage(ctx context.Context, albums []string, albumPath string, limit, offset int) ([]models.CatalogPhoto, error) {
	where, args, err := scopedPhotoFilter(albums)
	if err != nil {
		return nil, err
	}
	where += " AND p.filesystem_album_path = $2"
	args = append(args, albumPath)
	return r.listPhotosPage(ctx, where, args, limit, offset)
}

func (r *Repository) SearchScopedPhotosPage(ctx context.Context, albums []string, query string, limit, offset int) ([]models.CatalogPhoto, error) {
	where, args, err := scopedPhotoFilter(albums)
	if err != nil {
		return nil, err
	}
	searchWhere, searchArgs := searchPhotoFilterAt(query, len(args))
	if searchWhere != "" {
		where += " AND " + searchWhere
		args = append(args, searchArgs...)
	}
	return r.listPhotosPage(ctx, where, args, limit, offset)
}

func scopedPhotoFilter(albums []string) (string, []any, error) {
	permissions, err := json.Marshal(albums)
	if err != nil {
		return "", nil, fmt.Errorf("encode scoped photo albums: %w", err)
	}
	return `EXISTS (
		SELECT 1 FROM jsonb_array_elements_text($1::jsonb) granted(path)
		WHERE p.filesystem_album_path = granted.path
			OR p.filesystem_album_path LIKE granted.path || '/%'
	)`, []any{string(permissions)}, nil
}

func searchPhotoFilter(query string) (string, []any) {
	return searchPhotoFilterAt(query, 0)
}

func searchPhotoFilterAt(query string, parameterOffset int) (string, []any) {
	terms := strings.Fields(strings.ToLower(query))
	if len(terms) == 0 {
		return "", nil
	}
	conditions := make([]string, 0, len(terms))
	args := make([]any, 0, len(terms))
	for index, term := range terms {
		parameter := fmt.Sprintf("$%d", parameterOffset+index+1)
		conditions = append(conditions, fmt.Sprintf(`(
			LOWER(COALESCE(p.title, '')) LIKE %s OR
			LOWER(COALESCE(p.alt_text, '')) LIKE %s OR
			LOWER(COALESCE(p.description, '')) LIKE %s OR
			LOWER(COALESCE(p.location, '')) LIKE %s OR
			LOWER(COALESCE(p.source_path, '')) LIKE %s OR
			LOWER(COALESCE(p.metadata::text, '')) LIKE %s OR
			EXISTS (SELECT 1 FROM photo_tags search_pt JOIN tags search_tag ON search_tag.id = search_pt.tag_id WHERE search_pt.photo_id = p.id AND LOWER(search_tag.name) LIKE %s) OR
			EXISTS (SELECT 1 FROM photo_albums search_pa JOIN albums search_album ON search_album.id = search_pa.album_id WHERE search_pa.photo_id = p.id AND LOWER(search_album.path) LIKE %s)
		)`, parameter, parameter, parameter, parameter, parameter, parameter, parameter, parameter))
		args = append(args, "%"+term+"%")
	}
	return strings.Join(conditions, " AND "), args
}

func (r *Repository) LookupMedia(ctx context.Context, kind, key string) (models.Media, error) {
	var media models.Media
	var originalKey, thumbnailKey string
	var contentType string
	var fingerprint, thumbnailVersion string
	query := `
		SELECT original_key, thumbnail_key, filesystem_album_path,
			COALESCE((SELECT (value -> 'photos') ? p.source_path FROM site_settings WHERE name = 'featured'), FALSE),
			content_type, byte_size, COALESCE(width, 0), COALESCE(height, 0),
			source_fingerprint, thumbnail_version
		FROM photos p
		WHERE `
	if kind == "thumbnail" || kind == "thumb" {
		query += "thumbnail_key = $1"
	} else {
		query += "(original_key = $1 OR storage_key = $1)"
	}
	if err := r.db.QueryRowContext(ctx, query, key).Scan(
		&originalKey, &thumbnailKey, &media.AlbumPath, &media.Featured,
		&contentType, &media.Size, &media.Width, &media.Height, &fingerprint, &thumbnailVersion,
	); err != nil {
		if err == sql.ErrNoRows {
			return models.Media{}, models.ErrNotFound
		}
		return models.Media{}, fmt.Errorf("lookup media %s: %w", key, err)
	}
	media.OriginalKey = originalKey
	media.ThumbnailKey = thumbnailKey
	media.ContentType = contentType
	if kind == "thumbnail" || kind == "thumb" {
		media.ContentType = "image/webp"
	}
	media.ETag = fmt.Sprintf(`"%s:%s"`, fingerprint, thumbnailVersion)
	return media, nil
}
