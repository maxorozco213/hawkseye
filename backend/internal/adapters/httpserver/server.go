package httpserver

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/maximilian/photo-portfolio/auth/internal/interfaces"
	"github.com/maximilian/photo-portfolio/auth/internal/services/auth"
)

func New(port string, authService interfaces.AuthService, logger Logger) *http.Server {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := authService.Health(ctx); err != nil {
			logger.Warn("health check failed", "error", err)
			http.Error(w, err.Error(), http.StatusServiceUnavailable)
			return
		}
		logger.Debug("health check ok")
		w.WriteHeader(http.StatusOK)
	})

	mux.HandleFunc("POST /api/v1/signup", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Email    string `json:"email"`
			Password string `json:"password"`
		}

		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			http.Error(w, "invalid payload", http.StatusBadRequest)
			return
		}

		user, err := authService.SignUp(r.Context(), payload.Email, payload.Password)
		if err != nil {
			logger.Warn("signup failed", "error", err)
			status := http.StatusBadRequest
			if errors.Is(err, auth.ErrNotImplemented) {
				status = http.StatusNotImplemented
			}
			http.Error(w, err.Error(), status)
			return
		}

		writeJSON(w, http.StatusCreated, user)
	})

	mux.HandleFunc("POST /api/v1/login", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Email    string `json:"email"`
			Password string `json:"password"`
		}

		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			http.Error(w, "invalid payload", http.StatusBadRequest)
			return
		}

		token, err := authService.Login(r.Context(), payload.Email, payload.Password)
		if err != nil {
			logger.Warn("login failed", "error", err)
			status := http.StatusUnauthorized
			if errors.Is(err, auth.ErrNotImplemented) {
				status = http.StatusNotImplemented
			}
			http.Error(w, err.Error(), status)
			return
		}

		writeJSON(w, http.StatusOK, map[string]string{"token": token})
	})

	mux.HandleFunc("GET /api/v1/profile", func(w http.ResponseWriter, r *http.Request) {
		token := r.Header.Get("Authorization")
		user, err := authService.ValidateToken(r.Context(), token)
		if err != nil {
			logger.Warn("profile fetch failed", "error", err)
			http.Error(w, err.Error(), http.StatusUnauthorized)
			return
		}
		writeJSON(w, http.StatusOK, user)
	})

	return &http.Server{
		Addr:         ":" + port,
		Handler:      mux,
		ReadTimeout:  5 * time.Second,
		WriteTimeout: 10 * time.Second,
	}
}

type Logger interface {
	Debug(msg string, args ...any)
	Warn(msg string, args ...any)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
