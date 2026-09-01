package models

import (
	"errors"
	"time"
)

var ErrPublicationLeaseHeld = errors.New("publication already in progress")
var ErrPublicationLeaseLost = errors.New("publication lease is not held")

type PublicationLease struct {
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expiresAt"`
}
