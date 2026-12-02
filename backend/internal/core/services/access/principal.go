// Package access decides what a signed-in viewer may see: the owner sees
// everything, and album grants see only their album subtrees.
package access

import (
	"context"
	"sort"
	"strings"

	"photo-portfolio/auth/internal/core/models"
)

// Principal is an authenticated viewer.
type Principal struct {
	name string
	// unrestricted is reserved for the SITE_PASSWORD owner/admin credential.
	unrestricted bool
	// allAlbums grants portfolio-wide read access without operator access.
	allAlbums bool
	homeOnly  bool
	albums    map[string]struct{}
}

// Owner is the unrestricted site owner, who may also use operator routes.
func Owner() Principal {
	return Principal{name: "owner", unrestricted: true}
}

// FromGrant builds the principal a configured access grant signs in as.
func FromGrant(grant Grant) Principal {
	albums := make(map[string]struct{}, len(grant.Albums))
	for _, album := range grant.Albums {
		albums[album] = struct{}{}
	}
	return Principal{
		name:      grant.Name,
		allAlbums: grant.AllAlbums,
		homeOnly:  grant.HomeOnly,
		albums:    albums,
	}
}

// AlbumViewer is a principal limited to the given album subtrees.
func AlbumViewer(name string, albums ...string) Principal {
	return FromGrant(Grant{Name: name, Albums: albums})
}

func (p Principal) Name() string { return p.name }

// Unrestricted reports whether p is the owner.
func (p Principal) Unrestricted() bool { return p.unrestricted }

// AllAlbums reports whether p may read every album without operator access.
func (p Principal) AllAlbums() bool { return p.allAlbums }

// HomeOnly reports whether p may see only the featured home page.
func (p Principal) HomeOnly() bool { return p.homeOnly }

// Scoped reports whether p sees a filtered portfolio.
func (p Principal) Scoped() bool { return !p.unrestricted && !p.allAlbums }

// AlbumPaths returns the granted album roots in sorted order.
func (p Principal) AlbumPaths() []string {
	paths := make([]string, 0, len(p.albums))
	for album := range p.albums {
		paths = append(paths, album)
	}
	sort.Strings(paths)
	return paths
}

// PermitsAlbum reports whether albumPath is inside a granted subtree.
func (p Principal) PermitsAlbum(albumPath string) bool {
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

// CanNavigateAlbum reports whether albumPath is permitted or is an ancestor
// of a permitted album, so the viewer can browse down to it.
func (p Principal) CanNavigateAlbum(albumPath string) bool {
	if p.PermitsAlbum(albumPath) {
		return true
	}
	for permitted := range p.albums {
		if strings.HasPrefix(permitted, albumPath+"/") {
			return true
		}
	}
	return false
}

func (p Principal) PermitsPhoto(photo models.CatalogPhoto) bool {
	return p.PermitsAlbum(photo.FilesystemAlbumPath)
}

// PermitsMedia allows featured media to everyone, and other media only
// inside a permitted album.
func (p Principal) PermitsMedia(media models.Media) bool {
	return media.Featured || p.PermitsAlbum(media.AlbumPath)
}

// Sanitize hides source paths and any album memberships p cannot navigate.
func (p Principal) Sanitize(photos []models.CatalogPhoto) []models.CatalogPhoto {
	result := make([]models.CatalogPhoto, 0, len(photos))
	for _, photo := range photos {
		result = append(result, p.sanitizePhoto(photo))
	}
	return result
}

func (p Principal) sanitizePhoto(photo models.CatalogPhoto) models.CatalogPhoto {
	visibleAlbums := make([]string, 0)
	if p.PermitsPhoto(photo) {
		for _, album := range albumHierarchy(photo.FilesystemAlbumPath) {
			if p.CanNavigateAlbum(album) {
				visibleAlbums = append(visibleAlbums, album)
			}
		}
	}
	photo.Albums = visibleAlbums
	photo.SourcePath = ""
	return photo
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

type principalContextKey struct{}

// WithPrincipal attaches the authenticated viewer to ctx.
func WithPrincipal(ctx context.Context, principal Principal) context.Context {
	return context.WithValue(ctx, principalContextKey{}, principal)
}

// FromContext returns the authenticated viewer, if any.
func FromContext(ctx context.Context) (Principal, bool) {
	principal, ok := ctx.Value(principalContextKey{}).(Principal)
	return principal, ok
}

// ScopedFromContext returns the viewer when one is present and sees a
// filtered portfolio.
func ScopedFromContext(ctx context.Context) (Principal, bool) {
	principal, ok := FromContext(ctx)
	return principal, ok && principal.Scoped()
}
