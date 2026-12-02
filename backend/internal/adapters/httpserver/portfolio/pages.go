package portfolio

import (
	"errors"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"

	"photo-portfolio/auth/internal/core/models"
	portfoliosvc "photo-portfolio/auth/internal/core/services/portfolio"
)

const (
	defaultPageSize = 48
	maxPageSize     = 100
)

type pageResponse struct {
	Photos   []models.CatalogPhoto `json:"photos"`
	Page     int                   `json:"page"`
	PageSize int                   `json:"pageSize"`
	HasMore  bool                  `json:"hasMore"`
	NextPage string                `json:"nextPage,omitempty"`
}

func newPageResponse(page portfoliosvc.Page) pageResponse {
	return pageResponse{
		Photos:   withMediaURLs(page.Photos),
		Page:     page.Page,
		PageSize: page.PageSize,
		HasMore:  page.HasMore,
	}
}

type requestedPage struct {
	number int
	size   int
}

func pageParams(r *http.Request) (requestedPage, error) {
	page := requestedPage{number: 1, size: defaultPageSize}
	if raw := strings.TrimSpace(r.URL.Query().Get("page")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 {
			return requestedPage{}, errors.New("page must be a positive integer")
		}
		page.number = parsed
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("pageSize")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > maxPageSize {
			return requestedPage{}, errors.New("pageSize must be between 1 and 100")
		}
		page.size = parsed
	}
	return page, nil
}

// withMediaURLs returns copies of photos with their original and thumbnail
// URLs filled in.
func withMediaURLs(photos []models.CatalogPhoto) []models.CatalogPhoto {
	result := make([]models.CatalogPhoto, len(photos))
	copy(result, photos)
	for index := range result {
		originalKey := result[index].OriginalKey
		if originalKey == "" {
			originalKey = result[index].Key
		}
		thumbnailKey := result[index].ThumbnailKey
		if thumbnailKey == "" {
			thumbnailKey = originalKey
		}
		result[index].URL = mediaURL("original", originalKey)
		result[index].ThumbnailURL = mediaURL("thumbnail", thumbnailKey)
	}
	return result
}

func mediaURL(kind, key string) string {
	if key == "" {
		return ""
	}
	parts := strings.Split(strings.TrimPrefix(path.Clean("/"+key), "/"), "/")
	for index, part := range parts {
		parts[index] = url.PathEscape(part)
	}
	return "/media/" + kind + "/" + strings.Join(parts, "/")
}

func nextPageURL(r *http.Request, currentPage int, endpoint string) string {
	values := url.Values{}
	for key, entries := range r.URL.Query() {
		if key != "page" {
			for _, entry := range entries {
				values.Add(key, entry)
			}
		}
	}
	values.Set("page", strconv.Itoa(currentPage+1))
	return endpoint + "?" + values.Encode()
}

func nextPhotoPageURL(r *http.Request, currentPage int, album, query string) string {
	values := url.Values{}
	if pageSize := r.URL.Query().Get("pageSize"); pageSize != "" {
		values.Set("pageSize", pageSize)
	}
	if album != "" {
		values.Set("album", album)
	}
	if query != "" {
		values.Set("q", query)
	}
	values.Set("page", strconv.Itoa(currentPage+1))
	return "/api/photos?" + values.Encode()
}
