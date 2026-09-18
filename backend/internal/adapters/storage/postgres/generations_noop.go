package postgres

import (
	"context"
	"errors"
	"time"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

var errGenerationRepositoryUnavailable = errors.New("generation repository not available")

func (n *Noop) AcquirePublicationLease(context.Context, string, time.Duration) (models.PublicationLease, error) {
	return models.PublicationLease{}, errGenerationRepositoryUnavailable
}
func (n *Noop) RenewPublicationLease(context.Context, string, time.Duration) (models.PublicationLease, error) {
	return models.PublicationLease{}, errGenerationRepositoryUnavailable
}
func (n *Noop) ValidatePublicationLease(context.Context, string) error {
	return errGenerationRepositoryUnavailable
}
func (n *Noop) ReleasePublicationLease(context.Context, string) error {
	return errGenerationRepositoryUnavailable
}
func (n *Noop) LockPublicationMutation(context.Context, string) (interfaces.PublicationMutationGuard, error) {
	return nil, errGenerationRepositoryUnavailable
}

func (n *Noop) CatalogManifest(context.Context) (models.CatalogManifest, error) {
	return models.CatalogManifest{Revision: 1, Photos: []models.CatalogManifestEntry{}}, errGenerationRepositoryUnavailable
}

func (n *Noop) UpdateSiteSettings(context.Context, models.SiteSettings) error {
	return errGenerationRepositoryUnavailable
}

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
func (n *Noop) StageGenerationDeletion(context.Context, string, models.GenerationDeletion) error {
	return errGenerationRepositoryUnavailable
}
func (n *Noop) PublishGeneration(context.Context, string, models.SiteSettings) (int64, error) {
	return 0, errGenerationRepositoryUnavailable
}
func (n *Noop) FailGeneration(context.Context, string, string) error {
	return errGenerationRepositoryUnavailable
}
