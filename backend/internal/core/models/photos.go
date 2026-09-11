package models

import (
	"errors"
	"path"
	"regexp"
	"strings"
	"time"
)

var ErrNotFound = errors.New("not found")
var nonAlbumSlugCharacter = regexp.MustCompile(`[^a-z0-9]+`)

type Photo struct {
	Key         string `json:"key"`
	Filename    string `json:"filename"`
	Size        int64  `json:"size"`
	ContentType string `json:"contentType"`
	URL         string `json:"url,omitempty"`
}

type CatalogPhoto struct {
	ID                  int64    `json:"id,omitempty"`
	Key                 string   `json:"key"`
	SourcePath          string   `json:"sourcePath,omitempty"`
	FilesystemAlbumPath string   `json:"-"`
	OriginalKey         string   `json:"originalKey,omitempty"`
	ThumbnailKey        string   `json:"thumbnailKey,omitempty"`
	Fingerprint         string   `json:"fingerprint,omitempty"`
	GenerationID        string   `json:"generationId,omitempty"`
	Width               int      `json:"width,omitempty"`
	Height              int      `json:"height,omitempty"`
	ThumbnailVersion    string   `json:"thumbnailVersion,omitempty"`
	Title               string   `json:"title"`
	Alt                 string   `json:"alt"`
	Description         string   `json:"description,omitempty"`
	CapturedAt          string   `json:"capturedAt,omitempty"`
	Location            string   `json:"location,omitempty"`
	ContentType         string   `json:"contentType"`
	Size                int64    `json:"size"`
	Tags                []string `json:"tags"`
	Albums              []string `json:"albums"`
	Metadata            Metadata `json:"metadata"`
	Likes               int      `json:"likes"`
	URL                 string   `json:"url,omitempty"`
	ThumbnailURL        string   `json:"thumbnailUrl,omitempty"`
	PhotoID             string   `json:"photoId,omitempty"`
}

type CatalogManifestEntry struct {
	SourcePath       string `json:"sourcePath"`
	OriginalKey      string `json:"originalKey,omitempty"`
	ThumbnailKey     string `json:"thumbnailKey,omitempty"`
	Fingerprint      string `json:"fingerprint,omitempty"`
	ThumbnailVersion string `json:"thumbnailVersion,omitempty"`
}

type CatalogManifest struct {
	Revision int64                  `json:"revision"`
	Photos   []CatalogManifestEntry `json:"photos"`
}

type GenerationMode string

const (
	GenerationModeReplace GenerationMode = "replace"
	GenerationModeAppend  GenerationMode = "append"
	GenerationModeDelta   GenerationMode = "delta"
)

type CatalogAlbum struct {
	ID          int64    `json:"id,omitempty"`
	Path        string   `json:"path"`
	Title       string   `json:"title"`
	Parent      string   `json:"parent,omitempty"`
	Description string   `json:"description,omitempty"`
	Date        string   `json:"date,omitempty"`
	EndDate     string   `json:"endDate,omitempty"`
	Location    string   `json:"location,omitempty"`
	CoverKey    string   `json:"coverKey,omitempty"`
	PhotoCount  int      `json:"photoCount"`
	Depth       int      `json:"depth"`
	Featured    bool     `json:"featured"`
	Source      string   `json:"source,omitempty"`
	Tags        []string `json:"tags,omitempty"`
}

type PhotoIndex struct {
	Photos           []CatalogPhoto `json:"photos"`
	Albums           []CatalogAlbum `json:"albums"`
	FeaturedTitle    string         `json:"featuredTitle,omitempty"`
	FeaturedSubtitle string         `json:"featuredSubtitle,omitempty"`
	FeaturedPhotos   []string       `json:"featuredPhotos,omitempty"`
}

type SiteSettings struct {
	FeaturedTitle    string   `json:"title"`
	FeaturedSubtitle string   `json:"subtitle"`
	FeaturedPhotos   []string `json:"photos"`
}

type Media struct {
	OriginalKey  string
	ThumbnailKey string
	AlbumPath    string
	Featured     bool
	ContentType  string
	Size         int64
	Width        int
	Height       int
	ETag         string
}

func FilesystemAlbumPath(sourcePath string) string {
	directory := path.Dir(strings.TrimPrefix(sourcePath, "/"))
	if directory == "." || directory == "/" || directory == "" {
		return ""
	}
	parts := strings.Split(strings.Trim(directory, "/"), "/")
	for index, part := range parts {
		slug := nonAlbumSlugCharacter.ReplaceAllString(strings.ToLower(strings.TrimSpace(part)), "-")
		slug = strings.Trim(slug, "-")
		if slug == "" {
			slug = "untitled"
		}
		parts[index] = slug
	}
	return strings.Join(parts, "/")
}

type Generation struct {
	ID                      string         `json:"id"`
	Status                  string         `json:"status"`
	Fingerprint             string         `json:"fingerprint,omitempty"`
	ScopePath               string         `json:"scopePath,omitempty"`
	Mode                    GenerationMode `json:"mode,omitempty"`
	ExpectedCatalogRevision *int64         `json:"expectedCatalogRevision,omitempty"`
	ExpectedDeletions       int            `json:"expectedDeletions,omitempty"`
	ExpectedPhotos          int            `json:"expectedPhotos"`
	CompletedPhotos         int            `json:"completedPhotos"`
	Error                   string         `json:"error,omitempty"`
	CreatedAt               time.Time      `json:"createdAt"`
	PublishedAt             time.Time      `json:"publishedAt,omitempty"`
}

type GenerationDeletion struct {
	SourcePath string `json:"sourcePath"`
}

type GenerationPhoto struct {
	ID               string   `json:"id"`
	SourcePath       string   `json:"sourcePath"`
	OriginalKey      string   `json:"originalKey"`
	ThumbnailKey     string   `json:"thumbnailKey"`
	Fingerprint      string   `json:"fingerprint"`
	Width            int      `json:"width"`
	Height           int      `json:"height"`
	ThumbnailVersion string   `json:"thumbnailVersion"`
	Title            string   `json:"title"`
	Alt              string   `json:"alt"`
	Description      string   `json:"description,omitempty"`
	CapturedAt       string   `json:"capturedAt,omitempty"`
	Location         string   `json:"location,omitempty"`
	ContentType      string   `json:"contentType"`
	Size             int64    `json:"size"`
	Tags             []string `json:"tags"`
	Albums           []string `json:"albums"`
	Metadata         Metadata `json:"metadata"`
	Status           string   `json:"status,omitempty"`
	Error            string   `json:"error,omitempty"`
}

type GenerationAlbum struct {
	Path        string   `json:"path"`
	Title       string   `json:"title"`
	Parent      string   `json:"parent,omitempty"`
	Description string   `json:"description,omitempty"`
	Date        string   `json:"date,omitempty"`
	EndDate     string   `json:"endDate,omitempty"`
	Location    string   `json:"location,omitempty"`
	CoverKey    string   `json:"coverKey,omitempty"`
	Depth       int      `json:"depth"`
	Featured    bool     `json:"featured"`
	Source      string   `json:"source,omitempty"`
	Tags        []string `json:"tags"`
}
