package httpserver

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"strings"
)

const (
	maxGeneratorOriginalBytes  = 256 << 20
	maxGeneratorThumbnailBytes = 32 << 20
)

// generatorObjectKind describes one class of blob the generator uploads.
type generatorObjectKind struct {
	name     string
	maxBytes int64
	// contentType, when set, overrides the request's Content-Type.
	contentType string
}

var (
	originalObjects  = generatorObjectKind{name: "original", maxBytes: maxGeneratorOriginalBytes}
	thumbnailObjects = generatorObjectKind{name: "thumbnail", maxBytes: maxGeneratorThumbnailBytes, contentType: "image/webp"}
)

func (h generationHandlers) headObject(w http.ResponseWriter, r *http.Request) {
	info, err := h.photoService.Stat(r.Context(), r.PathValue("key"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if info.ContentType != "" {
		w.Header().Set("Content-Type", info.ContentType)
	}
	if info.ContentLength >= 0 {
		w.Header().Set("Content-Length", fmt.Sprint(info.ContentLength))
	}
	w.WriteHeader(http.StatusOK)
}

func (h generationHandlers) putObject(kind generatorObjectKind) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		key := r.PathValue("key")
		if r.ContentLength <= 0 || r.ContentLength > kind.maxBytes {
			http.Error(w, "object size is invalid", http.StatusBadRequest)
			return
		}
		contentType := kind.contentType
		if contentType == "" {
			contentType = strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0])
		}
		if !strings.HasPrefix(contentType, "image/") {
			http.Error(w, "image content type is required", http.StatusBadRequest)
			return
		}
		contents, err := io.ReadAll(io.LimitReader(r.Body, kind.maxBytes+1))
		if err != nil {
			http.Error(w, "could not read object", http.StatusBadRequest)
			return
		}
		if int64(len(contents)) != r.ContentLength || int64(len(contents)) > kind.maxBytes {
			http.Error(w, "object size is invalid", http.StatusBadRequest)
			return
		}
		if _, err := h.photoService.Store(r.Context(), key, bytes.NewReader(contents), int64(len(contents)), contentType); err != nil {
			h.logger.Warn("generator object store failed", "kind", kind.name, "key", key, "error", err)
			http.Error(w, "could not store object", http.StatusBadGateway)
			return
		}
		w.WriteHeader(http.StatusCreated)
	}
}

func (h generationHandlers) deleteObject(kind generatorObjectKind) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		key := r.PathValue("key")
		if err := h.photoService.Delete(r.Context(), key); err != nil {
			h.logger.Warn("generator object delete failed", "kind", kind.name, "key", key, "error", err)
			if strings.Contains(strings.ToLower(err.Error()), "not found") {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			http.Error(w, "could not delete object", http.StatusBadGateway)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
