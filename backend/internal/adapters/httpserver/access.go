package httpserver

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"html/template"
	"net"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	accessCookieName    = "portfolio_access"
	accessCookieTTL     = 30 * 24 * time.Hour
	loginAttemptLimit   = 5
	loginWindowDuration = 5 * time.Minute
	maxLoginClients     = 10_000
	overflowLoginClient = "*"
)

var loginPage = template.Must(template.New("login").Parse(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>Private portfolio</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
    body { min-height: 100vh; margin: 0; display: grid; place-items: center; background: #111; color: #f5f5f5; }
    main { width: min(22rem, calc(100% - 3rem)); }
    h1 { margin: 0 0 .5rem; font-size: 1.6rem; }
    p { color: #aaa; }
    form { display: grid; gap: .75rem; margin-top: 1.5rem; }
    input, button { box-sizing: border-box; width: 100%; border: 1px solid #444; border-radius: .35rem; padding: .8rem; font: inherit; }
    input { background: #1c1c1c; color: inherit; }
    button { border-color: #f5f5f5; background: #f5f5f5; color: #111; cursor: pointer; font-weight: 600; }
    .error { color: #ff9b9b; }
  </style>
</head>
<body>
  <main>
    <h1>Private portfolio</h1>
    <p>Enter the password to continue.</p>
    {{if .Invalid}}<p class="error" role="alert">Incorrect password.</p>{{end}}
    <form method="post" action="/access/login">
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
      <button type="submit">Enter</button>
    </form>
  </main>
</body>
</html>`))

type accessControl struct {
	owner         accessCredential
	credentials   []accessCredential
	cookies       map[string]accessPrincipal
	loginAttempts *loginAttemptLimiter
}

type loginAttemptLimiter struct {
	mu          sync.Mutex
	attempts    map[string]loginAttemptWindow
	lastCleanup time.Time
}

type loginAttemptWindow struct {
	count   int
	resetAt time.Time
}

type accessCredential struct {
	passwordHash [sha256.Size]byte
	cookieValue  string
	principal    accessPrincipal
}

type accessPrincipal struct {
	name string
	// unrestricted is reserved for the SITE_PASSWORD owner/admin credential.
	unrestricted bool
	// allAlbums grants portfolio-wide read access without operator access.
	allAlbums bool
	homeOnly  bool
	albums    map[string]struct{}
}

type accessPrincipalContextKey struct{}

func (p accessPrincipal) albumPaths() []string {
	paths := make([]string, 0, len(p.albums))
	for album := range p.albums {
		paths = append(paths, album)
	}
	sort.Strings(paths)
	return paths
}

func newAccessControl(password, cookieSecret string, config AccessConfig) (accessControl, error) {
	if len(cookieSecret) < 32 {
		return accessControl{}, fmt.Errorf("access cookie secret must be at least 32 characters")
	}
	ownerPrincipal := accessPrincipal{name: "owner", unrestricted: true}
	owner := newAccessCredential(password, cookieSecret, "photo-portfolio-access-v1", ownerPrincipal)
	access := accessControl{
		owner:         owner,
		credentials:   []accessCredential{owner},
		cookies:       map[string]accessPrincipal{owner.cookieValue: ownerPrincipal},
		loginAttempts: &loginAttemptLimiter{attempts: make(map[string]loginAttemptWindow)},
	}
	for _, grant := range config.Grants {
		if owner.passwordMatches(grant.Password) {
			return accessControl{}, fmt.Errorf("album access grant %q duplicates SITE_PASSWORD", grant.Name)
		}
		albums := make(map[string]struct{}, len(grant.Albums))
		for _, album := range grant.Albums {
			albums[album] = struct{}{}
		}
		principal := accessPrincipal{
			name:      grant.Name,
			allAlbums: grant.AllAlbums,
			homeOnly:  grant.HomeOnly,
			albums:    albums,
		}
		messageAlbums := append([]string(nil), grant.Albums...)
		sort.Strings(messageAlbums)
		credential := newAccessCredential(
			grant.Password,
			cookieSecret,
			fmt.Sprintf("photo-portfolio-access-v2\x00%s\x00%t\x00%t\x00%s", grant.Name, grant.AllAlbums, grant.HomeOnly, strings.Join(messageAlbums, "\x00")),
			principal,
		)
		access.credentials = append(access.credentials, credential)
		access.cookies[credential.cookieValue] = principal
	}
	return access, nil
}

func newAccessCredential(password, cookieSecret, message string, principal accessPrincipal) accessCredential {
	passwordHash := sha256.Sum256([]byte(password))
	signer := hmac.New(sha256.New, []byte(cookieSecret))
	_, _ = signer.Write([]byte(message))
	_, _ = signer.Write(passwordHash[:])
	return accessCredential{
		passwordHash: passwordHash,
		cookieValue:  hex.EncodeToString(signer.Sum(nil)),
		principal:    principal,
	}
}

func (a accessControl) register(mux *http.ServeMux) {
	mux.HandleFunc("GET /access/login", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := a.authenticate(r); ok {
			http.Redirect(w, r, "/", http.StatusSeeOther)
			return
		}

		setPrivateHeaders(w)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
		_ = loginPage.Execute(w, struct{ Invalid bool }{Invalid: r.URL.Query().Get("invalid") == "1"})
	})

	mux.HandleFunc("POST /access/login", func(w http.ResponseWriter, r *http.Request) {
		setPrivateHeaders(w)
		client := loginClient(r)
		if allowed, retryAfter := a.loginAttempts.allow(client, time.Now()); !allowed {
			w.Header().Set("Retry-After", strconv.Itoa(max(1, int(retryAfter.Seconds()))))
			http.Error(w, "too many login attempts", http.StatusTooManyRequests)
			return
		}
		if err := r.ParseForm(); err != nil {
			http.Redirect(w, r, "/access/login?invalid=1", http.StatusSeeOther)
			return
		}
		credential, ok := a.credentialForPassword(r.FormValue("password"))
		if !ok {
			http.Redirect(w, r, "/access/login?invalid=1", http.StatusSeeOther)
			return
		}
		a.loginAttempts.reset(client)

		http.SetCookie(w, &http.Cookie{
			Name:     accessCookieName,
			Value:    credential.cookieValue,
			Path:     "/",
			MaxAge:   int(accessCookieTTL.Seconds()),
			Expires:  time.Now().Add(accessCookieTTL),
			HttpOnly: true,
			Secure:   requestIsHTTPS(r),
			SameSite: http.SameSiteLaxMode,
		})
		http.Redirect(w, r, "/", http.StatusSeeOther)
	})

	mux.HandleFunc("POST /access/logout", func(w http.ResponseWriter, r *http.Request) {
		setPrivateHeaders(w)
		http.SetCookie(w, &http.Cookie{
			Name:     accessCookieName,
			Path:     "/",
			MaxAge:   -1,
			Expires:  time.Unix(1, 0),
			HttpOnly: true,
			Secure:   requestIsHTTPS(r),
			SameSite: http.SameSiteLaxMode,
		})
		http.Redirect(w, r, "/access/login", http.StatusSeeOther)
	})

	mux.HandleFunc("GET /access/check", func(w http.ResponseWriter, r *http.Request) {
		setPrivateHeaders(w)
		if _, ok := a.authenticate(r); !ok {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}

func (l *loginAttemptLimiter) allow(client string, now time.Time) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.lastCleanup.IsZero() || now.Sub(l.lastCleanup) >= loginWindowDuration {
		for key, window := range l.attempts {
			if !now.Before(window.resetAt) {
				delete(l.attempts, key)
			}
		}
		l.lastCleanup = now
	}
	if _, known := l.attempts[client]; !known && len(l.attempts) >= maxLoginClients {
		client = overflowLoginClient
	}
	window, ok := l.attempts[client]
	if !ok || !now.Before(window.resetAt) {
		l.attempts[client] = loginAttemptWindow{count: 1, resetAt: now.Add(loginWindowDuration)}
		return true, 0
	}
	if window.count >= loginAttemptLimit {
		return false, window.resetAt.Sub(now)
	}
	window.count++
	l.attempts[client] = window
	return true, 0
}

func (l *loginAttemptLimiter) reset(client string) {
	l.mu.Lock()
	delete(l.attempts, client)
	delete(l.attempts, overflowLoginClient)
	l.mu.Unlock()
}

func loginClient(r *http.Request) string {
	if address := net.ParseIP(strings.TrimSpace(r.Header.Get("CF-Connecting-IP"))); address != nil {
		return address.String()
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil {
		return host
	}
	return r.RemoteAddr
}

func (a accessControl) protect(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" || strings.HasPrefix(r.URL.Path, "/access/") {
			next.ServeHTTP(w, r)
			return
		}
		principal, ok := a.authenticate(r)
		if !ok {
			setPrivateHeaders(w)
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if !principal.unrestricted && !scopedPortfolioRoute(r, principal) {
			setPrivateHeaders(w)
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Cache-Control", "private, no-cache")
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), accessPrincipalContextKey{}, principal)))
	})
}

func (a accessControl) authenticate(r *http.Request) (accessPrincipal, bool) {
	if a.owner.passwordMatches(r.Header.Get("X-Portfolio-Password")) {
		return a.owner.principal, true
	}
	cookie, err := r.Cookie(accessCookieName)
	if err != nil {
		return accessPrincipal{}, false
	}
	principal, ok := a.cookies[cookie.Value]
	return principal, ok
}

func (a accessControl) credentialForPassword(password string) (accessCredential, bool) {
	for _, credential := range a.credentials {
		if credential.passwordMatches(password) {
			return credential, true
		}
	}
	return accessCredential{}, false
}

func (c accessCredential) passwordMatches(password string) bool {
	if password == "" {
		return false
	}
	providedHash := sha256.Sum256([]byte(password))
	return hmac.Equal(providedHash[:], c.passwordHash[:])
}

func scopedPortfolioRoute(r *http.Request, principal accessPrincipal) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	if principal.homeOnly {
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

func requestPrincipal(r *http.Request) (accessPrincipal, bool) {
	principal, ok := r.Context().Value(accessPrincipalContextKey{}).(accessPrincipal)
	return principal, ok
}

func requestIsHTTPS(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Proto"), ",")[0]), "https")
}

func setPrivateHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
}
