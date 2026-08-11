package httpserver

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"sort"
	"strings"

	"photo-portfolio/auth/internal/core/interfaces"
	"photo-portfolio/auth/internal/core/models"
)

// The server can still expose access, health, and the legacy API while a
// database is starting. The real repository is supplied by main in the next
// migration phase; this adapter keeps route registration independently usable
// in tests and during dependency startup.
type emptyPortfolioCatalog struct{}

func newEmptyPortfolioCatalog() emptyPortfolioCatalog                              { return emptyPortfolioCatalog{} }
func (emptyPortfolioCatalog) IndexPhotos(context.Context, models.PhotoIndex) error { return nil }
func (emptyPortfolioCatalog) ListPhotos(context.Context) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (emptyPortfolioCatalog) ListAlbums(context.Context) ([]models.CatalogAlbum, error) {
	return []models.CatalogAlbum{}, nil
}
func (emptyPortfolioCatalog) FindAlbum(context.Context, string) (models.CatalogAlbum, error) {
	return models.CatalogAlbum{}, models.ErrNotFound
}
func (emptyPortfolioCatalog) ListAlbumChildren(context.Context, string) ([]models.CatalogAlbum, error) {
	return []models.CatalogAlbum{}, nil
}
func (emptyPortfolioCatalog) ListAlbumPhotos(context.Context, string) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (emptyPortfolioCatalog) ListFeaturedPhotos(context.Context) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (emptyPortfolioCatalog) SearchPhotos(context.Context, string) ([]models.CatalogPhoto, error) {
	return []models.CatalogPhoto{}, nil
}
func (emptyPortfolioCatalog) SiteSettings(context.Context) (models.SiteSettings, error) {
	return models.DefaultSiteSettings(), nil
}
func (emptyPortfolioCatalog) LookupMedia(context.Context, string, string) (models.Media, error) {
	return models.Media{}, models.ErrNotFound
}

const defaultSiteName = "Maximilian H. Orozco"

func registerPortfolioRoutes(mux *http.ServeMux, catalog interfaces.PortfolioCatalog, logger Logger) {
	mux.HandleFunc("GET /albums", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/albums/", http.StatusMovedPermanently)
	})

	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		settings, err := siteSettings(r, catalog)
		if err != nil {
			renderPageError(w, logger, err)
			return
		}
		photos, err := catalog.ListFeaturedPhotos(r.Context())
		if err != nil {
			renderPageError(w, logger, err)
			return
		}
		page := models.PageModel{
			Template:         "home",
			Title:            settings.FeaturedTitle,
			Description:      settings.FeaturedSubtitle,
			CurrentPath:      "/",
			SiteName:         defaultSiteName,
			Featured:         true,
			Photos:           photos,
			FeaturedTitle:    settings.FeaturedTitle,
			FeaturedSubtitle: settings.FeaturedSubtitle,
		}
		renderPage(w, page)
	})

	renderAlbums := func(w http.ResponseWriter, r *http.Request) {
		albums, err := catalog.ListAlbums(r.Context())
		if err != nil {
			renderPageError(w, logger, err)
			return
		}
		photos, err := catalog.ListPhotos(r.Context())
		if err != nil {
			renderPageError(w, logger, err)
			return
		}
		rootAlbums := make([]models.CatalogAlbum, 0, len(albums))
		for _, album := range albums {
			if album.Parent == "" {
				rootAlbums = append(rootAlbums, album)
			}
		}
		sortAlbums(rootAlbums)
		page := basePage("albums", "Albums | Photo Portfolio", "Browse photo albums", "/albums/")
		page.Search = true
		page.Photos = photos
		page.Albums = rootAlbums
		renderPage(w, page)
	}

	mux.HandleFunc("GET /albums/{slug...}", func(w http.ResponseWriter, r *http.Request) {
		if strings.Trim(r.PathValue("slug"), "/") == "" {
			renderAlbums(w, r)
			return
		}
		albumPath, err := cleanAlbumPath(r.PathValue("slug"))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		album, err := catalog.FindAlbum(r.Context(), albumPath)
		if err != nil {
			if errors.Is(err, models.ErrNotFound) {
				http.NotFound(w, r)
				return
			}
			renderPageError(w, logger, err)
			return
		}
		children, err := catalog.ListAlbumChildren(r.Context(), albumPath)
		if err != nil {
			renderPageError(w, logger, err)
			return
		}
		photos, err := catalog.ListAlbumPhotos(r.Context(), albumPath)
		if err != nil {
			renderPageError(w, logger, err)
			return
		}
		allAlbums, err := catalog.ListAlbums(r.Context())
		if err != nil {
			renderPageError(w, logger, err)
			return
		}
		ancestors, parent := albumAncestors(allAlbums, albumPath)
		page := basePage("album", album.Title+" | Photo Portfolio", album.Description, "/albums/"+albumPath+"/")
		page.Search = true
		page.Photos = photos
		page.Children = children
		page.Breadcrumbs = ancestors
		page.Album = album
		page.HasAlbum = true
		page.Parent = parent
		page.HasParent = parent.Path != ""
		renderPage(w, page)
	})

	mux.HandleFunc("GET /search", func(w http.ResponseWriter, r *http.Request) {
		query := strings.TrimSpace(r.URL.Query().Get("q"))
		var photos []models.CatalogPhoto
		var err error
		if query == "" {
			photos, err = catalog.ListPhotos(r.Context())
		} else {
			photos, err = catalog.SearchPhotos(r.Context(), query)
		}
		if err != nil {
			renderPageError(w, logger, err)
			return
		}
		page := basePage("search", "Search | Photo Portfolio", "Search the photo portfolio", "/search")
		page.Search = true
		page.Query = query
		page.Photos = photos
		renderPage(w, page)
	})
}

func basePage(templateName, title, description, currentPath string) models.PageModel {
	return models.PageModel{
		Template:    templateName,
		Title:       title,
		Description: description,
		CurrentPath: currentPath,
		SiteName:    defaultSiteName,
	}
}

func siteSettings(r *http.Request, catalog interfaces.PortfolioCatalog) (models.SiteSettings, error) {
	settings, err := catalog.SiteSettings(r.Context())
	if err != nil {
		return models.SiteSettings{}, err
	}
	defaults := models.DefaultSiteSettings()
	if settings.FeaturedTitle == "" {
		settings.FeaturedTitle = defaults.FeaturedTitle
	}
	if settings.FeaturedSubtitle == "" {
		settings.FeaturedSubtitle = defaults.FeaturedSubtitle
	}
	return settings, nil
}

func cleanAlbumPath(value string) (string, error) {
	value, err := url.PathUnescape(strings.TrimSpace(value))
	if err != nil {
		return "", err
	}
	value = strings.Trim(value, "/")
	if value == "" || strings.Contains(value, "..") {
		return "", errors.New("invalid album path")
	}
	parts := strings.Split(value, "/")
	for _, part := range parts {
		if part == "" || part == "." {
			return "", errors.New("invalid album path")
		}
	}
	return strings.Join(parts, "/"), nil
}

func albumAncestors(albums []models.CatalogAlbum, albumPath string) ([]models.CatalogAlbum, models.CatalogAlbum) {
	byPath := make(map[string]models.CatalogAlbum, len(albums))
	for _, album := range albums {
		byPath[album.Path] = album
	}
	parts := strings.Split(albumPath, "/")
	ancestors := make([]models.CatalogAlbum, 0, len(parts)-1)
	for index := 1; index < len(parts); index++ {
		if album, ok := byPath[strings.Join(parts[:index], "/")]; ok {
			ancestors = append(ancestors, album)
		}
	}
	parent := models.CatalogAlbum{}
	if len(ancestors) > 0 {
		parent = ancestors[len(ancestors)-1]
	}
	return ancestors, parent
}

func sortAlbums(albums []models.CatalogAlbum) {
	sort.SliceStable(albums, func(left, right int) bool {
		return strings.ToLower(albums[left].Title) < strings.ToLower(albums[right].Title)
	})
}

func renderPage(w http.ResponseWriter, page models.PageModel) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if err := executePage(w, page.Template, page); err != nil {
		http.Error(w, "could not render page", http.StatusInternalServerError)
	}
}

func renderPageError(w http.ResponseWriter, logger Logger, err error) {
	logger.Warn("portfolio page load failed", "error", err)
	http.Error(w, "could not load portfolio", http.StatusServiceUnavailable)
}
