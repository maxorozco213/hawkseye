package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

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

func (r *Repository) ListFeaturedPhotos(ctx context.Context) ([]models.CatalogPhoto, error) {
	settings, err := r.SiteSettings(ctx)
	if err != nil {
		return nil, err
	}
	photos, err := r.ListPhotos(ctx)
	if err != nil {
		return nil, err
	}
	if len(settings.FeaturedPhotos) == 0 {
		featured := make([]models.CatalogPhoto, 0)
		for _, photo := range photos {
			if photo.Featured {
				featured = append(featured, photo)
			}
		}
		return featured, nil
	}

	ranks := make(map[string]int, len(settings.FeaturedPhotos))
	for rank, selector := range settings.FeaturedPhotos {
		selector = strings.TrimSpace(selector)
		if selector != "" {
			ranks[selector] = rank
		}
	}
	type rankedPhoto struct {
		photo models.CatalogPhoto
		rank  int
	}
	ranked := make([]rankedPhoto, 0, len(photos))
	for _, photo := range photos {
		selectors := []string{
			photo.PhotoID,
			photo.SourcePath,
			photo.OriginalKey,
			photo.Key,
			strings.TrimPrefix(photo.OriginalKey, "library/"),
		}
		for _, selector := range selectors {
			if rank, ok := ranks[selector]; ok {
				ranked = append(ranked, rankedPhoto{photo: photo, rank: rank})
				break
			}
		}
	}
	sort.SliceStable(ranked, func(left, right int) bool { return ranked[left].rank < ranked[right].rank })
	result := make([]models.CatalogPhoto, 0, len(ranked))
	for _, entry := range ranked {
		result = append(result, entry.photo)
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

func searchPhotoFilter(query string) (string, []any) {
	terms := strings.Fields(strings.ToLower(query))
	if len(terms) == 0 {
		return "", nil
	}
	conditions := make([]string, 0, len(terms))
	args := make([]any, 0, len(terms))
	for index, term := range terms {
		parameter := fmt.Sprintf("$%d", index+1)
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
		SELECT original_key, thumbnail_key, content_type, byte_size,
			COALESCE(width, 0), COALESCE(height, 0), source_fingerprint, thumbnail_version
		FROM photos
		WHERE `
	if kind == "thumbnail" || kind == "thumb" {
		query += "thumbnail_key = $1"
	} else {
		query += "(original_key = $1 OR storage_key = $1)"
	}
	if err := r.db.QueryRowContext(ctx, query, key).Scan(
		&originalKey, &thumbnailKey, &contentType, &media.Size, &media.Width,
		&media.Height, &fingerprint, &thumbnailVersion,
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

func formatTime(value sql.NullTime) string {
	if !value.Valid {
		return ""
	}
	return value.Time.Format(time.RFC3339)
}
