package httpserver

import (
	"context"
	"strings"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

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
	albumPath := photo.FilesystemAlbum
	if albumPath == "" {
		albumPath = models.FilesystemAlbumPath(photo.SourcePath)
	}
	return p.permitsAlbum(albumPath)
}

func (p accessPrincipal) permitsMedia(media models.Media) bool {
	albumPath := media.AlbumPath
	if albumPath == "" {
		albumPath = models.FilesystemAlbumPath(media.SourcePath)
	}
	return media.Featured || p.permitsAlbum(albumPath)
}

func filesystemAlbumPath(sourcePath string) string {
	return models.FilesystemAlbumPath(sourcePath)
}

func filesystemAlbumHierarchy(sourcePath string) []string {
	albumPath := models.FilesystemAlbumPath(sourcePath)
	if albumPath == "" {
		return []string{}
	}
	parts := strings.Split(albumPath, "/")
	hierarchy := make([]string, 0, len(parts))
	for index := range parts {
		hierarchy = append(hierarchy, strings.Join(parts[:index+1], "/"))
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
