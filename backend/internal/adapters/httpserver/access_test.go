package httpserver

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestAccessControlLoginAndProtection(t *testing.T) {
	access := newAccessControl("correct horse battery staple")
	mux := http.NewServeMux()
	access.register(mux)
	mux.HandleFunc("GET /private", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	handler := access.protect(mux)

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

func TestAccessControlRedirectsDirectMediaNavigationAndReturnsAfterLogin(t *testing.T) {
	access := newAccessControl("secret")
	mux := http.NewServeMux()
	access.register(mux)
	mux.HandleFunc("GET /media/original/{key...}", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	handler := access.protect(mux)

	mediaPath := "/media/original/albums/photo%20one.jpg"
	imageRequest := httptest.NewRequest(http.MethodGet, mediaPath, nil)
	imageRequest.Header.Set("Sec-Fetch-Dest", "image")
	image := httptest.NewRecorder()
	handler.ServeHTTP(image, imageRequest)
	if image.Code != http.StatusUnauthorized {
		t.Fatalf("image fetch status = %d, want %d", image.Code, http.StatusUnauthorized)
	}

	navigationRequest := httptest.NewRequest(http.MethodGet, mediaPath, nil)
	navigationRequest.Header.Set("Sec-Fetch-Dest", "document")
	navigation := httptest.NewRecorder()
	handler.ServeHTTP(navigation, navigationRequest)

	if navigation.Code != http.StatusSeeOther {
		t.Fatalf("navigation status = %d, want %d", navigation.Code, http.StatusSeeOther)
	}
	loginLocation := navigation.Header().Get("Location")
	parsedLoginLocation, err := url.Parse(loginLocation)
	if err != nil {
		t.Fatalf("parse login redirect: %v", err)
	}
	if parsedLoginLocation.Path != "/access/login" {
		t.Fatalf("login redirect path = %q, want /access/login", parsedLoginLocation.Path)
	}
	if returnTo := parsedLoginLocation.Query().Get("return_to"); returnTo != mediaPath {
		t.Fatalf("login return_to = %q, want %q", returnTo, mediaPath)
	}

	form := url.Values{
		"password":  {"secret"},
		"return_to": {mediaPath},
	}
	loginRequest := httptest.NewRequest(http.MethodPost, "/access/login", strings.NewReader(form.Encode()))
	loginRequest.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	login := httptest.NewRecorder()
	handler.ServeHTTP(login, loginRequest)

	if login.Code != http.StatusSeeOther {
		t.Fatalf("login status = %d, want %d", login.Code, http.StatusSeeOther)
	}
	if location := login.Header().Get("Location"); location != mediaPath {
		t.Fatalf("login redirect = %q, want %q", location, mediaPath)
	}
}

func TestAccessControlRejectsExternalLoginReturn(t *testing.T) {
	access := newAccessControl("secret")
	mux := http.NewServeMux()
	access.register(mux)

	form := url.Values{
		"password":  {"secret"},
		"return_to": {"https://example.invalid/stolen"},
	}
	request := httptest.NewRequest(http.MethodPost, "/access/login", strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response := httptest.NewRecorder()
	access.protect(mux).ServeHTTP(response, request)

	if location := response.Header().Get("Location"); location != "/" {
		t.Fatalf("external return redirect = %q, want /", location)
	}
}

func TestAccessControlRejectsWrongPassword(t *testing.T) {
	access := newAccessControl("right")
	mux := http.NewServeMux()
	access.register(mux)

	form := url.Values{"password": {"wrong"}}
	request := httptest.NewRequest(http.MethodPost, "/access/login", strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response := httptest.NewRecorder()
	access.protect(mux).ServeHTTP(response, request)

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

func TestAccessControlAllowsHealthAndSyncPassword(t *testing.T) {
	access := newAccessControl("secret")
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	mux.HandleFunc("GET /api/v1/photos", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	handler := access.protect(mux)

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
	access := newAccessControl("secret")
	mux := http.NewServeMux()
	access.register(mux)

	form := url.Values{"password": {"secret"}}
	request := httptest.NewRequest(http.MethodPost, "/access/login", strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	request.Header.Set("X-Forwarded-Proto", "https")
	response := httptest.NewRecorder()
	access.protect(mux).ServeHTTP(response, request)

	cookies := response.Result().Cookies()
	if len(cookies) != 1 || !cookies[0].Secure {
		t.Fatalf("HTTPS login cookie = %#v, want Secure cookie", cookies)
	}
}
