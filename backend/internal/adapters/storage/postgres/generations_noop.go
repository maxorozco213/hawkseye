package postgres

import (
	"context"
	"errors"

	"photo-portfolio/auth/internal/core/models"
)

var errGenerationRepositoryUnavailable = errors.New("generation repository not available")

func (n *Noop) BeginGeneration(context.Context, models.Generation) error {
	return errGenerationRepositoryUnavailable
}
func (n *Noop) GetGeneration(context.Context, string) (models.Generation, error) {
	return models.Generation{}, errGenerationRepositoryUnavailable
}
func (n *Noop) ListGenerationPhotos(context.Context, string) ([]models.GenerationPhoto, error) {
	return nil, errGenerationRepositoryUnavailable
}
func (n *Noop) UpsertGenerationPhoto(context.Context, string, models.GenerationPhoto) error {
	return errGenerationRepositoryUnavailable
}
func (n *Noop) UpsertGenerationAlbum(context.Context, string, models.GenerationAlbum) error {
	return errGenerationRepositoryUnavailable
}
func (n *Noop) PublishGeneration(context.Context, string, models.SiteSettings) error {
	return errGenerationRepositoryUnavailable
}
func (n *Noop) FailGeneration(context.Context, string, string) error {
	return errGenerationRepositoryUnavailable
}
