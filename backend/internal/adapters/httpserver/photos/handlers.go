package photos

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"photo-portfolio/auth/internal/adapters/httpserver/shared"
	"photo-portfolio/auth/internal/core/models"
	photosvc "photo-portfolio/auth/internal/core/services/photos"
)

const (
	maxUploadBytes = 256 << 20
	maxPhotoBytes  = 50 << 20
	maxPhotoCount  = 50
)

func (h handlers) list(w http.ResponseWriter, r *http.Request) {
	catalog, err := h.photoService.List(r.Context())
	if err != nil {
		h.logger.Warn("photo catalog fetch failed", "error", err)
		http.Error(w, "could not load photo catalog", http.StatusServiceUnavailable)
		return
	}
	for index := range catalog {
		catalog[index].URL = "/api/v1/photos/" + escapeObjectKey(catalog[index].Key)
	}
	shared.WriteJSON(w, http.StatusOK, map[string]any{"photos": catalog})
}

func (h handlers) index(w http.ResponseWriter, r *http.Request) {
	var index models.PhotoIndex
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 10<<20))
	if err := decoder.Decode(&index); err != nil {
		http.Error(w, "invalid photo index", http.StatusBadRequest)
		return
	}
	removedKeys, err := h.photoService.Index(r.Context(), index)
	if err != nil {
		h.logger.Warn("photo catalog index failed", "error", err)
		http.Error(w, "could not index photo catalog", http.StatusServiceUnavailable)
		return
	}
	shared.WriteJSON(w, http.StatusOK, map[string]any{"removedKeys": removedKeys})
}

func (h handlers) upload(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes)
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		http.Error(w, "invalid multipart upload or upload is too large", http.StatusBadRequest)
		return
	}
	defer r.MultipartForm.RemoveAll()

	files := r.MultipartForm.File["photos"]
	if len(files) == 0 {
		http.Error(w, "at least one photo is required", http.StatusBadRequest)
		return
	}
	if len(files) > maxPhotoCount {
		http.Error(w, fmt.Sprintf("at most %d photos are allowed", maxPhotoCount), http.StatusBadRequest)
		return
	}

	album := r.FormValue("album")
	stored := make([]models.Photo, 0, len(files))
	for _, header := range files {
		if header.Size <= 0 || header.Size > maxPhotoBytes {
			http.Error(w, fmt.Sprintf("%s must be between 1 byte and 50 MiB", header.Filename), http.StatusBadRequest)
			return
		}

		file, err := header.Open()
		if err != nil {
			http.Error(w, "could not open uploaded photo", http.StatusBadRequest)
			return
		}

		prefix := make([]byte, 512)
		read, readErr := io.ReadFull(file, prefix)
		if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
			_ = file.Close()
			http.Error(w, "could not read uploaded photo", http.StatusBadRequest)
			return
		}
		prefix = prefix[:read]
		contentType := http.DetectContentType(prefix)
		if _, err := file.Seek(0, io.SeekStart); err != nil {
			_ = file.Close()
			http.Error(w, "could not rewind uploaded photo", http.StatusBadRequest)
			return
		}

		photo, err := h.photoService.Upload(r.Context(), album, header.Filename, file, header.Size, contentType)
		_ = file.Close()
		if err != nil {
			h.logger.Warn("photo upload failed", "filename", header.Filename, "error", err)
			status := http.StatusBadGateway
			if errors.Is(err, photosvc.ErrInvalidPhoto) {
				status = http.StatusBadRequest
			}
			http.Error(w, err.Error(), status)
			return
		}

		photo.URL = "/api/v1/photos/" + escapeObjectKey(photo.Key)
		stored = append(stored, photo)
	}

	shared.WriteJSON(w, http.StatusCreated, map[string]any{"photos": stored})
}

func (h handlers) store(w http.ResponseWriter, r *http.Request) {
	if r.ContentLength <= 0 || r.ContentLength > maxPhotoBytes {
		http.Error(w, "photo must be between 1 byte and 50 MiB", http.StatusBadRequest)
		return
	}

	contentType := strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0])
	contents, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxPhotoBytes))
	if err != nil || int64(len(contents)) != r.ContentLength {
		http.Error(w, "could not read complete photo", http.StatusBadRequest)
		return
	}
	photo, err := h.photoService.Store(
		r.Context(),
		r.PathValue("key"),
		bytes.NewReader(contents),
		r.ContentLength,
		contentType,
	)
	if err != nil {
		h.logger.Warn("photo storage sync failed", "key", r.PathValue("key"), "error", err)
		status := http.StatusBadGateway
		if errors.Is(err, photosvc.ErrInvalidPhoto) {
			status = http.StatusBadRequest
		}
		http.Error(w, err.Error(), status)
		return
	}

	photo.URL = "/api/v1/photos/" + escapeObjectKey(photo.Key)
	shared.WriteJSON(w, http.StatusCreated, photo)
}

func (h handlers) stat(w http.ResponseWriter, r *http.Request) {
	info, err := h.photoService.Stat(r.Context(), r.PathValue("key"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if info.ContentType != "" {
		w.Header().Set("Content-Type", info.ContentType)
	}
	if info.ContentLength >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(info.ContentLength, 10))
	}
	w.WriteHeader(http.StatusOK)
}

func (h handlers) get(w http.ResponseWriter, r *http.Request) {
	blob, err := h.photoService.Open(r.Context(), r.PathValue("key"))
	if err != nil {
		h.logger.Warn("photo fetch failed", "key", r.PathValue("key"), "error", err)
		http.Error(w, "photo not found", http.StatusNotFound)
		return
	}
	defer blob.Body.Close()

	if blob.ContentType != "" {
		w.Header().Set("Content-Type", blob.ContentType)
	}
	if blob.ContentLength >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(blob.ContentLength, 10))
	}
	w.Header().Set("Cache-Control", "private, no-cache")
	w.WriteHeader(http.StatusOK)
	if _, err := io.Copy(w, blob.Body); err != nil {
		h.logger.Warn("photo response interrupted", "key", r.PathValue("key"), "error", err)
	}
}

func (h handlers) delete(w http.ResponseWriter, r *http.Request) {
	if err := h.photoService.Delete(r.Context(), r.PathValue("key")); err != nil {
		h.logger.Warn("photo delete failed", "key", r.PathValue("key"), "error", err)
		http.Error(w, "could not delete photo", http.StatusBadGateway)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func escapeObjectKey(key string) string {
	parts := strings.Split(key, "/")
	for index, part := range parts {
		parts[index] = url.PathEscape(part)
	}
	return strings.Join(parts, "/")
}
