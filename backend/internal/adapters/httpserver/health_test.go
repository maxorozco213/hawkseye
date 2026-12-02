package httpserver

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"photo-portfolio/auth/internal/adapters/httpserver/internal/testutil"
	accesssvc "photo-portfolio/auth/internal/core/services/access"
)

type serviceHealthFixture struct{ failed bool }

func (h serviceHealthFixture) Health(context.Context) error {
	if h.failed {
		return errors.New("private database details")
	}
	return nil
}

func (h serviceHealthFixture) HealthChecks(ctx context.Context) map[string]error {
	return map[string]error{"database": h.Health(ctx), "object_storage": nil}
}

func TestReadinessReportsDependencyFailuresWithoutExposingErrors(t *testing.T) {
	for _, failed := range []bool{false, true} {
		server, err := New("0", "password", strings.Repeat("s", 32), accesssvc.Config{}, serviceHealthFixture{failed}, nil, testutil.Logger{})
		if err != nil {
			t.Fatal(err)
		}
		response := httptest.NewRecorder()
		server.Handler.ServeHTTP(response, httptest.NewRequest("GET", "/healthz", nil))
		wantCode, wantStatus, wantDatabase := 200, "healthy", "healthy"
		if failed {
			wantCode, wantStatus, wantDatabase = 503, "degraded", "down"
		}
		if response.Code != wantCode {
			t.Fatalf("status = %d, want %d", response.Code, wantCode)
		}
		var report struct {
			Status   string
			Services map[string]string
		}
		if err := json.Unmarshal(response.Body.Bytes(), &report); err != nil {
			t.Fatal(err)
		}
		if report.Status != wantStatus || report.Services["database"] != wantDatabase || report.Services["object_storage"] != "healthy" {
			t.Fatalf("unexpected readiness report: %+v", report)
		}
		if strings.Contains(response.Body.String(), "private") {
			t.Fatal("exposed internal error")
		}
		if response.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("health must not be cached")
		}
	}
}
