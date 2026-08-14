package httpserver

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"html/template"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	accessCookieName = "portfolio_access"
	accessCookieTTL  = 30 * 24 * time.Hour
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
      {{if .ReturnTo}}<input type="hidden" name="return_to" value="{{.ReturnTo}}">{{end}}
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
      <button type="submit">Enter</button>
    </form>
  </main>
</body>
</html>`))

type accessControl struct {
	passwordHash [sha256.Size]byte
	cookieValue  string
}

func newAccessControl(password string) accessControl {
	passwordHash := sha256.Sum256([]byte(password))
	signer := hmac.New(sha256.New, passwordHash[:])
	_, _ = signer.Write([]byte("photo-portfolio-access-v1"))
	return accessControl{
		passwordHash: passwordHash,
		cookieValue:  hex.EncodeToString(signer.Sum(nil)),
	}
}

func (a accessControl) register(mux *http.ServeMux) {
	mux.HandleFunc("GET /access/login", func(w http.ResponseWriter, r *http.Request) {
		returnTo := validReturnTo(r.URL.Query().Get("return_to"))
		if a.authorized(r) {
			http.Redirect(w, r, returnDestination(returnTo), http.StatusSeeOther)
			return
		}

		setPrivateHeaders(w)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
		_ = loginPage.Execute(w, struct {
			Invalid  bool
			ReturnTo string
		}{
			Invalid:  r.URL.Query().Get("invalid") == "1",
			ReturnTo: returnTo,
		})
	})

	mux.HandleFunc("POST /access/login", func(w http.ResponseWriter, r *http.Request) {
		setPrivateHeaders(w)
		if err := r.ParseForm(); err != nil {
			http.Redirect(w, r, "/access/login?invalid=1", http.StatusSeeOther)
			return
		}
		returnTo := validReturnTo(r.FormValue("return_to"))
		if !a.passwordMatches(r.FormValue("password")) {
			query := url.Values{"invalid": {"1"}}
			if returnTo != "" {
				query.Set("return_to", returnTo)
			}
			http.Redirect(w, r, "/access/login?"+query.Encode(), http.StatusSeeOther)
			return
		}

		http.SetCookie(w, &http.Cookie{
			Name:     accessCookieName,
			Value:    a.cookieValue,
			Path:     "/",
			MaxAge:   int(accessCookieTTL.Seconds()),
			Expires:  time.Now().Add(accessCookieTTL),
			HttpOnly: true,
			Secure:   requestIsHTTPS(r),
			SameSite: http.SameSiteLaxMode,
		})
		http.Redirect(w, r, returnDestination(returnTo), http.StatusSeeOther)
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
		if !a.authorized(r) {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}

func (a accessControl) protect(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" || strings.HasPrefix(r.URL.Path, "/access/") {
			next.ServeHTTP(w, r)
			return
		}
		if !a.authorized(r) {
			setPrivateHeaders(w)
			if isDirectMediaNavigation(r) {
				query := url.Values{"return_to": {r.URL.RequestURI()}}
				http.Redirect(w, r, "/access/login?"+query.Encode(), http.StatusSeeOther)
				return
			}
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Cache-Control", "private, no-cache")
		next.ServeHTTP(w, r)
	})
}

func isDirectMediaNavigation(r *http.Request) bool {
	if r.Method != http.MethodGet || !strings.HasPrefix(r.URL.Path, "/media/") {
		return false
	}
	return strings.EqualFold(r.Header.Get("Sec-Fetch-Dest"), "document") ||
		strings.Contains(strings.ToLower(r.Header.Get("Accept")), "text/html")
}

func validReturnTo(candidate string) string {
	candidate = strings.TrimSpace(candidate)
	if !strings.HasPrefix(candidate, "/") || strings.HasPrefix(candidate, "//") || strings.Contains(candidate, `\`) {
		return ""
	}
	parsed, err := url.ParseRequestURI(candidate)
	if err != nil || parsed.IsAbs() || parsed.Host != "" {
		return ""
	}
	return candidate
}

func returnDestination(returnTo string) string {
	if returnTo == "" {
		return "/"
	}
	return returnTo
}

func (a accessControl) authorized(r *http.Request) bool {
	if a.passwordMatches(r.Header.Get("X-Portfolio-Password")) {
		return true
	}
	cookie, err := r.Cookie(accessCookieName)
	return err == nil && hmac.Equal([]byte(cookie.Value), []byte(a.cookieValue))
}

func (a accessControl) passwordMatches(password string) bool {
	providedHash := sha256.Sum256([]byte(password))
	return hmac.Equal(providedHash[:], a.passwordHash[:])
}

func requestIsHTTPS(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Proto"), ",")[0]), "https")
}

func setPrivateHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
}
