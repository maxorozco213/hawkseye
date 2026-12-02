package access

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	accesssvc "photo-portfolio/auth/internal/core/services/access"
)

// LoadConfig reads and validates the album access grants file. A missing
// file means no grants.
func LoadConfig(filename string) (accesssvc.Config, error) {
	contents, err := os.ReadFile(filename)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return accesssvc.Config{Grants: []accesssvc.Grant{}}, nil
		}
		return accesssvc.Config{}, fmt.Errorf("read album access config: %w", err)
	}

	var config accesssvc.Config
	decoder := json.NewDecoder(strings.NewReader(string(contents)))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&config); err != nil {
		return accesssvc.Config{}, fmt.Errorf("decode album access config: %w", err)
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return accesssvc.Config{}, errors.New("decode album access config: trailing content")
	}
	if err := config.Validate(); err != nil {
		return accesssvc.Config{}, err
	}
	return config, nil
}
