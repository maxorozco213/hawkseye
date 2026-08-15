package postgres

import (
	"database/sql"
	"regexp"
	"strings"
	"time"
)

var nonSlugCharacter = regexp.MustCompile(`[^a-z0-9]+`)

func formatTime(value sql.NullTime) string {
	if !value.Valid {
		return ""
	}
	return value.Time.Format(time.RFC3339)
}

func defaultAlbumSource(source string) string {
	if source == "" {
		return "filesystem"
	}
	return source
}

func lastPathPart(value string) string {
	value = strings.Trim(value, "/")
	if separator := strings.LastIndex(value, "/"); separator >= 0 {
		return value[separator+1:]
	}
	return value
}

func slugify(value string) string {
	value = nonSlugCharacter.ReplaceAllString(strings.ToLower(strings.TrimSpace(value)), "-")
	value = strings.Trim(value, "-")
	if value == "" {
		return "untitled"
	}
	return value
}
