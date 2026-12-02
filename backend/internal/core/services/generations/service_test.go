package generations

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

// repositoryFake implements only the calls these tests make; any other call
// panics through the nil embedded interface.
type repositoryFake struct {
	interfaces.GenerationRepository
	photos      []models.CatalogPhoto
	manifest    models.CatalogManifest
	manifestErr error
	begun       *models.Generation
	album       *models.GenerationAlbum
	published   *models.SiteSettings
	failMessage string
}

func (f *repositoryFake) ListPhotos(context.Context) ([]models.CatalogPhoto, error) {
	return f.photos, nil
}

func (f *repositoryFake) CatalogManifest(context.Context) (models.CatalogManifest, error) {
	return f.manifest, f.manifestErr
}

func (f *repositoryFake) BeginGeneration(_ context.Context, generation models.Generation) error {
	f.begun = &generation
	return nil
}

func (f *repositoryFake) UpsertGenerationAlbum(_ context.Context, _ string, album models.GenerationAlbum) error {
	f.album = &album
	return nil
}

func (f *repositoryFake) PublishGeneration(_ context.Context, _ string, settings models.SiteSettings) (int64, error) {
	f.published = &settings
	return 7, nil
}

func (f *repositoryFake) FailGeneration(_ context.Context, _, message string) error {
	f.failMessage = message
	return nil
}

type writerFake struct {
	*repositoryFake
	settings *models.SiteSettings
	metadata *models.PhotoMetadataUpdate
}

func (f *writerFake) UpdateSiteSettings(_ context.Context, settings models.SiteSettings) error {
	f.settings = &settings
	return nil
}

func (f *writerFake) UpdatePhotoMetadata(_ context.Context, update models.PhotoMetadataUpdate) error {
	f.metadata = &update
	return nil
}

func refusalKind(err error) Kind {
	var refusal *Error
	if errors.As(err, &refusal) {
		return refusal.Kind
	}
	return 0
}

func revision(value int64) *int64 { return &value }

func TestBeginValidatesGenerations(t *testing.T) {
	tests := map[string]struct {
		generation models.Generation
		want       Kind
	}{
		"missing id":             {models.Generation{Fingerprint: "f"}, KindInvalid},
		"missing fingerprint":    {models.Generation{ID: "g"}, KindInvalid},
		"unknown mode":           {models.Generation{ID: "g", Fingerprint: "f", Mode: "merge"}, KindInvalid},
		"negative deletions":     {models.Generation{ID: "g", Fingerprint: "f", ExpectedDeletions: -1}, KindInvalid},
		"append with deletions":  {models.Generation{ID: "g", Fingerprint: "f", Mode: models.GenerationModeAppend, ExpectedDeletions: 1, ExpectedCatalogRevision: revision(3)}, KindInvalid},
		"delta without revision": {models.Generation{ID: "g", Fingerprint: "f", Mode: models.GenerationModeDelta}, KindInvalid},
		"stale revision":         {models.Generation{ID: "g", Fingerprint: "f", Mode: models.GenerationModeDelta, ExpectedCatalogRevision: revision(2)}, KindConflict},
		"scope traversal":        {models.Generation{ID: "g", Fingerprint: "f", ScopePath: "a/../b"}, KindInvalid},
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			repository := &repositoryFake{manifest: models.CatalogManifest{Revision: 3}}
			_, err := NewService(repository).Begin(context.Background(), test.generation)
			if got := refusalKind(err); got != test.want {
				t.Fatalf("refusal kind = %v (%v), want %v", got, err, test.want)
			}
			if repository.begun != nil {
				t.Fatal("refused generation reached the repository")
			}
		})
	}
}

func TestBeginNormalizesAndStartsGeneration(t *testing.T) {
	repository := &repositoryFake{manifest: models.CatalogManifest{Revision: 3}}
	got, err := NewService(repository).Begin(context.Background(), models.Generation{
		ID: "g", Fingerprint: "f", Mode: models.GenerationModeDelta, ExpectedCatalogRevision: revision(3), ScopePath: "/Travel/Japan/",
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.ScopePath != "Travel/Japan" || got.Status != "building" || repository.begun == nil || *repository.begun != got {
		t.Fatalf("begun generation = %+v, repository = %+v", got, repository.begun)
	}

	defaulted, err := NewService(&repositoryFake{}).Begin(context.Background(), models.Generation{ID: "g", Fingerprint: "f"})
	if err != nil || defaulted.Mode != models.GenerationModeReplace {
		t.Fatalf("default mode = %q, err = %v", defaulted.Mode, err)
	}
}

func TestBeginWrapsRevisionCheckFailures(t *testing.T) {
	repository := &repositoryFake{manifestErr: errors.New("database down")}
	_, err := NewService(repository).Begin(context.Background(), models.Generation{
		ID: "g", Fingerprint: "f", Mode: models.GenerationModeAppend, ExpectedCatalogRevision: revision(1),
	})
	if !errors.Is(err, ErrRevisionCheck) || refusalKind(err) != 0 {
		t.Fatalf("err = %v, want ErrRevisionCheck", err)
	}
}

func TestListCatalogPhotosFiltersWhenRepositoryCannotScope(t *testing.T) {
	repository := &repositoryFake{photos: []models.CatalogPhoto{
		{SourcePath: "root.jpg"}, {SourcePath: "Travel/a.jpg"}, {SourcePath: "Travel/Japan/b.jpg"}, {SourcePath: "Travelogue/c.jpg"},
	}}
	service := NewService(repository)
	for directory, want := range map[string][]string{
		"":       {"root.jpg", "Travel/a.jpg", "Travel/Japan/b.jpg", "Travelogue/c.jpg"},
		".":      {"root.jpg"},
		"Travel": {"Travel/a.jpg", "Travel/Japan/b.jpg"},
	} {
		photos, err := service.ListCatalogPhotos(context.Background(), directory)
		if err != nil {
			t.Fatal(err)
		}
		got := make([]string, 0, len(photos))
		for _, photo := range photos {
			got = append(got, photo.SourcePath)
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("directory %q = %v, want %v", directory, got, want)
		}
	}
	if _, err := service.ListCatalogPhotos(context.Background(), "../etc"); refusalKind(err) != KindInvalid {
		t.Fatalf("traversal err = %v, want invalid", err)
	}
}

func TestCatalogManifestNeverReturnsNilPhotos(t *testing.T) {
	manifest, err := NewService(&repositoryFake{}).CatalogManifest(context.Background())
	if err != nil || manifest.Photos == nil {
		t.Fatalf("photos = %v, err = %v", manifest.Photos, err)
	}
}

func TestSiteSettingsRequireWriterAndApplyDefaults(t *testing.T) {
	if err := NewService(&repositoryFake{}).UpdateSiteSettings(context.Background(), models.SiteSettings{}); refusalKind(err) != KindUnavailable {
		t.Fatalf("err = %v, want unavailable", err)
	}
	writer := &writerFake{repositoryFake: &repositoryFake{}}
	if err := NewService(writer).UpdateSiteSettings(context.Background(), models.SiteSettings{}); err != nil {
		t.Fatal(err)
	}
	defaults := models.DefaultSiteSettings()
	if writer.settings.FeaturedTitle != defaults.FeaturedTitle || writer.settings.FeaturedSubtitle != defaults.FeaturedSubtitle || writer.settings.FeaturedPhotos == nil {
		t.Fatalf("settings = %+v, want defaults with empty featured list", writer.settings)
	}
}

func TestUpdatePhotoMetadataValidatesBeforeWriting(t *testing.T) {
	valid := models.PhotoMetadataUpdate{SourcePath: "Travel/a.jpg", Fingerprint: "abc", Metadata: map[string][]string{}}
	if err := NewService(&repositoryFake{}).UpdatePhotoMetadata(context.Background(), valid); refusalKind(err) != KindUnavailable {
		t.Fatalf("err = %v, want unavailable", err)
	}
	for name, update := range map[string]models.PhotoMetadataUpdate{
		"traversal":    {SourcePath: "../a.jpg", Fingerprint: "abc", Metadata: map[string][]string{}},
		"fingerprint":  {SourcePath: "a.jpg", Metadata: map[string][]string{}},
		"metadata":     {SourcePath: "a.jpg", Fingerprint: "abc"},
		"capture date": {SourcePath: "a.jpg", Fingerprint: "abc", Metadata: map[string][]string{}, CapturedAt: "yesterday"},
	} {
		writer := &writerFake{repositoryFake: &repositoryFake{}}
		if err := NewService(writer).UpdatePhotoMetadata(context.Background(), update); refusalKind(err) != KindInvalid || writer.metadata != nil {
			t.Errorf("%s: err = %v, written = %v", name, err, writer.metadata)
		}
	}
	writer := &writerFake{repositoryFake: &repositoryFake{}}
	valid.CapturedAt = "2025-05-11T14:30:00Z"
	if err := NewService(writer).UpdatePhotoMetadata(context.Background(), valid); err != nil || writer.metadata == nil {
		t.Fatalf("err = %v, written = %v", err, writer.metadata)
	}
}

func TestStagingPublishingAndFailureDefaults(t *testing.T) {
	repository := &repositoryFake{}
	service := NewService(repository)
	ctx := context.Background()

	if err := service.StageAlbum(ctx, "g", models.GenerationAlbum{Path: "/travel/japan/", Title: "Japan"}); err != nil || repository.album.Path != "travel/japan" {
		t.Fatalf("album = %+v, err = %v", repository.album, err)
	}
	if err := service.StageAlbum(ctx, "g", models.GenerationAlbum{Path: "/"}); refusalKind(err) != KindInvalid {
		t.Fatalf("empty album err = %v", err)
	}
	if err := service.StagePhoto(ctx, "g", models.GenerationPhoto{SourcePath: "a.jpg"}); refusalKind(err) != KindInvalid {
		t.Fatalf("incomplete photo err = %v", err)
	}
	if err := service.StageDeletion(ctx, "g", models.GenerationDeletion{SourcePath: "a//b.jpg"}); refusalKind(err) != KindInvalid {
		t.Fatalf("invalid deletion err = %v", err)
	}
	if revision, err := service.Publish(ctx, "g", models.SiteSettings{}); err != nil || revision != 7 || repository.published.FeaturedTitle != models.DefaultSiteSettings().FeaturedTitle {
		t.Fatalf("publish revision = %d, settings = %+v, err = %v", revision, repository.published, err)
	}
	if err := service.Fail(ctx, "g", ""); err != nil || repository.failMessage != "generation failed" {
		t.Fatalf("fail message = %q, err = %v", repository.failMessage, err)
	}
}

func TestLockMutationRequiresToken(t *testing.T) {
	if _, err := NewService(&repositoryFake{}).LockMutation(context.Background(), "  "); !errors.Is(err, models.ErrPublicationLeaseLost) {
		t.Fatalf("err = %v, want ErrPublicationLeaseLost", err)
	}
}

func TestValidSourcePath(t *testing.T) {
	for path, want := range map[string]bool{
		"Travel/a.jpg": true,
		"a.jpg":        true,
		"":             false,
		"/a.jpg":       false,
		"a\\b.jpg":     false,
		"a//b.jpg":     false,
		"./a.jpg":      false,
		"a/../b.jpg":   false,
		"a\x00.jpg":    false,
	} {
		if got := ValidSourcePath(path); got != want {
			t.Errorf("ValidSourcePath(%q) = %v, want %v", path, got, want)
		}
	}
}
