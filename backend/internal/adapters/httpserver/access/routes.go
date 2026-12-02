package access

import "net/http"

// Register adds the sign-in routes.
func (c Control) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /access/login", c.showLogin)
	mux.HandleFunc("POST /access/login", c.login)
	mux.HandleFunc("POST /access/logout", c.logout)
	mux.HandleFunc("GET /access/check", c.check)
}
