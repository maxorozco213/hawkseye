package generation

import (
	"errors"
	"net/http"

	"photo-portfolio/auth/internal/adapters/httpserver/shared"
	"photo-portfolio/auth/internal/core/models"
	"photo-portfolio/auth/internal/core/services/generations"
)

const publicationLeaseHeader = "X-Photo-Publication-Lease"

func (h handlers) acquireLease(w http.ResponseWriter, r *http.Request) {
	lease, err := h.service.AcquireLease(r.Context())
	if errors.Is(err, generations.ErrLeaseToken) {
		h.logger.Warn("publication lease token generation failed", "error", err)
		http.Error(w, "could not acquire publication lease", http.StatusInternalServerError)
		return
	}
	if err != nil {
		writePublicationLeaseError(w, err, "acquire", h.logger)
		return
	}
	shared.WriteJSON(w, http.StatusCreated, lease)
}

func (h handlers) renewLease(w http.ResponseWriter, r *http.Request) {
	lease, err := h.service.RenewLease(r.Context(), r.Header.Get(publicationLeaseHeader))
	if err != nil {
		writePublicationLeaseError(w, err, "renew", h.logger)
		return
	}
	shared.WriteJSON(w, http.StatusOK, lease)
}

func (h handlers) releaseLease(w http.ResponseWriter, r *http.Request) {
	if err := h.service.ReleaseLease(r.Context(), r.Header.Get(publicationLeaseHeader)); err != nil {
		writePublicationLeaseError(w, err, "release", h.logger)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// leased wraps a mutating handler so it runs only while the caller holds the
// publication lease, keeping the mutation lock for the whole request.
func (h handlers) leased(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		guard, err := h.service.LockMutation(r.Context(), r.Header.Get(publicationLeaseHeader))
		if err != nil {
			writePublicationLeaseError(w, err, "validate", h.logger)
			return
		}
		defer func() {
			if err := guard.Release(); err != nil {
				h.logger.Warn("publication mutation lock release failed", "error", err)
			}
		}()
		next(w, r)
	}
}

func writePublicationLeaseError(w http.ResponseWriter, err error, operation string, logger shared.Logger) {
	if errors.Is(err, models.ErrPublicationLeaseHeld) || errors.Is(err, models.ErrPublicationLeaseLost) {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	logger.Warn("publication lease operation failed", "operation", operation, "error", err)
	http.Error(w, "could not "+operation+" publication lease", http.StatusServiceUnavailable)
}
