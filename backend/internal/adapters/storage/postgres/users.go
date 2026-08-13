package postgres

import (
	"context"
	"errors"
	users "photo-portfolio/auth/internal/core/models"
)

func (n *Noop) CreateUser(context.Context, string, string) (users.User, error) {
	return users.User{}, errors.New("create user not available")
}

func (n *Noop) FindByEmail(context.Context, string) (users.User, string, error) {
	return users.User{}, "", errors.New("find user not available")
}

func (n *Noop) FindByID(context.Context, string) (users.User, error) {
	return users.User{}, errors.New("find user not available")
}

func (n *Noop) IndexPhotos(context.Context, users.PhotoIndex) error {
	return errors.New("photo catalog not available")
}

func (n *Noop) ListPhotos(context.Context) ([]users.CatalogPhoto, error) {
	return []users.CatalogPhoto{}, nil
}

func (n *Noop) ListPhotosPage(context.Context, int, int) ([]users.CatalogPhoto, error) {
	return []users.CatalogPhoto{}, nil
}

func (n *Noop) ListScopedPhotosPage(context.Context, []string, int, int) ([]users.CatalogPhoto, error) {
	return []users.CatalogPhoto{}, nil
}

func (n *Noop) ListAlbums(context.Context) ([]users.CatalogAlbum, error) {
	return []users.CatalogAlbum{}, nil
}

func (n *Noop) ListScopedAlbums(context.Context, []string) ([]users.CatalogAlbum, error) {
	return []users.CatalogAlbum{}, nil
}

func (n *Noop) FindAlbum(context.Context, string) (users.CatalogAlbum, error) {
	return users.CatalogAlbum{}, users.ErrNotFound
}

func (n *Noop) ListAlbumChildren(context.Context, string) ([]users.CatalogAlbum, error) {
	return []users.CatalogAlbum{}, nil
}

func (n *Noop) ListAlbumPhotos(context.Context, string) ([]users.CatalogPhoto, error) {
	return []users.CatalogPhoto{}, nil
}

func (n *Noop) ListAlbumPhotosPage(context.Context, string, int, int) ([]users.CatalogPhoto, error) {
	return []users.CatalogPhoto{}, nil
}

func (n *Noop) ListScopedAlbumPhotosPage(context.Context, []string, string, int, int) ([]users.CatalogPhoto, error) {
	return []users.CatalogPhoto{}, nil
}

func (n *Noop) ListFeaturedPhotos(context.Context) ([]users.CatalogPhoto, error) {
	return []users.CatalogPhoto{}, nil
}

func (n *Noop) SearchPhotos(context.Context, string) ([]users.CatalogPhoto, error) {
	return []users.CatalogPhoto{}, nil
}

func (n *Noop) SearchPhotosPage(context.Context, string, int, int) ([]users.CatalogPhoto, error) {
	return []users.CatalogPhoto{}, nil
}

func (n *Noop) SearchScopedPhotosPage(context.Context, []string, string, int, int) ([]users.CatalogPhoto, error) {
	return []users.CatalogPhoto{}, nil
}

func (n *Noop) SiteSettings(context.Context) (users.SiteSettings, error) {
	return users.DefaultSiteSettings(), nil
}

func (n *Noop) LookupMedia(context.Context, string, string) (users.Media, error) {
	return users.Media{}, users.ErrNotFound
}
