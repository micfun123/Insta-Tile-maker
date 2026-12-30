// Package config loads runtime configuration from environment variables.
package config

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
)

type Config struct {
	BaseURL            string
	ListenAddr         string
	GoogleClientID     string
	GoogleClientSecret string
	SessionSecret      string
	AppPassword        string // set: single-user password login replaces Google sign-in
	DataDir            string
	AllowedEmails      map[string]bool // empty = anyone
	QuotaBytes         int64
	TrustProxy         bool

	// Google endpoints; overridable for tests.
	GoogleAuthURL     string
	GoogleTokenURL    string
	GoogleUserInfoURL string
	PickerAPIBase     string
}

const (
	DefaultAuthURL     = "https://accounts.google.com/o/oauth2/v2/auth"
	DefaultTokenURL    = "https://oauth2.googleapis.com/token"
	DefaultUserInfoURL = "https://openidconnect.googleapis.com/v1/userinfo"
	DefaultPickerBase  = "https://photospicker.googleapis.com/v1"
)

func FromEnv() (*Config, error) {
	c := &Config{
		BaseURL:            strings.TrimRight(os.Getenv("BASE_URL"), "/"),
		ListenAddr:         envOr("LISTEN_ADDR", ":8080"),
		GoogleClientID:     os.Getenv("GOOGLE_CLIENT_ID"),
		GoogleClientSecret: os.Getenv("GOOGLE_CLIENT_SECRET"),
		SessionSecret:      os.Getenv("SESSION_SECRET"),
		AppPassword:        os.Getenv("APP_PASSWORD"),
		DataDir:            envOr("DATA_DIR", "/data"),
		AllowedEmails:      ParseEmails(os.Getenv("ALLOWED_EMAILS")),
		TrustProxy:         os.Getenv("TRUST_PROXY") == "1" || strings.EqualFold(os.Getenv("TRUST_PROXY"), "true"),
		GoogleAuthURL:      DefaultAuthURL,
		GoogleTokenURL:     DefaultTokenURL,
		GoogleUserInfoURL:  DefaultUserInfoURL,
		PickerAPIBase:      DefaultPickerBase,
	}
	gb := envOr("STORAGE_QUOTA_GB", "5")
	q, err := strconv.ParseFloat(gb, 64)
	if err != nil || q <= 0 {
		return nil, fmt.Errorf("invalid STORAGE_QUOTA_GB %q", gb)
	}
	c.QuotaBytes = int64(q * 1024 * 1024 * 1024)

	required := map[string]string{"BASE_URL": c.BaseURL, "SESSION_SECRET": c.SessionSecret}
	if c.AppPassword == "" {
		required["GOOGLE_CLIENT_ID"] = c.GoogleClientID
		required["GOOGLE_CLIENT_SECRET"] = c.GoogleClientSecret
	} else if len(c.AppPassword) < 12 {
		return nil, errors.New("APP_PASSWORD must be at least 12 characters")
	}
	var missing []string
	for k, v := range required {
		if v == "" {
			missing = append(missing, k)
		}
	}
	if len(missing) > 0 {
		return nil, fmt.Errorf("missing required env vars: %s", strings.Join(missing, ", "))
	}
	if len(c.SessionSecret) < 32 {
		return nil, errors.New("SESSION_SECRET must be at least 32 characters")
	}
	return c, nil
}

// GoogleEnabled reports whether OAuth credentials are configured (needed for Photos import).
func (c *Config) GoogleEnabled() bool { return c.GoogleClientID != "" && c.GoogleClientSecret != "" }

func ParseEmails(s string) map[string]bool {
	m := map[string]bool{}
	for _, e := range strings.Split(s, ",") {
		if e = strings.ToLower(strings.TrimSpace(e)); e != "" {
			m[e] = true
		}
	}
	return m
}

func (c *Config) EmailAllowed(email string) bool {
	return len(c.AllowedEmails) == 0 || c.AllowedEmails[strings.ToLower(email)]
}

func envOr(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}
