// Package access handles portfolio sign-in: the login page, signed access
// cookies, login rate limiting, and the middleware that authenticates every
// request and attaches its viewer to the request context.
package access

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"sort"
	"strings"

	accesssvc "photo-portfolio/auth/internal/core/services/access"
)

// Control authenticates requests against the owner password and the
// configured access grants.
type Control struct {
	owner         credential
	credentials   []credential
	cookies       map[string]accesssvc.Principal
	loginAttempts *loginAttemptLimiter
}

type credential struct {
	passwordHash [sha256.Size]byte
	cookieValue  string
	principal    accesssvc.Principal
}

// New builds access control for the owner password and config's grants.
// cookieSecret signs access cookies and must be at least 32 characters.
func New(password, cookieSecret string, config accesssvc.Config) (Control, error) {
	if len(cookieSecret) < 32 {
		return Control{}, fmt.Errorf("access cookie secret must be at least 32 characters")
	}
	ownerPrincipal := accesssvc.Owner()
	owner := newCredential(password, cookieSecret, "photo-portfolio-access-v1", ownerPrincipal)
	control := Control{
		owner:         owner,
		credentials:   []credential{owner},
		cookies:       map[string]accesssvc.Principal{owner.cookieValue: ownerPrincipal},
		loginAttempts: &loginAttemptLimiter{attempts: make(map[string]loginAttemptWindow)},
	}
	for _, grant := range config.Grants {
		if owner.passwordMatches(grant.Password) {
			return Control{}, fmt.Errorf("album access grant %q duplicates SITE_PASSWORD", grant.Name)
		}
		principal := accesssvc.FromGrant(grant)
		messageAlbums := append([]string(nil), grant.Albums...)
		sort.Strings(messageAlbums)
		credential := newCredential(
			grant.Password,
			cookieSecret,
			fmt.Sprintf("photo-portfolio-access-v2\x00%s\x00%t\x00%t\x00%s", grant.Name, grant.AllAlbums, grant.HomeOnly, strings.Join(messageAlbums, "\x00")),
			principal,
		)
		control.credentials = append(control.credentials, credential)
		control.cookies[credential.cookieValue] = principal
	}
	return control, nil
}

func newCredential(password, cookieSecret, message string, principal accesssvc.Principal) credential {
	passwordHash := sha256.Sum256([]byte(password))
	signer := hmac.New(sha256.New, []byte(cookieSecret))
	_, _ = signer.Write([]byte(message))
	_, _ = signer.Write(passwordHash[:])
	return credential{
		passwordHash: passwordHash,
		cookieValue:  hex.EncodeToString(signer.Sum(nil)),
		principal:    principal,
	}
}

// Protect requires a signed-in viewer for every route except health and
// sign-in, limits scoped viewers to read-only portfolio routes, and attaches
// the viewer to the request context.
func (c Control) Protect(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" || strings.HasPrefix(r.URL.Path, "/access/") {
			next.ServeHTTP(w, r)
			return
		}
		principal, ok := c.authenticate(r)
		if !ok {
			setPrivateHeaders(w)
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if !principal.Unrestricted() && !scopedPortfolioRoute(r, principal) {
			setPrivateHeaders(w)
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Cache-Control", "private, no-cache")
		next.ServeHTTP(w, r.WithContext(accesssvc.WithPrincipal(r.Context(), principal)))
	})
}

func (c Control) authenticate(r *http.Request) (accesssvc.Principal, bool) {
	if c.owner.passwordMatches(r.Header.Get("X-Portfolio-Password")) {
		return c.owner.principal, true
	}
	cookie, err := r.Cookie(accessCookieName)
	if err != nil {
		return accesssvc.Principal{}, false
	}
	principal, ok := c.cookies[cookie.Value]
	return principal, ok
}

func (c Control) credentialForPassword(password string) (credential, bool) {
	for _, credential := range c.credentials {
		if credential.passwordMatches(password) {
			return credential, true
		}
	}
	return credential{}, false
}

func (c credential) passwordMatches(password string) bool {
	if password == "" {
		return false
	}
	providedHash := sha256.Sum256([]byte(password))
	return hmac.Equal(providedHash[:], c.passwordHash[:])
}

// scopedPortfolioRoute reports whether a non-owner viewer may use the route:
// read-only portfolio and media routes, or only the home page and media for
// home-only viewers.
func scopedPortfolioRoute(r *http.Request, principal accesssvc.Principal) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	if principal.HomeOnly() {
		return r.URL.Path == "/api/v1/portfolio/home" ||
			strings.HasPrefix(r.URL.Path, "/media/original/") ||
			strings.HasPrefix(r.URL.Path, "/media/thumbnail/")
	}
	return r.URL.Path == "/api/v1/portfolio/home" ||
		r.URL.Path == "/api/v1/portfolio/recents" ||
		r.URL.Path == "/api/v1/portfolio/albums" ||
		strings.HasPrefix(r.URL.Path, "/api/v1/portfolio/albums/") ||
		r.URL.Path == "/api/v1/portfolio/search" ||
		r.URL.Path == "/api/photos" ||
		strings.HasPrefix(r.URL.Path, "/media/original/") ||
		strings.HasPrefix(r.URL.Path, "/media/thumbnail/")
}
