// Package portfolio answers the public portfolio's read queries, filtering
// every result to what the viewer in the request context may see.
package portfolio

import (
	"context"
	"errors"
	"strings"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
	"photo-portfolio/auth/internal/core/services/access"
)

// RecentsLimit is the most photos the recents feed returns.
const RecentsLimit = 100

// ErrAlbumNotFound means the album does not exist, its path is invalid, or
// the viewer may not navigate to it. Callers should not reveal which.
var ErrAlbumNotFound = errors.New("album not found")

type Service struct {
	catalog interfaces.PortfolioCatalog
}

func NewService(catalog interfaces.PortfolioCatalog) *Service {
	return &Service{catalog: catalog}
}

// Page is one page of photos.
type Page struct {
	Photos   []models.CatalogPhoto
	Page     int
	PageSize int
	HasMore  bool
}

type Home struct {
	Settings models.SiteSettings
	// Photos holds every featured photo the viewer may see; paginate with
	// Paginate.
	Photos         []models.CatalogPhoto
	ShowNavigation bool
}

type Album struct {
	Album       models.CatalogAlbum
	Children    []models.CatalogAlbum
	Breadcrumbs []models.CatalogAlbum
	Parent      *models.CatalogAlbum
}

func (s *Service) Home(ctx context.Context) (Home, error) {
	settings, err := s.catalog.SiteSettings(ctx)
	if err != nil {
		return Home{}, err
	}
	photos, err := s.catalog.ListFeaturedPhotos(ctx)
	if err != nil {
		return Home{}, err
	}
	home := Home{Settings: settings, Photos: photos, ShowNavigation: true}
	if principal, scoped := access.ScopedFromContext(ctx); scoped {
		home.Photos = principal.Sanitize(photos)
		home.Settings.FeaturedPhotos = []string{}
		home.ShowNavigation = !principal.HomeOnly()
	}
	return home, nil
}

// Recents returns up to RecentsLimit of the newest photos the viewer may see.
func (s *Service) Recents(ctx context.Context) ([]models.CatalogPhoto, error) {
	principal, scoped := access.ScopedFromContext(ctx)
	var albums []string
	if scoped {
		// A nil slice means "all albums" to the catalog. AlbumPaths is
		// never nil, so a scoped viewer with no grants sees nothing.
		albums = principal.AlbumPaths()
	}
	photos, err := s.catalog.ListRecentPhotos(ctx, albums)
	if err != nil {
		return nil, err
	}
	if scoped {
		photos = principal.Sanitize(photos)
	}
	return photos, nil
}

func (s *Service) visibleAlbums(ctx context.Context) ([]models.CatalogAlbum, error) {
	if principal, scoped := access.ScopedFromContext(ctx); scoped {
		return s.catalog.ListScopedAlbums(ctx, principal.AlbumPaths())
	}
	return s.catalog.ListAlbums(ctx)
}

// RootAlbums returns the visible top-level albums.
func (s *Service) RootAlbums(ctx context.Context) ([]models.CatalogAlbum, error) {
	albums, err := s.visibleAlbums(ctx)
	if err != nil {
		return nil, err
	}
	roots := make([]models.CatalogAlbum, 0, len(albums))
	for _, album := range albums {
		if album.Parent == "" {
			roots = append(roots, album)
		}
	}
	return roots, nil
}

// Album resolves an album path, as given in a URL, to the album, its
// children, and its breadcrumb trail.
func (s *Service) Album(ctx context.Context, rawPath string) (Album, error) {
	albumPath, err := models.CleanAlbumPath(rawPath)
	if err != nil {
		return Album{}, ErrAlbumNotFound
	}
	if principal, scoped := access.ScopedFromContext(ctx); scoped && !principal.CanNavigateAlbum(albumPath) {
		return Album{}, ErrAlbumNotFound
	}
	albums, err := s.visibleAlbums(ctx)
	if err != nil {
		return Album{}, err
	}
	result := Album{Children: make([]models.CatalogAlbum, 0)}
	for _, candidate := range albums {
		if candidate.Path == albumPath {
			result.Album = candidate
		}
		if candidate.Parent == albumPath {
			result.Children = append(result.Children, candidate)
		}
	}
	if result.Album.Path == "" {
		return Album{}, ErrAlbumNotFound
	}
	ancestors, parent := albumAncestors(albums, albumPath)
	result.Breadcrumbs = ancestors
	if parent.Path != "" {
		result.Parent = &parent
	}
	return result, nil
}

func albumAncestors(albums []models.CatalogAlbum, albumPath string) ([]models.CatalogAlbum, models.CatalogAlbum) {
	byPath := make(map[string]models.CatalogAlbum, len(albums))
	for _, album := range albums {
		byPath[album.Path] = album
	}
	parts := strings.Split(albumPath, "/")
	ancestors := make([]models.CatalogAlbum, 0, len(parts)-1)
	for index := 1; index < len(parts); index++ {
		if album, ok := byPath[strings.Join(parts[:index], "/")]; ok {
			ancestors = append(ancestors, album)
		}
	}
	parent := models.CatalogAlbum{}
	if len(ancestors) > 0 {
		parent = ancestors[len(ancestors)-1]
	}
	return ancestors, parent
}

// Photos returns one page of photos in album (a cleaned album path), or
// matching query, or of the whole library when both are empty. Scoped
// viewers are filtered in the catalog before slicing, so pages stay full.
func (s *Service) Photos(ctx context.Context, album, query string, page, size int) (Page, error) {
	limit := size + 1
	offset := (page - 1) * size
	var photos []models.CatalogPhoto
	var err error
	hasMore := false
	if principal, scoped := access.ScopedFromContext(ctx); scoped {
		albums := principal.AlbumPaths()
		switch {
		case album != "" && !principal.PermitsAlbum(album):
			photos = []models.CatalogPhoto{}
		case album != "":
			photos, err = s.catalog.ListScopedAlbumPhotosPage(ctx, albums, album, limit, offset)
		case query != "":
			photos, err = s.catalog.SearchScopedPhotosPage(ctx, albums, query, limit, offset)
		default:
			photos, err = s.catalog.ListScopedPhotosPage(ctx, albums, limit, offset)
		}
		if err == nil {
			photos = principal.Sanitize(photos)
			hasMore = len(photos) > size
		}
	} else if paged, ok := s.catalog.(interfaces.PagedPortfolioCatalog); ok {
		switch {
		case album != "":
			photos, err = paged.ListAlbumPhotosPage(ctx, album, limit, offset)
		case query != "":
			photos, err = paged.SearchPhotosPage(ctx, query, limit, offset)
		default:
			photos, err = paged.ListPhotosPage(ctx, limit, offset)
		}
		hasMore = len(photos) > size
	} else {
		var allPhotos []models.CatalogPhoto
		switch {
		case album != "":
			allPhotos, err = s.catalog.ListAlbumPhotos(ctx, album)
		case query != "":
			allPhotos, err = s.catalog.SearchPhotos(ctx, query)
		default:
			allPhotos, err = s.catalog.ListPhotos(ctx)
		}
		hasMore = (page-1)*size+size < len(allPhotos)
		photos = slicePage(allPhotos, page, size)
	}
	if err != nil {
		return Page{}, err
	}
	if hasMore {
		photos = photos[:size]
	}
	return Page{Photos: photos, Page: page, PageSize: size, HasMore: hasMore}, nil
}

// Paginate slices an already loaded photo list into one page.
func Paginate(photos []models.CatalogPhoto, page, size int) Page {
	pagePhotos := slicePage(photos, page, size)
	start := (page - 1) * size
	return Page{
		Photos:   pagePhotos,
		Page:     page,
		PageSize: size,
		HasMore:  start+len(pagePhotos) < len(photos),
	}
}

func slicePage(photos []models.CatalogPhoto, page, size int) []models.CatalogPhoto {
	start := (page - 1) * size
	if start >= len(photos) {
		return []models.CatalogPhoto{}
	}
	end := start + size
	if end > len(photos) {
		end = len(photos)
	}
	return photos[start:end]
}
