package httpserver

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadAccessConfigAllowsMissingFile(t *testing.T) {
	config, err := LoadAccessConfig(filepath.Join(t.TempDir(), "missing.json"))
	if err != nil {
		t.Fatalf("load missing config: %v", err)
	}
	if config.Grants == nil || len(config.Grants) != 0 {
		t.Fatalf("grants = %#v, want empty non-nil slice", config.Grants)
	}
}

func TestLoadAccessConfigValidatesAndNormalizesGrants(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "album-access.json")
	contents := `{"grants":[{"name":" client ","password":"secret","albums":["family/2026"]}]}`
	if err := os.WriteFile(filename, []byte(contents), 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}

	config, err := LoadAccessConfig(filename)
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if len(config.Grants) != 1 || config.Grants[0].Name != "client" || config.Grants[0].Albums[0] != "family/2026" {
		t.Fatalf("config = %#v", config)
	}
	if config.Grants[0].AllAlbums {
		t.Fatal("omitted allAlbums should default to false")
	}
}

func TestLoadAccessConfigAllowsHomeOnlyGrantWithoutAlbums(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "album-access.json")
	contents := `{"grants":[{"name":"featured","password":"secret","homeOnly":true}]}`
	if err := os.WriteFile(filename, []byte(contents), 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}

	config, err := LoadAccessConfig(filename)
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if len(config.Grants) != 1 || !config.Grants[0].HomeOnly || len(config.Grants[0].Albums) != 0 {
		t.Fatalf("config = %#v", config)
	}
}

func TestLoadAccessConfigAllowsAllAlbumsGrantWithoutAlbums(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "album-access.json")
	contents := `{"grants":[{"name":"all-albums","password":"secret","allAlbums":true}]}`
	if err := os.WriteFile(filename, []byte(contents), 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}

	config, err := LoadAccessConfig(filename)
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if len(config.Grants) != 1 || !config.Grants[0].AllAlbums || len(config.Grants[0].Albums) != 0 {
		t.Fatalf("config = %#v", config)
	}
}

func TestLoadAccessConfigRejectsInvalidGrants(t *testing.T) {
	tests := map[string]string{
		"unknown field":          `{"extra":true}`,
		"trailing content":       `{"grants":[]} {}`,
		"duplicate name":         `{"grants":[{"name":"guest","password":"one","albums":["a"]},{"name":"guest","password":"two","albums":["b"]}]}`,
		"duplicate password":     `{"grants":[{"name":"one","password":"same","albums":["a"]},{"name":"two","password":"same","albums":["b"]}]}`,
		"empty password":         `{"grants":[{"name":"guest","password":"","albums":["a"]}]}`,
		"empty albums":           `{"grants":[{"name":"guest","password":"one","albums":[]}]}`,
		"home with albums":       `{"grants":[{"name":"guest","password":"one","homeOnly":true,"albums":["private"]}]}`,
		"all albums with albums": `{"grants":[{"name":"guest","password":"one","allAlbums":true,"albums":["private"]}]}`,
		"all albums with home":   `{"grants":[{"name":"guest","password":"one","allAlbums":true,"homeOnly":true}]}`,
		"traversal":              `{"grants":[{"name":"guest","password":"one","albums":["../private"]}]}`,
		"backslash":              `{"grants":[{"name":"guest","password":"one","albums":["private\\\\album"]}]}`,
	}
	for name, contents := range tests {
		t.Run(name, func(t *testing.T) {
			filename := filepath.Join(t.TempDir(), "album-access.json")
			if err := os.WriteFile(filename, []byte(contents), 0o600); err != nil {
				t.Fatalf("write config: %v", err)
			}
			if _, err := LoadAccessConfig(filename); err == nil || !strings.Contains(err.Error(), "album access") && name != "unknown field" {
				t.Fatalf("error = %v, want invalid config", err)
			}
		})
	}
}
