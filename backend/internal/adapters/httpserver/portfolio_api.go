package httpserver

import (
	"errors"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

const (
	defaultPhotoPageSize = 48
	maxPhotoPageSize     = 100
)

type portfolioPageResponse struct {
	Photos   []models.CatalogPhoto `json:"photos"`
	Page     int                   `json:"page"`
	PageSize int                   `json:"pageSize"`
	HasMore  bool                  `json:"hasMore"`
	NextPage string                `json:"nextPage,omitempty"`
}

func registerPortfolioAPIRoutes(mux *http.ServeMux, catalog interfaces.PortfolioCatalog, logger Logger) {
	mux.HandleFunc("GET /api/v1/portfolio/home", func(w http.ResponseWriter, r *http.Request) {
		settings, err := catalog.SiteSettings(r.Context())
		if err != nil {
			writePortfolioAPIError(w, logger, err)
			return
		}
		photos, err := catalog.ListFeaturedPhotos(r.Context())
		if err != nil {
			writePortfolioAPIError(w, logger, err)
			return
		}
		showNavigation := true
		if principal, scoped := scopedPrincipal(requestPrincipal(r)); scoped {
			photos = sanitizeScopedPhotos(photos, principal)
			settings.FeaturedPhotos = []string{}
			showNavigation = !principal.homeOnly
		}
		page, err := pageParams(r)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		response := portfolioPageFromPhotos(photos, page.number, page.size)
		response.NextPage = nextPageURL(r, page.number, "/api/v1/portfolio/home")
		if !response.HasMore {
			response.NextPage = ""
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"settings":       settings,
			"photos":         response.Photos,
			"page":           response.Page,
			"pageSize":       response.PageSize,
			"hasMore":        response.HasMore,
			"nextPage":       response.NextPage,
			"showNavigation": showNavigation,
		})
	})

	mux.HandleFunc("GET /api/v1/portfolio/recents", func(w http.ResponseWriter, r *http.Request) {
		principal, scoped := scopedPrincipal(requestPrincipal(r))
		var albums []string
		if scoped {
			albums = principal.albumPaths()
			if albums == nil {
				albums = []string{}
			}
		}
		photos, err := catalog.ListRecentPhotos(r.Context(), albums)
		if err != nil {
			writePortfolioAPIError(w, logger, err)
			return
		}
		if scoped {
			photos = sanitizeScopedPhotos(photos, principal)
		}
		writeJSON(w, http.StatusOK, portfolioPageFromPhotos(photos, 1, 100))
	})

	mux.HandleFunc("GET /api/v1/portfolio/albums", func(w http.ResponseWriter, r *http.Request) {
		var albums []models.CatalogAlbum
		var err error
		if principal, scoped := scopedPrincipal(requestPrincipal(r)); scoped {
			albums, err = catalog.ListScopedAlbums(r.Context(), principal.albumPaths())
		} else {
			albums, err = catalog.ListAlbums(r.Context())
		}
		if err != nil {
			writePortfolioAPIError(w, logger, err)
			return
		}
		rootAlbums := make([]models.CatalogAlbum, 0, len(albums))
		for _, album := range albums {
			if album.Parent == "" {
				rootAlbums = append(rootAlbums, album)
			}
		}
		page, err := pageParams(r)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		photoPage, err := loadPhotoPage(r, catalog, "", "", page.number, page.size)
		if err != nil {
			writePortfolioAPIError(w, logger, err)
			return
		}
		photoPage.NextPage = nextPhotoPageURL(r, page.number, "", "")
		if !photoPage.HasMore {
			photoPage.NextPage = ""
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"albums":   rootAlbums,
			"photos":   photoPage.Photos,
			"page":     photoPage.Page,
			"pageSize": photoPage.PageSize,
			"hasMore":  photoPage.HasMore,
			"nextPage": photoPage.NextPage,
		})
	})

	mux.HandleFunc("GET /api/v1/portfolio/albums/{path...}", func(w http.ResponseWriter, r *http.Request) {
		albumPath, err := cleanAlbumPath(r.PathValue("path"))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		principal, scoped := scopedPrincipal(requestPrincipal(r))
		if scoped && !principal.canNavigateAlbum(albumPath) {
			http.NotFound(w, r)
			return
		}
		var album models.CatalogAlbum
		children := make([]models.CatalogAlbum, 0)
		var allAlbums []models.CatalogAlbum
		if scoped {
			allAlbums, err = catalog.ListScopedAlbums(r.Context(), principal.albumPaths())
			if err != nil {
				writePortfolioAPIError(w, logger, err)
				return
			}
			found := false
			for _, candidate := range allAlbums {
				if candidate.Path == albumPath {
					album = candidate
					found = true
				}
				if candidate.Parent == albumPath {
					children = append(children, candidate)
				}
			}
			if !found {
				http.NotFound(w, r)
				return
			}
		} else {
			album, err = catalog.FindAlbum(r.Context(), albumPath)
			if err != nil {
				if errors.Is(err, models.ErrNotFound) {
					http.NotFound(w, r)
					return
				}
				writePortfolioAPIError(w, logger, err)
				return
			}
			children, err = catalog.ListAlbumChildren(r.Context(), albumPath)
			if err != nil {
				writePortfolioAPIError(w, logger, err)
				return
			}
			allAlbums, err = catalog.ListAlbums(r.Context())
			if err != nil {
				writePortfolioAPIError(w, logger, err)
				return
			}
		}
		ancestors, parentValue := albumAncestors(allAlbums, albumPath)
		var parent *models.CatalogAlbum
		if parentValue.Path != "" {
			parent = &parentValue
		}
		page, err := pageParams(r)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		photoPage, err := loadPhotoPage(r, catalog, albumPath, "", page.number, page.size)
		if err != nil {
			writePortfolioAPIError(w, logger, err)
			return
		}
		photoPage.NextPage = nextPhotoPageURL(r, page.number, albumPath, "")
		if !photoPage.HasMore {
			photoPage.NextPage = ""
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"album":       album,
			"children":    children,
			"breadcrumbs": ancestors,
			"parent":      parent,
			"photos":      photoPage.Photos,
			"page":        photoPage.Page,
			"pageSize":    photoPage.PageSize,
			"hasMore":     photoPage.HasMore,
			"nextPage":    photoPage.NextPage,
		})
	})

	mux.HandleFunc("GET /api/v1/portfolio/search", func(w http.ResponseWriter, r *http.Request) {
		query := strings.TrimSpace(r.URL.Query().Get("q"))
		page, err := pageParams(r)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		photoPage, err := loadPhotoPage(r, catalog, "", query, page.number, page.size)
		if err != nil {
			writePortfolioAPIError(w, logger, err)
			return
		}
		photoPage.NextPage = nextPhotoPageURL(r, page.number, "", query)
		if !photoPage.HasMore {
			photoPage.NextPage = ""
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"query":    query,
			"photos":   photoPage.Photos,
			"page":     photoPage.Page,
			"pageSize": photoPage.PageSize,
			"hasMore":  photoPage.HasMore,
			"nextPage": photoPage.NextPage,
		})
	})

	// This short URL is the browser-facing pagination contract. Astro embeds
	// the first page in its SSR response and the React gallery follows this
	// link for subsequent pages.
	mux.HandleFunc("GET /api/photos", func(w http.ResponseWriter, r *http.Request) {
		album := strings.TrimSpace(r.URL.Query().Get("album"))
		query := strings.TrimSpace(r.URL.Query().Get("q"))
		if album != "" {
			var err error
			album, err = cleanAlbumPath(album)
			if err != nil {
				http.NotFound(w, r)
				return
			}
		}
		page, err := pageParams(r)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		photoPage, err := loadPhotoPage(r, catalog, album, query, page.number, page.size)
		if err != nil {
			writePortfolioAPIError(w, logger, err)
			return
		}
		photoPage.NextPage = nextPageURL(r, page.number, "/api/photos")
		if !photoPage.HasMore {
			photoPage.NextPage = ""
		}
		writeJSON(w, http.StatusOK, photoPage)
	})
}

type requestedPage struct {
	number int
	size   int
}

func pageParams(r *http.Request) (requestedPage, error) {
	page := requestedPage{number: 1, size: defaultPhotoPageSize}
	if raw := strings.TrimSpace(r.URL.Query().Get("page")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 {
			return requestedPage{}, errors.New("page must be a positive integer")
		}
		page.number = parsed
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("pageSize")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > maxPhotoPageSize {
			return requestedPage{}, errors.New("pageSize must be between 1 and 100")
		}
		page.size = parsed
	}
	return page, nil
}

func loadPhotoPage(r *http.Request, catalog interfaces.PortfolioCatalog, album, query string, page, size int) (portfolioPageResponse, error) {
	limit := size + 1
	offset := (page - 1) * size
	var photos []models.CatalogPhoto
	var err error
	hasMore := false
	principal, scoped := scopedPrincipal(requestPrincipal(r))
	if scoped {
		albums := principal.albumPaths()
		switch {
		case album != "" && !principal.permitsAlbum(album):
			photos = []models.CatalogPhoto{}
		case album != "":
			photos, err = catalog.ListScopedAlbumPhotosPage(r.Context(), albums, album, limit, offset)
		case query != "":
			photos, err = catalog.SearchScopedPhotosPage(r.Context(), albums, query, limit, offset)
		default:
			photos, err = catalog.ListScopedPhotosPage(r.Context(), albums, limit, offset)
		}
		if err == nil {
			photos = sanitizeScopedPhotos(photos, principal)
			hasMore = len(photos) > size
		}
	} else if paged, ok := catalog.(interfaces.PagedPortfolioCatalog); ok {
		switch {
		case album != "":
			photos, err = paged.ListAlbumPhotosPage(r.Context(), album, limit, offset)
		case query != "":
			photos, err = paged.SearchPhotosPage(r.Context(), query, limit, offset)
		default:
			photos, err = paged.ListPhotosPage(r.Context(), limit, offset)
		}
		hasMore = len(photos) > size
	} else {
		var allPhotos []models.CatalogPhoto
		switch {
		case album != "":
			allPhotos, err = catalog.ListAlbumPhotos(r.Context(), album)
		case query != "":
			allPhotos, err = catalog.SearchPhotos(r.Context(), query)
		default:
			allPhotos, err = catalog.ListPhotos(r.Context())
		}
		hasMore = (page-1)*size+size < len(allPhotos)
		photos = slicePhotoPage(allPhotos, page, size)
	}
	if err != nil {
		return portfolioPageResponse{}, err
	}
	if hasMore {
		photos = photos[:size]
	}
	return portfolioPageResponse{
		Photos:   decoratePortfolioPhotos(photos),
		Page:     page,
		PageSize: size,
		HasMore:  hasMore,
	}, nil
}

func portfolioPageFromPhotos(photos []models.CatalogPhoto, page, size int) portfolioPageResponse {
	pagePhotos := slicePhotoPage(photos, page, size)
	start := (page - 1) * size
	return portfolioPageResponse{
		Photos:   decoratePortfolioPhotos(pagePhotos),
		Page:     page,
		PageSize: size,
		HasMore:  start+len(pagePhotos) < len(photos),
	}
}

func slicePhotoPage(photos []models.CatalogPhoto, page, size int) []models.CatalogPhoto {
	start := (page - 1) * size
	if start >= len(photos) {
		return []models.CatalogPhoto{}
	}
	end := start + size
	if end > len(photos) {
		end = len(photos)
	}
	return photos[start:end]
}

func decoratePortfolioPhotos(photos []models.CatalogPhoto) []models.CatalogPhoto {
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

func writePortfolioAPIError(w http.ResponseWriter, logger Logger, err error) {
	if errors.Is(err, models.ErrNotFound) {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	logger.Warn("portfolio API query failed", "error", err)
	http.Error(w, "could not load portfolio data", http.StatusServiceUnavailable)
}
