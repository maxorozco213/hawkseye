package portfolio

import (
	"errors"
	"net/http"
	"strings"

	"photo-portfolio/auth/internal/adapters/httpserver/shared"
	"photo-portfolio/auth/internal/core/models"
	portfoliosvc "photo-portfolio/auth/internal/core/services/portfolio"
)

func (h handlers) home(w http.ResponseWriter, r *http.Request) {
	home, err := h.service.Home(r.Context())
	if err != nil {
		h.writeError(w, err)
		return
	}
	page, err := pageParams(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	response := newPageResponse(portfoliosvc.Paginate(home.Photos, page.number, page.size))
	response.NextPage = nextPageURL(r, page.number, "/api/v1/portfolio/home")
	if !response.HasMore {
		response.NextPage = ""
	}
	shared.WriteJSON(w, http.StatusOK, map[string]any{
		"settings":       home.Settings,
		"photos":         response.Photos,
		"page":           response.Page,
		"pageSize":       response.PageSize,
		"hasMore":        response.HasMore,
		"nextPage":       response.NextPage,
		"showNavigation": home.ShowNavigation,
	})
}

func (h handlers) recents(w http.ResponseWriter, r *http.Request) {
	photos, err := h.service.Recents(r.Context())
	if err != nil {
		h.writeError(w, err)
		return
	}
	shared.WriteJSON(w, http.StatusOK, newPageResponse(portfoliosvc.Paginate(photos, 1, portfoliosvc.RecentsLimit)))
}

func (h handlers) albums(w http.ResponseWriter, r *http.Request) {
	rootAlbums, err := h.service.RootAlbums(r.Context())
	if err != nil {
		h.writeError(w, err)
		return
	}
	photoPage, ok := h.photoPage(w, r, "", "")
	if !ok {
		return
	}
	photoPage.NextPage = nextPhotoPageURL(r, photoPage.Page, "", "")
	if !photoPage.HasMore {
		photoPage.NextPage = ""
	}
	shared.WriteJSON(w, http.StatusOK, map[string]any{
		"albums":   rootAlbums,
		"photos":   photoPage.Photos,
		"page":     photoPage.Page,
		"pageSize": photoPage.PageSize,
		"hasMore":  photoPage.HasMore,
		"nextPage": photoPage.NextPage,
	})
}

func (h handlers) album(w http.ResponseWriter, r *http.Request) {
	album, err := h.service.Album(r.Context(), r.PathValue("path"))
	if errors.Is(err, portfoliosvc.ErrAlbumNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		h.writeError(w, err)
		return
	}
	albumPath := album.Album.Path
	photoPage, ok := h.photoPage(w, r, albumPath, "")
	if !ok {
		return
	}
	photoPage.NextPage = nextPhotoPageURL(r, photoPage.Page, albumPath, "")
	if !photoPage.HasMore {
		photoPage.NextPage = ""
	}
	shared.WriteJSON(w, http.StatusOK, map[string]any{
		"album":       album.Album,
		"children":    album.Children,
		"breadcrumbs": album.Breadcrumbs,
		"parent":      album.Parent,
		"photos":      photoPage.Photos,
		"page":        photoPage.Page,
		"pageSize":    photoPage.PageSize,
		"hasMore":     photoPage.HasMore,
		"nextPage":    photoPage.NextPage,
	})
}

func (h handlers) search(w http.ResponseWriter, r *http.Request) {
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	photoPage, ok := h.photoPage(w, r, "", query)
	if !ok {
		return
	}
	photoPage.NextPage = nextPhotoPageURL(r, photoPage.Page, "", query)
	if !photoPage.HasMore {
		photoPage.NextPage = ""
	}
	shared.WriteJSON(w, http.StatusOK, map[string]any{
		"query":    query,
		"photos":   photoPage.Photos,
		"page":     photoPage.Page,
		"pageSize": photoPage.PageSize,
		"hasMore":  photoPage.HasMore,
		"nextPage": photoPage.NextPage,
	})
}

func (h handlers) photos(w http.ResponseWriter, r *http.Request) {
	album := strings.TrimSpace(r.URL.Query().Get("album"))
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if album != "" {
		var err error
		album, err = models.CleanAlbumPath(album)
		if err != nil {
			http.NotFound(w, r)
			return
		}
	}
	photoPage, ok := h.photoPage(w, r, album, query)
	if !ok {
		return
	}
	photoPage.NextPage = nextPageURL(r, photoPage.Page, "/api/photos")
	if !photoPage.HasMore {
		photoPage.NextPage = ""
	}
	shared.WriteJSON(w, http.StatusOK, photoPage)
}

// photoPage parses the page parameters and loads one page of photos,
// writing an error response and returning false on failure.
func (h handlers) photoPage(w http.ResponseWriter, r *http.Request, album, query string) (pageResponse, bool) {
	page, err := pageParams(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return pageResponse{}, false
	}
	photos, err := h.service.Photos(r.Context(), album, query, page.number, page.size)
	if err != nil {
		h.writeError(w, err)
		return pageResponse{}, false
	}
	return newPageResponse(photos), true
}

func (h handlers) writeError(w http.ResponseWriter, err error) {
	if errors.Is(err, models.ErrNotFound) {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	h.logger.Warn("portfolio API query failed", "error", err)
	http.Error(w, "could not load portfolio data", http.StatusServiceUnavailable)
}
