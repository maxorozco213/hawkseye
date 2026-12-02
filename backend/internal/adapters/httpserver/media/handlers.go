package media

import (
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"photo-portfolio/auth/internal/core/models"
	mediasvc "photo-portfolio/auth/internal/core/services/media"
)

func (h handlers) serve(kind string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		object, err := h.service.Resolve(r.Context(), kind, r.PathValue("key"))
		if err != nil {
			if !errors.Is(err, models.ErrNotFound) {
				h.logger.Warn("media lookup failed", "kind", kind, "key", r.PathValue("key"), "error", err)
			}
			http.NotFound(w, r)
			return
		}
		info, err := h.photoService.Stat(r.Context(), object.Key)
		if err != nil {
			http.NotFound(w, r)
			return
		}

		media := object.Media
		etag := media.ETag
		if etag == "" {
			etag = `"` + strings.ReplaceAll(object.Key, `"`, "") + `"`
		}
		w.Header().Set("ETag", etag)
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
		if kind == mediasvc.KindThumbnail && media.Featured {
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

		blob, err := h.photoService.Open(r.Context(), object.Key)
		if err != nil {
			h.logger.Warn("media open failed", "kind", kind, "key", object.Key, "error", err)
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
			h.logger.Warn("media response interrupted", "kind", kind, "key", object.Key, "error", err)
		}
	}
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
