package models

// PhotoMetadataUpdate changes descriptive data only; fingerprints guard against
// applying EXIF from a different version of the local original.
type PhotoMetadataUpdate struct {
	SourcePath  string   `json:"sourcePath"`
	Fingerprint string   `json:"fingerprint"`
	CapturedAt  string   `json:"capturedAt"`
	Metadata    Metadata `json:"metadata"`
}
