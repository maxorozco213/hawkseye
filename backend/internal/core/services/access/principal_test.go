package access

import (
	"context"
	"reflect"
	"testing"

	"photo-portfolio/auth/internal/core/models"
)

func TestAlbumViewerPermissions(t *testing.T) {
	viewer := AlbumViewer("client", "clients/smith")
	for path, want := range map[string]bool{
		"clients/smith":        true,
		"clients/smith/nested": true,
		"clients/smithson":     false,
		"clients":              false,
		"private":              false,
	} {
		if got := viewer.PermitsAlbum(path); got != want {
			t.Errorf("PermitsAlbum(%q) = %v, want %v", path, got, want)
		}
	}
	if !viewer.CanNavigateAlbum("clients") || viewer.CanNavigateAlbum("clients/jones") {
		t.Fatal("viewer should navigate through ancestors but not into siblings")
	}
	if !viewer.Scoped() || viewer.Unrestricted() {
		t.Fatal("album viewer should be scoped")
	}
}

func TestPrincipalKinds(t *testing.T) {
	owner := Owner()
	if owner.Scoped() || !owner.Unrestricted() || !owner.PermitsAlbum("anything") {
		t.Fatal("owner should be unrestricted")
	}
	all := FromGrant(Grant{Name: "all", AllAlbums: true})
	if all.Scoped() || all.Unrestricted() || !all.PermitsAlbum("anything") {
		t.Fatal("all-albums grant should read everything without operator rights")
	}
	home := FromGrant(Grant{Name: "home", HomeOnly: true})
	if !home.Scoped() || !home.HomeOnly() {
		t.Fatal("home-only grant should be scoped")
	}
	if !home.PermitsMedia(models.Media{Featured: true}) || home.PermitsMedia(models.Media{AlbumPath: "private"}) {
		t.Fatal("home-only grant should open only featured media")
	}
}

func TestSanitizeHidesSourcePathsAndUnnavigableAlbums(t *testing.T) {
	viewer := AlbumViewer("client", "clients/smith")
	photos := viewer.Sanitize([]models.CatalogPhoto{
		{SourcePath: "Clients/Smith/Nested/a.jpg", FilesystemAlbumPath: "clients/smith/nested", Albums: []string{"private"}},
		{SourcePath: "Private/b.jpg", FilesystemAlbumPath: "private", Albums: []string{"clients/smith"}},
	})
	if photos[0].SourcePath != "" || !reflect.DeepEqual(photos[0].Albums, []string{"clients", "clients/smith", "clients/smith/nested"}) {
		t.Fatalf("permitted photo = %+v", photos[0])
	}
	if len(photos[1].Albums) != 0 {
		t.Fatalf("photo outside the grant kept albums %v", photos[1].Albums)
	}
}

func TestPrincipalContext(t *testing.T) {
	if _, ok := FromContext(context.Background()); ok {
		t.Fatal("empty context should have no principal")
	}
	ctx := WithPrincipal(context.Background(), AlbumViewer("client", "a"))
	if principal, scoped := ScopedFromContext(ctx); !scoped || principal.Name() != "client" {
		t.Fatalf("scoped principal = %+v, %v", principal, scoped)
	}
	if _, scoped := ScopedFromContext(WithPrincipal(context.Background(), Owner())); scoped {
		t.Fatal("owner should not be scoped")
	}
}

func TestConfigValidateNormalizesGrants(t *testing.T) {
	config := Config{Grants: []Grant{{Name: " client ", Password: "p", Albums: []string{"/clients/smith/"}}}}
	if err := config.Validate(); err != nil {
		t.Fatal(err)
	}
	if config.Grants[0].Name != "client" || config.Grants[0].Albums[0] != "clients/smith" {
		t.Fatalf("grant = %+v, want trimmed name and album", config.Grants[0])
	}
	for name, grant := range map[string]Grant{
		"no albums":       {Name: "a", Password: "p"},
		"all and home":    {Name: "a", Password: "p", AllAlbums: true, HomeOnly: true},
		"traversal":       {Name: "a", Password: "p", Albums: []string{"a/../b"}},
		"empty password":  {Name: "a", Albums: []string{"a"}},
		"backslash album": {Name: "a", Password: "p", Albums: []string{`a\b`}},
	} {
		config := Config{Grants: []Grant{grant}}
		if err := config.Validate(); err == nil {
			t.Errorf("%s: expected validation error", name)
		}
	}
}
