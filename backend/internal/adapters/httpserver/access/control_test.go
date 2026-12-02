package access

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	accesssvc "photo-portfolio/auth/internal/core/services/access"
)

const testCookieSecret = "0123456789abcdef0123456789abcdef"

func TestAccessControlLoginAndProtection(t *testing.T) {
	access, err := New("correct horse battery staple", testCookieSecret, accesssvc.Config{})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	access.Register(mux)
	mux.HandleFunc("GET /private", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	handler := access.Protect(mux)

	unauthorized := httptest.NewRecorder()
	handler.ServeHTTP(unauthorized, httptest.NewRequest(http.MethodGet, "/private", nil))
	if unauthorized.Code != http.StatusUnauthorized {
		t.Fatalf("unauthorized status = %d, want %d", unauthorized.Code, http.StatusUnauthorized)
	}
	if cacheControl := unauthorized.Header().Get("Cache-Control"); cacheControl != "no-store" {
		t.Fatalf("unauthorized Cache-Control = %q, want no-store", cacheControl)
	}

	form := url.Values{"password": {"correct horse battery staple"}}
	loginRequest := httptest.NewRequest(http.MethodPost, "/access/login", strings.NewReader(form.Encode()))
	loginRequest.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	login := httptest.NewRecorder()
	handler.ServeHTTP(login, loginRequest)
	if login.Code != http.StatusSeeOther {
		t.Fatalf("login status = %d, want %d", login.Code, http.StatusSeeOther)
	}
	if location := login.Header().Get("Location"); location != "/" {
		t.Fatalf("login redirect = %q, want /", location)
	}

	cookies := login.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != accessCookieName || !cookies[0].HttpOnly {
		t.Fatalf("login cookie = %#v, want one HTTP-only access cookie", cookies)
	}

	authorizedRequest := httptest.NewRequest(http.MethodGet, "/private", nil)
	authorizedRequest.AddCookie(cookies[0])
	authorized := httptest.NewRecorder()
	handler.ServeHTTP(authorized, authorizedRequest)
	if authorized.Code != http.StatusOK {
		t.Fatalf("authorized status = %d, want %d", authorized.Code, http.StatusOK)
	}
}

func TestAccessControlRejectsWrongPassword(t *testing.T) {
	access, err := New("right", testCookieSecret, accesssvc.Config{})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	access.Register(mux)

	form := url.Values{"password": {"wrong"}}
	request := httptest.NewRequest(http.MethodPost, "/access/login", strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response := httptest.NewRecorder()
	access.Protect(mux).ServeHTTP(response, request)

	if response.Code != http.StatusSeeOther {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusSeeOther)
	}
	if location := response.Header().Get("Location"); location != "/access/login?invalid=1" {
		t.Fatalf("redirect = %q, want invalid login page", location)
	}
	if cookies := response.Result().Cookies(); len(cookies) != 0 {
		t.Fatalf("wrong password set cookies: %#v", cookies)
	}
}

func TestAccessControlRateLimitsRepeatedLogins(t *testing.T) {
	access, err := New("right", testCookieSecret, accesssvc.Config{})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	access.Register(mux)
	handler := access.Protect(mux)

	for attempt := 0; attempt < loginAttemptLimit; attempt++ {
		response := performLogin(handler, "wrong", "192.0.2.10:1234", "")
		if response.Code != http.StatusSeeOther {
			t.Fatalf("attempt %d status = %d, want 303", attempt+1, response.Code)
		}
	}
	blocked := performLogin(handler, "right", "192.0.2.10:1234", "")
	if blocked.Code != http.StatusTooManyRequests || blocked.Header().Get("Retry-After") == "" {
		t.Fatalf("blocked response = %d, Retry-After %q", blocked.Code, blocked.Header().Get("Retry-After"))
	}

	otherClient := performLogin(handler, "right", "192.0.2.11:1234", "")
	if otherClient.Code != http.StatusSeeOther || len(otherClient.Result().Cookies()) != 1 {
		t.Fatalf("other client response = %d, cookies %#v", otherClient.Code, otherClient.Result().Cookies())
	}
}

func TestLoginClientUsesCloudflareAddressOnlyWhenValid(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/access/login", nil)
	request.RemoteAddr = "192.0.2.20:1234"
	request.Header.Set("X-Forwarded-For", "198.51.100.1")
	if got := loginClient(request); got != "192.0.2.20" {
		t.Fatalf("client with X-Forwarded-For = %q, want direct peer", got)
	}
	request.Header.Set("CF-Connecting-IP", "203.0.113.4")
	if got := loginClient(request); got != "203.0.113.4" {
		t.Fatalf("client with Cloudflare header = %q", got)
	}
}

func TestLoginAttemptLimiterResetsAfterSuccess(t *testing.T) {
	limiter := &loginAttemptLimiter{attempts: make(map[string]loginAttemptWindow)}
	now := time.Unix(1_700_000_000, 0)
	for attempt := 0; attempt < loginAttemptLimit; attempt++ {
		if allowed, _ := limiter.allow("client", now); !allowed {
			t.Fatalf("attempt %d unexpectedly blocked", attempt+1)
		}
	}
	limiter.reset("client")
	if allowed, _ := limiter.allow("client", now); !allowed {
		t.Fatal("attempt after successful-login reset was blocked")
	}
}

func TestAccessControlAllowsHealthAndSyncPassword(t *testing.T) {
	access, err := New("secret", testCookieSecret, accesssvc.Config{})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	mux.HandleFunc("GET /api/v1/photos", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	handler := access.Protect(mux)

	health := httptest.NewRecorder()
	handler.ServeHTTP(health, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if health.Code != http.StatusOK {
		t.Fatalf("health status = %d, want %d", health.Code, http.StatusOK)
	}

	request := httptest.NewRequest(http.MethodGet, "/api/v1/photos", nil)
	request.Header.Set("X-Portfolio-Password", "secret")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("sync status = %d, want %d", response.Code, http.StatusOK)
	}
}

func TestAccessCookieUsesForwardedHTTPS(t *testing.T) {
	access, err := New("secret", testCookieSecret, accesssvc.Config{})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	access.Register(mux)

	form := url.Values{"password": {"secret"}}
	request := httptest.NewRequest(http.MethodPost, "/access/login", strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	request.Header.Set("X-Forwarded-Proto", "https")
	response := httptest.NewRecorder()
	access.Protect(mux).ServeHTTP(response, request)

	cookies := response.Result().Cookies()
	if len(cookies) != 1 || !cookies[0].Secure {
		t.Fatalf("HTTPS login cookie = %#v, want Secure cookie", cookies)
	}
}

func TestScopedAccessAllowsPortfolioAndBlocksOperatorRoutes(t *testing.T) {
	access, err := New("owner-secret", testCookieSecret, accesssvc.Config{Grants: []accesssvc.Grant{{
		Name: "client", Password: "client-secret", Albums: []string{"clients/smith"},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	access.Register(mux)
	mux.HandleFunc("GET /api/v1/portfolio/albums", func(w http.ResponseWriter, r *http.Request) {
		principal, ok := accesssvc.FromContext(r.Context())
		if !ok || principal.Name() != "client" {
			t.Fatalf("principal = %#v, %v", principal, ok)
		}
		w.WriteHeader(http.StatusOK)
	})
	mux.HandleFunc("GET /private/v1/catalog/photos", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	handler := access.Protect(mux)
	cookie := loginCookie(t, handler, "client-secret")

	portfolioRequest := httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/albums", nil)
	portfolioRequest.AddCookie(cookie)
	portfolio := httptest.NewRecorder()
	handler.ServeHTTP(portfolio, portfolioRequest)
	if portfolio.Code != http.StatusOK {
		t.Fatalf("portfolio status = %d, want 200", portfolio.Code)
	}

	operatorRequest := httptest.NewRequest(http.MethodGet, "/private/v1/catalog/photos", nil)
	operatorRequest.AddCookie(cookie)
	operator := httptest.NewRecorder()
	handler.ServeHTTP(operator, operatorRequest)
	if operator.Code != http.StatusForbidden {
		t.Fatalf("operator status = %d, want 403", operator.Code)
	}

	headerRequest := httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/albums", nil)
	headerRequest.Header.Set("X-Portfolio-Password", "client-secret")
	headerResponse := httptest.NewRecorder()
	handler.ServeHTTP(headerResponse, headerRequest)
	if headerResponse.Code != http.StatusUnauthorized {
		t.Fatalf("scoped header status = %d, want 401", headerResponse.Code)
	}
}

func TestAllAlbumsAccessAllowsPortfolioButNotOperatorRoutes(t *testing.T) {
	access, err := New("owner-secret", testCookieSecret, accesssvc.Config{Grants: []accesssvc.Grant{{
		Name: "all-albums", Password: "all-albums-secret", AllAlbums: true,
	}}})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	access.Register(mux)
	mux.HandleFunc("GET /api/v1/portfolio/albums", func(w http.ResponseWriter, r *http.Request) {
		principal, ok := accesssvc.FromContext(r.Context())
		if !ok || principal.Name() != "all-albums" || !principal.AllAlbums() || principal.Unrestricted() {
			t.Fatalf("principal = %#v, %v", principal, ok)
		}
		w.WriteHeader(http.StatusOK)
	})
	mux.HandleFunc("GET /private/v1/catalog/photos", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	handler := access.Protect(mux)
	cookie := loginCookie(t, handler, "all-albums-secret")

	portfolioRequest := httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/albums", nil)
	portfolioRequest.AddCookie(cookie)
	portfolio := httptest.NewRecorder()
	handler.ServeHTTP(portfolio, portfolioRequest)
	if portfolio.Code != http.StatusOK {
		t.Fatalf("portfolio status = %d, want 200", portfolio.Code)
	}

	operatorRequest := httptest.NewRequest(http.MethodGet, "/private/v1/catalog/photos", nil)
	operatorRequest.AddCookie(cookie)
	operator := httptest.NewRecorder()
	handler.ServeHTTP(operator, operatorRequest)
	if operator.Code != http.StatusForbidden {
		t.Fatalf("operator status = %d, want 403", operator.Code)
	}

	headerRequest := httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/albums", nil)
	headerRequest.Header.Set("X-Portfolio-Password", "all-albums-secret")
	headerResponse := httptest.NewRecorder()
	handler.ServeHTTP(headerResponse, headerRequest)
	if headerResponse.Code != http.StatusUnauthorized {
		t.Fatalf("all-albums header status = %d, want 401", headerResponse.Code)
	}
}

func TestHomeOnlyAccessAllowsHomeAndFeaturedMedia(t *testing.T) {
	access, err := New("owner-secret", testCookieSecret, accesssvc.Config{Grants: []accesssvc.Grant{{
		Name: "featured", Password: "featured-secret", HomeOnly: true,
	}}})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	access.Register(mux)
	for _, route := range []string{
		"GET /api/v1/portfolio/home",
		"GET /api/v1/portfolio/albums",
		"GET /api/v1/portfolio/search",
		"GET /api/v1/portfolio/recents",
		"GET /media/original/photo.jpg",
	} {
		mux.HandleFunc(route, func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusOK)
		})
	}
	handler := access.Protect(mux)
	cookie := loginCookie(t, handler, "featured-secret")

	for _, target := range []string{"/api/v1/portfolio/home", "/media/original/photo.jpg"} {
		request := httptest.NewRequest(http.MethodGet, target, nil)
		request.AddCookie(cookie)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusOK {
			t.Errorf("GET %s status = %d, want 200", target, response.Code)
		}
	}
	for _, target := range []string{"/api/v1/portfolio/recents", "/api/v1/portfolio/albums", "/api/v1/portfolio/search", "/api/photos"} {
		request := httptest.NewRequest(http.MethodGet, target, nil)
		request.AddCookie(cookie)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusForbidden {
			t.Errorf("GET %s status = %d, want 403", target, response.Code)
		}
	}
}

func TestScopedCookieIsInvalidAfterGrantRemoval(t *testing.T) {
	configured, err := New("owner-secret", testCookieSecret, accesssvc.Config{Grants: []accesssvc.Grant{{
		Name: "client", Password: "client-secret", Albums: []string{"clients/smith"},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	configuredMux := http.NewServeMux()
	configured.Register(configuredMux)
	cookie := loginCookie(t, configured.Protect(configuredMux), "client-secret")

	restarted, err := New("owner-secret", testCookieSecret, accesssvc.Config{})
	if err != nil {
		t.Fatal(err)
	}
	restartedMux := http.NewServeMux()
	restartedMux.HandleFunc("GET /api/v1/portfolio/albums", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	request := httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/albums", nil)
	request.AddCookie(cookie)
	response := httptest.NewRecorder()
	restarted.Protect(restartedMux).ServeHTTP(response, request)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("removed grant status = %d, want 401", response.Code)
	}
}

func TestAccessControlRejectsOwnerPasswordInGrant(t *testing.T) {
	_, err := New("same", testCookieSecret, accesssvc.Config{Grants: []accesssvc.Grant{{
		Name: "client", Password: "same", Albums: []string{"clients/smith"},
	}}})
	if err == nil {
		t.Fatal("expected duplicate SITE_PASSWORD error")
	}
}

func TestAccessCookieDependsOnIndependentSecret(t *testing.T) {
	first, err := New("owner-secret", testCookieSecret, accesssvc.Config{})
	if err != nil {
		t.Fatal(err)
	}
	second, err := New("owner-secret", "abcdef0123456789abcdef0123456789", accesssvc.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if first.owner.cookieValue == second.owner.cookieValue {
		t.Fatal("cookie value must change when ACCESS_COOKIE_SECRET changes")
	}
}

func TestAccessControlRejectsShortCookieSecret(t *testing.T) {
	if _, err := New("owner-secret", "too-short", accesssvc.Config{}); err == nil {
		t.Fatal("expected short cookie secret error")
	}
}

func TestScopedPortfolioRouteUsesAnExplicitAllowlist(t *testing.T) {
	allowed := []string{
		"/api/v1/portfolio/recents",
		"/api/v1/portfolio/home",
		"/api/v1/portfolio/albums",
		"/api/v1/portfolio/albums/clients/smith",
		"/api/v1/portfolio/search",
		"/api/photos",
		"/media/original/photo.jpg",
		"/media/thumbnail/photo.webp",
	}
	for _, target := range allowed {
		if !scopedPortfolioRoute(httptest.NewRequest(http.MethodGet, target, nil), accesssvc.Principal{}) {
			t.Errorf("GET %s should allow scoped access", target)
		}
	}
	denied := []string{
		"/api/v1/portfolio/admin",
		"/media/admin/photo.jpg",
		"/private/v1/catalog/photos",
	}
	for _, target := range denied {
		if scopedPortfolioRoute(httptest.NewRequest(http.MethodGet, target, nil), accesssvc.Principal{}) {
			t.Errorf("GET %s should deny scoped access", target)
		}
	}
	if scopedPortfolioRoute(httptest.NewRequest(http.MethodPost, "/api/v1/portfolio/albums", nil), accesssvc.Principal{}) {
		t.Error("POST portfolio route should deny scoped access")
	}
}

func loginCookie(t *testing.T, handler http.Handler, password string) *http.Cookie {
	t.Helper()
	form := url.Values{"password": {password}}
	request := httptest.NewRequest(http.MethodPost, "/access/login", strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusSeeOther {
		t.Fatalf("login status = %d, want 303", response.Code)
	}
	cookies := response.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("login cookies = %#v, want one", cookies)
	}
	return cookies[0]
}

func performLogin(handler http.Handler, password, remoteAddr, cloudflareAddress string) *httptest.ResponseRecorder {
	form := url.Values{"password": {password}}
	request := httptest.NewRequest(http.MethodPost, "/access/login", strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	request.RemoteAddr = remoteAddr
	if cloudflareAddress != "" {
		request.Header.Set("CF-Connecting-IP", cloudflareAddress)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}
