package media

import "testing"

func TestCleanKeyRejectsTraversal(t *testing.T) {
	for _, value := range []string{"../photo.jpg", "library/../photo.jpg", "", "library//photo.jpg"} {
		if key, ok := cleanKey(value); ok {
			t.Errorf("cleanKey(%q) = %q, want rejection", value, key)
		}
	}
}
