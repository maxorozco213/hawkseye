package postgres

import (
	"reflect"
	"strings"
	"testing"
)

func TestScopedPhotoFilterUsesGrantedAlbumSubtrees(t *testing.T) {
	where, args, err := scopedPhotoFilter([]string{"clients/smith", "events/launch"})
	if err != nil {
		t.Fatalf("scoped filter: %v", err)
	}
	if !strings.Contains(where, "p.filesystem_album_path = granted.path") || !strings.Contains(where, "p.filesystem_album_path LIKE granted.path || '/%'") || strings.Contains(where, "photo_albums") {
		t.Fatalf("where = %q, want canonical filesystem subtree filter", where)
	}
	if !reflect.DeepEqual(args, []any{`["clients/smith","events/launch"]`}) {
		t.Fatalf("args = %#v", args)
	}
}

func TestScopedSearchParametersFollowPermissionArgument(t *testing.T) {
	where, args := searchPhotoFilterAt("night city", 1)
	if !strings.Contains(where, "$2") || !strings.Contains(where, "$3") || strings.Contains(where, "$1") {
		t.Fatalf("where = %q, want search parameters starting at $2", where)
	}
	if !reflect.DeepEqual(args, []any{"%night%", "%city%"}) {
		t.Fatalf("args = %#v", args)
	}
}
