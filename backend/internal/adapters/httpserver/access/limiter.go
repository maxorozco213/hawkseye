package access

import (
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	loginAttemptLimit   = 5
	loginWindowDuration = 5 * time.Minute
	maxLoginClients     = 10_000
	overflowLoginClient = "*"
)

type loginAttemptLimiter struct {
	mu          sync.Mutex
	attempts    map[string]loginAttemptWindow
	lastCleanup time.Time
}

type loginAttemptWindow struct {
	count   int
	resetAt time.Time
}

func (l *loginAttemptLimiter) allow(client string, now time.Time) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.lastCleanup.IsZero() || now.Sub(l.lastCleanup) >= loginWindowDuration {
		for key, window := range l.attempts {
			if !now.Before(window.resetAt) {
				delete(l.attempts, key)
			}
		}
		l.lastCleanup = now
	}
	if _, known := l.attempts[client]; !known && len(l.attempts) >= maxLoginClients {
		client = overflowLoginClient
	}
	window, ok := l.attempts[client]
	if !ok || !now.Before(window.resetAt) {
		l.attempts[client] = loginAttemptWindow{count: 1, resetAt: now.Add(loginWindowDuration)}
		return true, 0
	}
	if window.count >= loginAttemptLimit {
		return false, window.resetAt.Sub(now)
	}
	window.count++
	l.attempts[client] = window
	return true, 0
}

func (l *loginAttemptLimiter) reset(client string) {
	l.mu.Lock()
	delete(l.attempts, client)
	delete(l.attempts, overflowLoginClient)
	l.mu.Unlock()
}

func loginClient(r *http.Request) string {
	if address := net.ParseIP(strings.TrimSpace(r.Header.Get("CF-Connecting-IP"))); address != nil {
		return address.String()
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil {
		return host
	}
	return r.RemoteAddr
}
