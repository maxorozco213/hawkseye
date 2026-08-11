package models

import (
	"encoding/json"
	"fmt"
)

// Metadata accepts both the scalar values emitted by older scanners and the
// string arrays emitted by the current generator, while presenting one shape
// to the portfolio API and search.
type Metadata map[string][]string

func (metadata *Metadata) UnmarshalJSON(contents []byte) error {
	var values map[string]json.RawMessage
	if err := json.Unmarshal(contents, &values); err != nil {
		return err
	}
	result := make(Metadata, len(values))
	for key, raw := range values {
		var list []string
		if err := json.Unmarshal(raw, &list); err == nil {
			result[key] = list
			continue
		}
		var value any
		if err := json.Unmarshal(raw, &value); err != nil {
			return fmt.Errorf("metadata %s: %w", key, err)
		}
		result[key] = []string{fmt.Sprint(value)}
	}
	*metadata = result
	return nil
}
