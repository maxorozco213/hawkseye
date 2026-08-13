package httpserver

import (
	"context"
	"path"
	"regexp"
	"strings"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

var nonAlbumSlugCharacter = regexp.MustCompile(`[^a-z0-9]+`)

func scopedPrincipal(rPrincipal accessPrincipal, ok bool) (accessPrincipal, bool) {
	return rPrincipal, ok && !rPrincipal.unrestricted
}

func (p accessPrincipal) permitsAlbum(albumPath string) bool {
	if p.unrestricted {
		return true
	}
	_, ok := p.albums[albumPath]
	return ok
}

func (p accessPrincipal) canNavigateAlbum(albumPath string) bool {
	if p.permitsAlbum(albumPath) {
		return true
	}
	for permitted := range p.albums {
		if strings.HasPrefix(permitted, albumPath+"/") {
			return true
		}
	}
	return false
}

func (p accessPrincipal) permitsPhoto(photo models.CatalogPhoto) bool {
	return p.permitsAlbum(filesystemAlbumPath(photo.SourcePath))
}

func (p accessPrincipal) permitsMedia(media models.Media) bool {
	return media.Featured || p.permitsAlbum(filesystemAlbumPath(media.SourcePath))
}

func filesystemAlbumPath(sourcePath string) string {
	hierarchy := filesystemAlbumHierarchy(sourcePath)
	if len(hierarchy) == 0 {
		return ""
	}
	return hierarchy[len(hierarchy)-1]
}

func filesystemAlbumHierarchy(sourcePath string) []string {
	directory := path.Dir(strings.TrimPrefix(sourcePath, "/"))
	if directory == "." || directory == "/" || directory == "" {
		return []string{}
	}
	parts := strings.Split(strings.Trim(directory, "/"), "/")
	hierarchy := make([]string, 0, len(parts))
	slugs := make([]string, 0, len(parts))
	for _, part := range parts {
		slug := nonAlbumSlugCharacter.ReplaceAllString(strings.ToLower(strings.TrimSpace(part)), "-")
		slug = strings.Trim(slug, "-")
		if slug == "" {
			slug = "untitled"
		}
		slugs = append(slugs, slug)
		hierarchy = append(hierarchy, strings.Join(slugs, "/"))
	}
	return hierarchy
}

func filterScopedPhotos(photos []models.CatalogPhoto, principal accessPrincipal) []models.CatalogPhoto {
	filtered := make([]models.CatalogPhoto, 0, len(photos))
	for _, photo := range photos {
		if !principal.permitsPhoto(photo) {
			continue
		}
		filtered = append(filtered, sanitizeScopedPhoto(photo, principal))
	}
	return filtered
}

func sanitizeScopedPhotos(photos []models.CatalogPhoto, principal accessPrincipal) []models.CatalogPhoto {
	result := make([]models.CatalogPhoto, 0, len(photos))
	for _, photo := range photos {
		result = append(result, sanitizeScopedPhoto(photo, principal))
	}
	return result
}

func sanitizeScopedPhoto(photo models.CatalogPhoto, principal accessPrincipal) models.CatalogPhoto {
	visibleAlbums := make([]string, 0)
	if principal.permitsPhoto(photo) {
		for _, album := range filesystemAlbumHierarchy(photo.SourcePath) {
			if principal.canNavigateAlbum(album) {
				visibleAlbums = append(visibleAlbums, album)
			}
		}
	}
	photo.Albums = visibleAlbums
	return photo
}

func filterScopedAlbums(
	ctx context.Context,
	catalog interfaces.PortfolioCatalog,
	albums []models.CatalogAlbum,
	principal accessPrincipal,
) ([]models.CatalogAlbum, error) {
	photos, err := catalog.ListPhotos(ctx)
	if err != nil {
		return nil, err
	}
	photoCounts := make(map[string]int)
	permittedCoverKeys := make(map[string]struct{})
	for _, photo := range photos {
		albumPath := filesystemAlbumPath(photo.SourcePath)
		if !principal.permitsAlbum(albumPath) {
			continue
		}
		photoCounts[albumPath]++
		for _, key := range []string{photo.Key, photo.OriginalKey, photo.ThumbnailKey} {
			if key != "" {
				permittedCoverKeys[key] = struct{}{}
			}
		}
	}

	visible := make([]models.CatalogAlbum, 0, len(albums))
	for _, album := range albums {
		if !principal.canNavigateAlbum(album.Path) {
			continue
		}
		if !principal.permitsAlbum(album.Path) {
			album.Description = ""
			album.Date = ""
			album.EndDate = ""
			album.Location = ""
			album.CoverKey = ""
			album.PhotoCount = 0
			album.Featured = false
			album.Tags = nil
		} else {
			album.PhotoCount = photoCounts[album.Path]
			if _, ok := permittedCoverKeys[album.CoverKey]; !ok {
				album.CoverKey = ""
			}
		}
		visible = append(visible, album)
	}
	return visible, nil
}
