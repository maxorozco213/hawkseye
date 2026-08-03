package models

type Photo struct {
	Key         string `json:"key"`
	Filename    string `json:"filename"`
	Size        int64  `json:"size"`
	ContentType string `json:"contentType"`
	URL         string `json:"url,omitempty"`
}

type CatalogPhoto struct {
	Key         string              `json:"key"`
	Title       string              `json:"title"`
	Alt         string              `json:"alt"`
	Description string              `json:"description,omitempty"`
	CapturedAt  string              `json:"capturedAt,omitempty"`
	Location    string              `json:"location,omitempty"`
	ContentType string              `json:"contentType"`
	Size        int64               `json:"size"`
	Featured    bool                `json:"featured"`
	Tags        []string            `json:"tags"`
	Albums      []string            `json:"albums"`
	Metadata    map[string][]string `json:"metadata"`
	Likes       int                 `json:"likes"`
	URL         string              `json:"url,omitempty"`
}

type CatalogAlbum struct {
	Path   string `json:"path"`
	Title  string `json:"title"`
	Parent string `json:"parent,omitempty"`
}

type PhotoIndex struct {
	Photos []CatalogPhoto `json:"photos"`
	Albums []CatalogAlbum `json:"albums"`
}
