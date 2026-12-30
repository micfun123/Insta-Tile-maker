package app

import (
	"net/http"
	"testing"

	"carouselstudio/internal/config"
)

func TestPasswordLogin(t *testing.T) {
	e := newTestEnv(t, func(c *config.Config) {
		c.AppPassword = "correct horse battery"
		c.GoogleClientID, c.GoogleClientSecret = "", ""
	})
	c := e.anon()

	var mode map[string]bool
	c.mustJSON("GET", "/auth/mode", nil, http.StatusOK, &mode)
	if !mode["password"] {
		t.Fatal("mode should report password login")
	}
	// Google sign-in is off: it bounces back to the app instead of to Google.
	if resp, _ := c.do("GET", "/auth/google/login?return=/p/1", nil); resp.Header.Get("Location") != "/p/1" {
		t.Fatalf("google login redirect = %q", resp.Header.Get("Location"))
	}
	if resp, _ := c.do("POST", "/auth/password", map[string]string{"password": "wrong"}); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong password: %d", resp.StatusCode)
	}
	if resp, _ := c.do("GET", "/api/me", nil); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("me before login: %d", resp.StatusCode)
	}
	if resp, _ := c.do("POST", "/auth/password", map[string]string{"password": "correct horse battery"}); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("right password: %d", resp.StatusCode)
	}
	c.mustJSON("GET", "/api/me", nil, http.StatusOK, nil)
	// Without Google credentials Photos consent explains itself rather than redirecting.
	if resp, _ := c.do("GET", "/auth/google/photos", nil); resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("photos without google: %d", resp.StatusCode)
	}
	// Brute force is throttled.
	limited := false
	for i := 0; i < 10 && !limited; i++ {
		resp, _ := c.do("POST", "/auth/password", map[string]string{"password": "nope"})
		limited = resp.StatusCode == http.StatusTooManyRequests
	}
	if !limited {
		t.Fatal("password endpoint never rate limited")
	}
}

func TestPasswordModeConfig(t *testing.T) {
	t.Setenv("BASE_URL", "http://x")
	t.Setenv("SESSION_SECRET", "0123456789abcdef0123456789abcdef")
	t.Setenv("APP_PASSWORD", "short")
	if _, err := config.FromEnv(); err == nil {
		t.Fatal("short APP_PASSWORD accepted")
	}
	t.Setenv("APP_PASSWORD", "long enough pass")
	if _, err := config.FromEnv(); err != nil {
		t.Fatalf("password mode without google creds: %v", err)
	}
}
