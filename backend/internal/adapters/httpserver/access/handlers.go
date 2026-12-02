package access

import (
	"html/template"
	"net/http"
	"strconv"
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
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
      <button type="submit">Enter</button>
    </form>
  </main>
</body>
</html>`))

func (c Control) showLogin(w http.ResponseWriter, r *http.Request) {
	if _, ok := c.authenticate(r); ok {
		http.Redirect(w, r, "/", http.StatusSeeOther)
		return
	}

	setPrivateHeaders(w)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
	_ = loginPage.Execute(w, struct{ Invalid bool }{Invalid: r.URL.Query().Get("invalid") == "1"})
}

func (c Control) login(w http.ResponseWriter, r *http.Request) {
	setPrivateHeaders(w)
	client := loginClient(r)
	if allowed, retryAfter := c.loginAttempts.allow(client, time.Now()); !allowed {
		w.Header().Set("Retry-After", strconv.Itoa(max(1, int(retryAfter.Seconds()))))
		http.Error(w, "too many login attempts", http.StatusTooManyRequests)
		return
	}
	if err := r.ParseForm(); err != nil {
		http.Redirect(w, r, "/access/login?invalid=1", http.StatusSeeOther)
		return
	}
	credential, ok := c.credentialForPassword(r.FormValue("password"))
	if !ok {
		http.Redirect(w, r, "/access/login?invalid=1", http.StatusSeeOther)
		return
	}
	c.loginAttempts.reset(client)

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
}

func (c Control) logout(w http.ResponseWriter, r *http.Request) {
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
}

func (c Control) check(w http.ResponseWriter, r *http.Request) {
	setPrivateHeaders(w)
	if _, ok := c.authenticate(r); !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func requestIsHTTPS(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Proto"), ",")[0]), "https")
}

func setPrivateHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
}
