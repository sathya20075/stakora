package api

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"makeadeal/internal/config"
)

func TestSiteOrigins(t *testing.T) {
	s := &Server{cfg: &config.Config{FrontendURL: "https://new.example", FrontendAltURLs: []string{"https://old.example"}}}
	h := s.cors(http.NotFoundHandler())
	for _, c := range []struct {
		origin, referer string
		want            bool
	}{
		{"https://new.example", "", true},
		{"https://old.example", "", true},
		{"https://evil.example", "", false},
		{"https://new.example.evil.com", "", false},
		{"http://new.example", "", false},
		{"null", "https://new.example/", false},
		{"", "https://new.example", true},
		{"", "https://old.example/login", true},
		{"", "https://old.example.evil.com/", false},
		{"", "https://old.example@evil.com/", false},
		{"", "", false},
	} {
		r := httptest.NewRequest("POST", "/api/auth/refresh", nil)
		if c.origin != "" {
			r.Header.Set("Origin", c.origin)
		}
		if c.referer != "" {
			r.Header.Set("Referer", c.referer)
		}
		if got := s.sameOrigin(r); got != c.want {
			t.Errorf("origin %q referer %q: got %v, want %v", c.origin, c.referer, got, c.want)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if allowed := w.Header().Get("Access-Control-Allow-Origin") != ""; c.origin != "" && allowed != c.want {
			t.Errorf("CORS for %q: got %v, want %v", c.origin, allowed, c.want)
		}
	}
}
