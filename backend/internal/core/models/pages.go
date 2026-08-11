package models

type PhotoPage struct {
	Photos   []CatalogPhoto `json:"photos"`
	Page     int            `json:"page"`
	PageSize int            `json:"pageSize"`
	HasMore  bool           `json:"hasMore"`
}

func DefaultSiteSettings() SiteSettings {
	return SiteSettings{
		FeaturedTitle:    "Featured",
		FeaturedSubtitle: "A little bit of this, a little bit of that.",
	}
}
