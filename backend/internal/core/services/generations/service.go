// Package generations implements catalog publication: the generator stages a
// generation of photos, albums, and deletions while holding a publication
// lease, then publishes it atomically.
package generations

import (
	"context"
	"fmt"
	"strings"
	"time"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

// LeaseTTL is how long a publication lease lasts without renewal.
const LeaseTTL = 5 * time.Minute

type Service struct {
	repository interfaces.GenerationRepository
}

func NewService(repository interfaces.GenerationRepository) *Service {
	return &Service{repository: repository}
}

// ListCatalogPhotos returns published photos, optionally limited to a
// directory; "." selects photos at the library root.
func (s *Service) ListCatalogPhotos(ctx context.Context, directory string) ([]models.CatalogPhoto, error) {
	directory = strings.TrimSpace(directory)
	if strings.Contains(directory, "..") || strings.Contains(directory, "\\") {
		return nil, invalid("invalid catalog directory")
	}
	if scoped, ok := s.repository.(interfaces.DirectoryPhotoCatalog); ok {
		return scoped.ListPhotosInDirectory(ctx, directory)
	}
	photos, err := s.repository.ListPhotos(ctx)
	if err != nil || directory == "" {
		return photos, err
	}
	return filterPhotosInDirectory(photos, directory), nil
}

func filterPhotosInDirectory(photos []models.CatalogPhoto, directory string) []models.CatalogPhoto {
	filtered := make([]models.CatalogPhoto, 0, len(photos))
	for _, photo := range photos {
		matches := directory == "." && !strings.Contains(photo.SourcePath, "/")
		if directory != "." {
			matches = photo.SourcePath == directory || strings.HasPrefix(photo.SourcePath, directory+"/")
		}
		if matches {
			filtered = append(filtered, photo)
		}
	}
	return filtered
}

// CatalogManifest returns the compact catalog snapshot, never with a nil
// photo list.
func (s *Service) CatalogManifest(ctx context.Context) (models.CatalogManifest, error) {
	manifest, err := s.repository.CatalogManifest(ctx)
	if err != nil {
		return models.CatalogManifest{}, err
	}
	if manifest.Photos == nil {
		manifest.Photos = []models.CatalogManifestEntry{}
	}
	return manifest, nil
}

func (s *Service) UpdateSiteSettings(ctx context.Context, settings models.SiteSettings) error {
	writer, ok := s.repository.(interfaces.SiteSettingsWriter)
	if !ok {
		return unavailable("site settings writer is unavailable")
	}
	if settings.FeaturedTitle == "" {
		defaults := models.DefaultSiteSettings()
		settings.FeaturedTitle = defaults.FeaturedTitle
		if settings.FeaturedSubtitle == "" {
			settings.FeaturedSubtitle = defaults.FeaturedSubtitle
		}
	}
	if settings.FeaturedPhotos == nil {
		settings.FeaturedPhotos = []string{}
	}
	return writer.UpdateSiteSettings(ctx, settings)
}

// Begin validates and starts a generation. Append and delta generations are
// fenced on the catalog revision the generator last synchronized.
func (s *Service) Begin(ctx context.Context, generation models.Generation) (models.Generation, error) {
	if strings.TrimSpace(generation.ID) == "" || strings.TrimSpace(generation.Fingerprint) == "" {
		return generation, invalid("generation id and fingerprint are required")
	}
	if generation.Mode == "" {
		generation.Mode = models.GenerationModeReplace
	}
	if generation.Mode != models.GenerationModeReplace && generation.Mode != models.GenerationModeAppend && generation.Mode != models.GenerationModeDelta {
		return generation, invalid("invalid generation mode")
	}
	if generation.ExpectedDeletions < 0 {
		return generation, invalid("expected deletions must be non-negative")
	}
	if generation.Mode == models.GenerationModeAppend && generation.ExpectedDeletions != 0 {
		return generation, invalid("append generations cannot stage deletions")
	}
	if generation.Mode == models.GenerationModeAppend || generation.Mode == models.GenerationModeDelta {
		if generation.ExpectedCatalogRevision == nil || *generation.ExpectedCatalogRevision < 1 {
			return generation, invalid("expected catalog revision is required for delta generations")
		}
		manifest, err := s.repository.CatalogManifest(ctx)
		if err != nil {
			return generation, fmt.Errorf("%w: %w", ErrRevisionCheck, err)
		}
		if manifest.Revision != *generation.ExpectedCatalogRevision {
			return generation, conflict(fmt.Sprintf("catalog revision is stale: expected %d, current %d; run --sync-manifest", *generation.ExpectedCatalogRevision, manifest.Revision))
		}
	}
	generation.ScopePath = strings.Trim(generation.ScopePath, "/")
	if strings.Contains(generation.ScopePath, "..") || strings.Contains(generation.ScopePath, "\\") {
		return generation, invalid("invalid generation scope")
	}
	generation.Status = "building"
	if err := s.repository.BeginGeneration(ctx, generation); err != nil {
		return generation, err
	}
	return generation, nil
}

func (s *Service) Get(ctx context.Context, id string) (models.Generation, error) {
	return s.repository.GetGeneration(ctx, id)
}

func (s *Service) StagePhoto(ctx context.Context, generationID string, photo models.GenerationPhoto) error {
	if photo.SourcePath == "" || photo.OriginalKey == "" || photo.ThumbnailKey == "" || photo.Width <= 0 || photo.Height <= 0 {
		return invalid("incomplete generation photo")
	}
	return s.repository.UpsertGenerationPhoto(ctx, generationID, photo)
}

func (s *Service) StageDeletion(ctx context.Context, generationID string, deletion models.GenerationDeletion) error {
	if !ValidSourcePath(deletion.SourcePath) {
		return invalid("invalid generation deletion")
	}
	return s.repository.StageGenerationDeletion(ctx, generationID, deletion)
}

func (s *Service) StageAlbum(ctx context.Context, generationID string, album models.GenerationAlbum) error {
	album.Path = strings.Trim(album.Path, "/")
	if album.Path == "" || album.Title == "" {
		return invalid("album path and title are required")
	}
	return s.repository.UpsertGenerationAlbum(ctx, generationID, album)
}

// Publish makes a staged generation live and returns the new catalog
// revision. Missing featured titles fall back to the defaults.
func (s *Service) Publish(ctx context.Context, id string, settings models.SiteSettings) (int64, error) {
	if defaults := models.DefaultSiteSettings(); settings.FeaturedTitle == "" {
		settings.FeaturedTitle = defaults.FeaturedTitle
		settings.FeaturedSubtitle = defaults.FeaturedSubtitle
	}
	return s.repository.PublishGeneration(ctx, id, settings)
}

func (s *Service) Fail(ctx context.Context, id, message string) error {
	if message == "" {
		message = "generation failed"
	}
	return s.repository.FailGeneration(ctx, id, message)
}

// UpdatePhotoMetadata refreshes one published photo's metadata without
// republishing its media.
func (s *Service) UpdatePhotoMetadata(ctx context.Context, update models.PhotoMetadataUpdate) error {
	writer, ok := s.repository.(interfaces.PhotoMetadataWriter)
	if !ok {
		return unavailable("metadata refresh unavailable; deploy the updated backend")
	}
	if !ValidSourcePath(update.SourcePath) || update.Fingerprint == "" || update.Metadata == nil {
		return invalid("invalid photo metadata")
	}
	if update.CapturedAt != "" {
		if _, err := time.Parse(time.RFC3339Nano, update.CapturedAt); err != nil {
			return invalid("invalid capture date")
		}
	}
	return writer.UpdatePhotoMetadata(ctx, update)
}

// ValidSourcePath reports whether sourcePath is a clean relative path with
// no empty, ".", or ".." segments.
func ValidSourcePath(sourcePath string) bool {
	if sourcePath == "" || strings.HasPrefix(sourcePath, "/") || strings.Contains(sourcePath, "\\") || strings.Contains(sourcePath, "\x00") {
		return false
	}
	for _, segment := range strings.Split(sourcePath, "/") {
		if segment == "" || segment == "." || segment == ".." {
			return false
		}
	}
	return true
}
