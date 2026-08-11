package models

// PageModel is the complete view model for one server-rendered portfolio
// page. The templates intentionally consume plain data so they remain stable
// while the catalog implementation evolves.
type PageModel struct {
	Template         string
	Title            string
	Description      string
	CurrentPath      string
	SiteName         string
	Featured         bool
	Search           bool
	Photos           []CatalogPhoto
	Albums           []CatalogAlbum
	Children         []CatalogAlbum
	Breadcrumbs      []CatalogAlbum
	Album            CatalogAlbum
	HasAlbum         bool
	Parent           CatalogAlbum
	HasParent        bool
	FeaturedTitle    string
	FeaturedSubtitle string
	Query            string
	Error            string
}

func DefaultSiteSettings() SiteSettings {
	return SiteSettings{
		FeaturedTitle:    "Featured",
		FeaturedSubtitle: "A little bit of this, a little bit of that.",
	}
}
