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
	return nil, errors.New("photo catalog not available")
}
