package portfolio

import (
	"context"
	"errors"
	"testing"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
	"photo-portfolio/auth/internal/core/services/access"
)

// catalogFake implements only the calls these tests make; any other call
// panics through the nil embedded interface.
type catalogFake struct {
	interfaces.PortfolioCatalog
	albums        []models.CatalogAlbum
	scopedAlbums  []string
	recentsAlbums []string
	recentsCalled bool
}

func (f *catalogFake) ListAlbums(context.Context) ([]models.CatalogAlbum, error) {
	return f.albums, nil
}

func (f *catalogFake) ListScopedAlbums(_ context.Context, albums []string) ([]models.CatalogAlbum, error) {
	f.scopedAlbums = albums
	return f.albums, nil
}

func (f *catalogFake) ListRecentPhotos(_ context.Context, albums []string) ([]models.CatalogPhoto, error) {
	f.recentsCalled = true
	f.recentsAlbums = albums
	return nil, nil
}

func albumTree() *catalogFake {
	return &catalogFake{albums: []models.CatalogAlbum{
		{Path: "travel", Title: "Travel"},
		{Path: "travel/japan", Parent: "travel", Title: "Japan"},
		{Path: "travel/japan/tokyo", Parent: "travel/japan", Title: "Tokyo"},
		{Path: "family", Title: "Family"},
	}}
}

func TestAlbumResolvesChildrenAndBreadcrumbs(t *testing.T) {
	album, err := NewService(albumTree()).Album(context.Background(), "travel%2Fjapan/")
	if err != nil {
		t.Fatal(err)
	}
	if album.Album.Path != "travel/japan" || len(album.Children) != 1 || album.Children[0].Path != "travel/japan/tokyo" {
		t.Fatalf("album = %+v", album)
	}
	if len(album.Breadcrumbs) != 1 || album.Parent == nil || album.Parent.Path != "travel" {
		t.Fatalf("breadcrumbs = %+v, parent = %+v", album.Breadcrumbs, album.Parent)
	}
	root, err := NewService(albumTree()).Album(context.Background(), "family")
	if err != nil || root.Parent != nil || len(root.Breadcrumbs) != 0 {
		t.Fatalf("root album = %+v, err = %v", root, err)
	}
}

func TestAlbumHidesInvalidMissingAndForbiddenAlbums(t *testing.T) {
	scoped := access.WithPrincipal(context.Background(), access.AlbumViewer("client", "travel/japan"))
	for name, test := range map[string]struct {
		ctx  context.Context
		path string
	}{
		"invalid":   {context.Background(), "../travel"},
		"missing":   {context.Background(), "nowhere"},
		"forbidden": {scoped, "family"},
	} {
		if _, err := NewService(albumTree()).Album(test.ctx, test.path); !errors.Is(err, ErrAlbumNotFound) {
			t.Errorf("%s: err = %v, want ErrAlbumNotFound", name, err)
		}
	}
	catalog := albumTree()
	if _, err := NewService(catalog).Album(scoped, "travel"); err != nil || len(catalog.scopedAlbums) != 1 {
		t.Fatalf("ancestor of a grant should be navigable through the scoped query: err = %v, albums = %v", err, catalog.scopedAlbums)
	}
}

func TestRootAlbumsKeepsOnlyTopLevel(t *testing.T) {
	roots, err := NewService(albumTree()).RootAlbums(context.Background())
	if err != nil || len(roots) != 2 {
		t.Fatalf("roots = %+v, err = %v", roots, err)
	}
}

func TestRecentsNeverWidensAScopedViewerWithoutGrants(t *testing.T) {
	catalog := &catalogFake{}
	ctx := access.WithPrincipal(context.Background(), access.AlbumViewer("nobody"))
	if _, err := NewService(catalog).Recents(ctx); err != nil {
		t.Fatal(err)
	}
	if catalog.recentsAlbums == nil {
		t.Fatal("a nil album list would show every album to a viewer with no grants")
	}

	catalog = &catalogFake{}
	if _, err := NewService(catalog).Recents(context.Background()); err != nil || !catalog.recentsCalled || catalog.recentsAlbums != nil {
		t.Fatalf("unscoped recents albums = %v, err = %v; want nil (all albums)", catalog.recentsAlbums, err)
	}
}

func TestPaginate(t *testing.T) {
	photos := make([]models.CatalogPhoto, 5)
	for page, want := range map[int]struct {
		count   int
		hasMore bool
	}{1: {2, true}, 3: {1, false}, 4: {0, false}} {
		got := Paginate(photos, page, 2)
		if len(got.Photos) != want.count || got.HasMore != want.hasMore || got.Page != page || got.PageSize != 2 {
			t.Errorf("page %d = %+v, want %d photos, hasMore %v", page, got, want.count, want.hasMore)
		}
	}
}
