package generations

import "errors"

// Kind classifies a request the service refuses, so adapters can map it to
// their own status codes.
type Kind int

const (
	// KindInvalid means the request itself is malformed.
	KindInvalid Kind = iota + 1
	// KindConflict means the request is well formed but conflicts with the
	// current catalog state.
	KindConflict
	// KindUnavailable means the configured repository does not support the
	// operation.
	KindUnavailable
)

// Error is a refusal whose message is safe to show to the generator.
type Error struct {
	Kind    Kind
	Message string
}

func (e *Error) Error() string { return e.Message }

func invalid(message string) error     { return &Error{Kind: KindInvalid, Message: message} }
func conflict(message string) error    { return &Error{Kind: KindConflict, Message: message} }
func unavailable(message string) error { return &Error{Kind: KindUnavailable, Message: message} }

var (
	// ErrRevisionCheck wraps a repository failure while checking the
	// expected catalog revision of a delta or append generation.
	ErrRevisionCheck = errors.New("could not check catalog revision")
	// ErrLeaseToken wraps a failure to generate a publication lease token.
	ErrLeaseToken = errors.New("could not generate publication lease token")
)
