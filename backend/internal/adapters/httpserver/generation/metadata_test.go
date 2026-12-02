package generation

import (
	"context"
	"net/http"
	"net/http/httptest"
	"photo-portfolio/auth/internal/adapters/httpserver/internal/testutil"
	"photo-portfolio/auth/internal/core/models"
	"photo-portfolio/auth/internal/core/services/generations"
	"strings"
	"testing"
)

type metadataRepositoryFixture struct {
	generationRepositoryFixture
	updates []models.PhotoMetadataUpdate
}

func (f *metadataRepositoryFixture) UpdatePhotoMetadata(_ context.Context, update models.PhotoMetadataUpdate) error {
	f.updates = append(f.updates, update)
	return nil
}
func TestMetadataRefreshRequiresLeaseAndValidDate(t *testing.T) {
	repository := &metadataRepositoryFixture{}
	mux := http.NewServeMux()
	Register(mux, generations.NewService(repository), &generationObjectServiceFixture{}, testutil.Logger{})
	lease := acquireTestPublicationLease(t, mux)
	for _, tc := range []struct {
		date, token string
		status      int
	}{
		{"2025-05-11T14:30:00Z", "", http.StatusConflict},
		{"bad-date", lease, http.StatusBadRequest},
		{"2025-05-11T14:30:00Z", lease, http.StatusNoContent},
	} {
		request := httptest.NewRequest(http.MethodPatch, "/private/v1/catalog/photo-metadata", strings.NewReader(`{"sourcePath":"test.jpg","fingerprint":"abc","capturedAt":"`+tc.date+`","metadata":{"ISO":["400"]}}`))
		setTestPublicationLease(request, tc.token)
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, request)
		if response.Code != tc.status {
			t.Fatalf("status %d body %s, want %d", response.Code, response.Body.String(), tc.status)
		}
	}
	if len(repository.updates) != 1 || repository.updates[0].Metadata["ISO"][0] != "400" {
		t.Fatalf("updates = %#v", repository.updates)
	}
}
