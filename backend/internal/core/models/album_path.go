package models

import (
	"errors"
	"net/url"
	"strings"
)

// ErrInvalidAlbumPath reports an album path that is empty or escapes the
// album tree.
var ErrInvalidAlbumPath = errors.New("invalid album path")

// CleanAlbumPath unescapes and normalizes an album path such as
// "travel/japan", rejecting traversal and empty segments.
func CleanAlbumPath(value string) (string, error) {
	value, err := url.PathUnescape(strings.TrimSpace(value))
	if err != nil {
		return "", err
	}
	value = strings.Trim(value, "/")
	if value == "" || strings.Contains(value, "..") {
		return "", ErrInvalidAlbumPath
	}
	parts := strings.Split(value, "/")
	for _, part := range parts {
		if part == "" || part == "." {
			return "", ErrInvalidAlbumPath
		}
	}
	return strings.Join(parts, "/"), nil
}
