package access

import (
	"fmt"
	"strings"

	"photo-portfolio/auth/internal/core/models"
)

// Grant is one extra password and the portfolio scope it unlocks.
type Grant struct {
	Name      string   `json:"name"`
	Password  string   `json:"password"`
	Albums    []string `json:"albums"`
	AllAlbums bool     `json:"allAlbums,omitempty"`
	HomeOnly  bool     `json:"homeOnly,omitempty"`
}

type Config struct {
	Grants []Grant `json:"grants"`
}

// Validate checks grants for duplicates and conflicting scopes, and
// normalizes names and album paths in place.
func (config *Config) Validate() error {
	if config.Grants == nil {
		config.Grants = []Grant{}
	}
	names := make(map[string]struct{}, len(config.Grants))
	passwords := make(map[string]struct{}, len(config.Grants))
	for index := range config.Grants {
		grant := &config.Grants[index]
		grant.Name = strings.TrimSpace(grant.Name)
		if grant.Name == "" {
			return fmt.Errorf("album access grant %d has an empty name", index+1)
		}
		if _, exists := names[grant.Name]; exists {
			return fmt.Errorf("duplicate album access grant name %q", grant.Name)
		}
		names[grant.Name] = struct{}{}

		if grant.Password == "" {
			return fmt.Errorf("album access grant %q has an empty password", grant.Name)
		}
		if _, exists := passwords[grant.Password]; exists {
			return fmt.Errorf("duplicate password in album access grant %q", grant.Name)
		}
		passwords[grant.Password] = struct{}{}

		if grant.AllAlbums && grant.HomeOnly {
			return fmt.Errorf("album access grant %q cannot combine allAlbums with homeOnly", grant.Name)
		}
		if grant.AllAlbums && len(grant.Albums) > 0 {
			return fmt.Errorf("album access grant %q cannot combine allAlbums with albums", grant.Name)
		}
		if grant.HomeOnly && len(grant.Albums) > 0 {
			return fmt.Errorf("album access grant %q cannot combine homeOnly with albums", grant.Name)
		}
		if !grant.AllAlbums && !grant.HomeOnly && len(grant.Albums) == 0 {
			return fmt.Errorf("album access grant %q has no albums", grant.Name)
		}
		albums := make(map[string]struct{}, len(grant.Albums))
		for albumIndex, album := range grant.Albums {
			trimmed := strings.TrimSpace(album)
			if strings.Contains(trimmed, "\\") {
				return fmt.Errorf("album access grant %q has invalid album path %q", grant.Name, album)
			}
			cleaned, err := models.CleanAlbumPath(trimmed)
			if err != nil || cleaned != strings.Trim(trimmed, "/") {
				return fmt.Errorf("album access grant %q has invalid album path %q", grant.Name, album)
			}
			if _, exists := albums[cleaned]; exists {
				return fmt.Errorf("album access grant %q repeats album %q", grant.Name, cleaned)
			}
			albums[cleaned] = struct{}{}
			grant.Albums[albumIndex] = cleaned
		}
	}
	return nil
}
