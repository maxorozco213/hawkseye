package httpserver

import (
	"strings"

	"photo-portfolio/auth/internal/core/models"
)

func scopedPrincipal(rPrincipal accessPrincipal, ok bool) (accessPrincipal, bool) {
	return rPrincipal, ok && !rPrincipal.unrestricted && !rPrincipal.allAlbums
}

func (p accessPrincipal) permitsAlbum(albumPath string) bool {
	if p.unrestricted || p.allAlbums {
		return true
	}
	for permitted := range p.albums {
		if albumPath == permitted || strings.HasPrefix(albumPath, permitted+"/") {
			return true
		}
	}
	return false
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
	return p.permitsAlbum(photo.FilesystemAlbumPath)
}

func (p accessPrincipal) permitsMedia(media models.Media) bool {
	return media.Featured || p.permitsAlbum(media.AlbumPath)
}

func albumHierarchy(albumPath string) []string {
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
		for _, album := range albumHierarchy(photo.FilesystemAlbumPath) {
			if principal.canNavigateAlbum(album) {
				visibleAlbums = append(visibleAlbums, album)
			}
		}
	}
	photo.Albums = visibleAlbums
	photo.SourcePath = ""
	return photo
}
