package httpserver

import (
	"embed"
	"encoding/json"
	"fmt"
	"html/template"
	"net/url"
	"path"
	"strings"
	"time"

	"photo-portfolio/auth/internal/core/models"
)

// Keep all presentation files in the backend image. This makes a page and
// the assets it references come from one immutable deployment artifact.
//
//go:embed templates/*.html assets/*
var presentationFiles embed.FS

var pageTemplates = template.Must(template.New("pages").Funcs(template.FuncMap{
	"json": func(value any) template.JS {
		encoded, err := json.Marshal(value)
		if err != nil {
			return template.JS("null")
		}
		return template.JS(encoded)
	},
	"letters": func(value string) []string {
		return strings.Split(value, "")
	},
	"hasPrefix": strings.HasPrefix,
	"plural": func(count int, singular, plural string) string {
		if count == 1 {
			return singular
		}
		return plural
	},
	"prettyDate": prettyDate,
	"mediaURL": func(kind, key string) string {
		if key == "" {
			return ""
		}
		parts := strings.Split(strings.TrimPrefix(path.Clean("/"+key), "/"), "/")
		for index, part := range parts {
			parts[index] = url.PathEscape(part)
		}
		return "/media/" + kind + "/" + strings.Join(parts, "/")
	},
	"photoOriginalURL": func(photo models.CatalogPhoto) string {
		key := photo.OriginalKey
		if key == "" {
			key = photo.Key
		}
		return mediaURL("original", key)
	},
	"photoThumbnailURL": func(photo models.CatalogPhoto) string {
		key := photo.ThumbnailKey
		if key == "" {
			key = photo.Key
		}
		return mediaURL("thumbnail", key)
	},
	"photoSearchText": func(photo models.CatalogPhoto) string {
		values := []string{photo.Title, photo.Alt, photo.Location, photo.CapturedAt}
		values = append(values, photo.Tags...)
		values = append(values, photo.Albums...)
		for key, entries := range photo.Metadata {
			values = append(values, key)
			values = append(values, entries...)
		}
		return strings.Join(values, " ")
	},
}).ParseFS(presentationFiles, "templates/*.html"))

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

func prettyDate(value string) string {
	if value == "" {
		return ""
	}
	parsed, err := time.Parse(time.RFC3339, value)
	if err != nil {
		parsed, err = time.Parse("2006-01-02", value)
		if err != nil {
			return value
		}
	}
	return parsed.Format("January 2, 2006")
}

func executePage(w interface {
	Write([]byte) (int, error)
}, templateName string, page models.PageModel) error {
	if err := pageTemplates.ExecuteTemplate(w, templateName, page); err != nil {
		return fmt.Errorf("render %s: %w", templateName, err)
	}
	return nil
}
