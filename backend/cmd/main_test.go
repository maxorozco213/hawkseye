package main

import (
	"reflect"
	"testing"

	"photo-portfolio/auth/internal/core/models"
	accesssvc "photo-portfolio/auth/internal/core/services/access"
)

func TestMissingAccessAlbums(t *testing.T) {
	config := accesssvc.Config{Grants: []accesssvc.Grant{
		{Name: "first", Albums: []string{"clients/known", "clients/missing"}},
		{Name: "second", Albums: []string{"clients/missing", "events/missing"}},
	}}
	albums := []models.CatalogAlbum{{Path: "clients/known"}, {Path: "clients"}}

	got := missingAccessAlbums(config, albums)
	want := []string{"clients/missing", "events/missing"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("missing albums = %#v, want %#v", got, want)
	}
}
