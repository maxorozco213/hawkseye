package httpserver

import (
	"errors"
	"io"
	"net/http"
	"path"
	"strconv"
	"strings"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

func registerMediaRoutes(
	mux *http.ServeMux,
	catalog interfaces.PortfolioCatalog,
	photoService interfaces.PhotoService,
	logger Logger,
) {
	for _, route := range []struct {
		kind    string
		pattern string
	}{
		{kind: "original", pattern: "GET /media/original/{key...}"},
		{kind: "original", pattern: "HEAD /media/original/{key...}"},
		{kind: "thumbnail", pattern: "GET /media/thumbnail/{key...}"},
		{kind: "thumbnail", pattern: "HEAD /media/thumbnail/{key...}"},
	} {
		route := route
		mux.HandleFunc(route.pattern, func(w http.ResponseWriter, r *http.Request) {
			serveMedia(w, r, route.kind, catalog, photoService, logger)
		})
	}
}

func serveMedia(
	w http.ResponseWriter,
	r *http.Request,
	kind string,
	catalog interfaces.PortfolioCatalog,
	photoService interfaces.PhotoService,
	logger Logger,
) {
	key, ok := cleanMediaKey(r.PathValue("key"))
	if !ok {
		http.NotFound(w, r)
		return
	}
	media, err := catalog.LookupMedia(r.Context(), kind, key)
	if err != nil {
		if !errors.Is(err, models.ErrNotFound) {
			logger.Warn("media lookup failed", "kind", kind, "key", key, "error", err)
		}
		http.NotFound(w, r)
		return
	}
	if principal, scoped := scopedPrincipal(requestPrincipal(r)); scoped && !principal.permitsMedia(media) {
		http.NotFound(w, r)
		return
	}
	objectKey := media.OriginalKey
	if kind == "thumbnail" {
		objectKey = media.ThumbnailKey
	}
	if objectKey == "" {
		http.NotFound(w, r)
		return
	}
	info, err := photoService.Stat(r.Context(), objectKey)
	if err != nil {
		http.NotFound(w, r)
		return
	}

	etag := media.ETag
	if etag == "" {
		etag = `"` + strings.ReplaceAll(objectKey, `"`, "") + `"`
	}
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	if kind == "thumbnail" && media.Featured {
		w.Header().Set("X-Portfolio-Thumbnail-Cache", "1")
	}
	contentType := media.ContentType
	if contentType == "" {
		contentType = info.ContentType
	}
	if contentType != "" {
		w.Header().Set("Content-Type", contentType)
	}
	if info.ContentLength >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(info.ContentLength, 10))
	}
	if matchesETag(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}

	blob, err := photoService.Open(r.Context(), objectKey)
	if err != nil {
		logger.Warn("media open failed", "kind", kind, "key", objectKey, "error", err)
		http.NotFound(w, r)
		return
	}
	defer blob.Body.Close()
	if blob.ContentType != "" && contentType == "" {
		w.Header().Set("Content-Type", blob.ContentType)
	}
	if blob.ContentLength >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(blob.ContentLength, 10))
	}
	w.WriteHeader(http.StatusOK)
	if _, err := io.Copy(w, blob.Body); err != nil {
		logger.Warn("media response interrupted", "kind", kind, "key", objectKey, "error", err)
	}
}

func cleanMediaKey(value string) (string, bool) {
	value = strings.TrimSpace(value)
	if value == "" || strings.Contains(value, "\\") {
		return "", false
	}
	for _, part := range strings.Split(value, "/") {
		if part == ".." || part == "." || part == "" {
			return "", false
		}
	}
	cleaned := strings.TrimPrefix(path.Clean("/"+value), "/")
	if cleaned == "" || cleaned == "." || strings.HasPrefix(cleaned, "../") || cleaned == ".." || strings.Contains(cleaned, "/../") {
		return "", false
	}
	return cleaned, true
}

func matchesETag(header, etag string) bool {
	for _, candidate := range strings.Split(header, ",") {
		candidate = strings.TrimSpace(candidate)
		if candidate == "*" || candidate == etag {
			return true
		}
	}
	return false
}
