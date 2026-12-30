// Package app implements the Carousel Studio HTTP API.
package app

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/oauth2"

	"carouselstudio/internal/config"
)

const (
	sessionCookie = "cs_session"
	csrfCookie    = "cs_csrf"
	oauthCookie   = "cs_oauth"
	csrfHeader    = "X-CSRF-Token"
	sessionTTL    = 30 * 24 * time.Hour

	ScopePhotosPicker = "https://www.googleapis.com/auth/photospicker.mediaitems.readonly"
)

type App struct {
	cfg    *config.Config
	db     *sql.DB
	log    *slog.Logger
	http   *http.Client // outbound calls to Google
	web    fs.FS        // built frontend (may be nil)
	now    func() time.Time
	encKey []byte
	macKey []byte

	loginOAuth  *oauth2.Config
	photosOAuth *oauth2.Config

	jobs        *jobRegistry
	authLimit   *rateLimiter
	pwLimit     *rateLimiter
	importLimit *rateLimiter

	// ctx is cancelled on shutdown; background imports derive from it.
	ctx context.Context
}

type Options struct {
	Config     *config.Config
	DB         *sql.DB
	Logger     *slog.Logger
	HTTPClient *http.Client
	Web        fs.FS
	Now        func() time.Time
}

func New(ctx context.Context, o Options) (*App, error) {
	if o.Logger == nil {
		o.Logger = slog.Default()
	}
	if o.HTTPClient == nil {
		o.HTTPClient = &http.Client{Timeout: 60 * time.Second}
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	encKey, macKey, err := deriveKeys(o.Config.SessionSecret)
	if err != nil {
		return nil, err
	}
	endpoint := oauth2.Endpoint{AuthURL: o.Config.GoogleAuthURL, TokenURL: o.Config.GoogleTokenURL, AuthStyle: oauth2.AuthStyleInParams}
	redirect := o.Config.BaseURL + "/auth/google/callback"
	a := &App{
		cfg: o.Config, db: o.DB, log: o.Logger, http: o.HTTPClient, web: o.Web, now: o.Now,
		encKey: encKey, macKey: macKey,
		loginOAuth: &oauth2.Config{
			ClientID: o.Config.GoogleClientID, ClientSecret: o.Config.GoogleClientSecret,
			Endpoint: endpoint, RedirectURL: redirect, Scopes: []string{"openid", "email", "profile"},
		},
		photosOAuth: &oauth2.Config{
			ClientID: o.Config.GoogleClientID, ClientSecret: o.Config.GoogleClientSecret,
			Endpoint: endpoint, RedirectURL: redirect, Scopes: []string{ScopePhotosPicker},
		},
		jobs:        newJobRegistry(),
		authLimit:   newRateLimiter(20, time.Minute, 10),
		pwLimit:     newRateLimiter(5, time.Minute, 5),
		importLimit: newRateLimiter(120, time.Minute, 40),
		ctx:         ctx,
	}
	if err := a.seedBuiltinTemplates(ctx); err != nil {
		return nil, err
	}
	go a.janitor(ctx)
	return a, nil
}

func (a *App) imagesDir() string { return filepath.Join(a.cfg.DataDir, "images") }

// Handler returns the root HTTP handler with all routes and middleware.
func (a *App) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", a.healthz)

	// Auth
	mux.HandleFunc("GET /auth/mode", a.authMode)
	mux.Handle("POST /auth/password", a.limit(a.pwLimit, http.HandlerFunc(a.authPassword)))
	mux.Handle("GET /auth/google/login", a.limit(a.authLimit, http.HandlerFunc(a.authLogin)))
	mux.Handle("GET /auth/google/callback", a.limit(a.authLimit, http.HandlerFunc(a.authCallback)))
	mux.Handle("GET /auth/google/photos", a.limit(a.authLimit, a.authed(a.authPhotos)))
	mux.Handle("POST /auth/logout", a.limit(a.authLimit, a.authed(a.authLogout)))
	mux.Handle("GET /api/me", a.authed(a.me))

	// Images
	mux.Handle("GET /api/images", a.authed(a.listImages))
	mux.Handle("POST /api/images", a.authed(a.uploadImage))
	mux.Handle("GET /api/images/{hash}", a.authed(a.serveImage(false)))
	mux.Handle("GET /api/images/{hash}/thumb", a.authed(a.serveImage(true)))
	mux.Handle("DELETE /api/images/{hash}", a.authed(a.deleteImage))

	// Projects
	mux.Handle("GET /api/projects", a.authed(a.listProjects))
	mux.Handle("POST /api/projects", a.authed(a.createProject))
	mux.Handle("GET /api/projects/{id}", a.authed(a.getProject))
	mux.Handle("PUT /api/projects/{id}", a.authed(a.updateProject))
	mux.Handle("DELETE /api/projects/{id}", a.authed(a.deleteProject))

	// Templates
	mux.Handle("GET /api/templates", a.authed(a.listTemplates))
	mux.Handle("POST /api/templates", a.authed(a.createTemplate))
	mux.Handle("GET /api/templates/{id}", a.authed(a.getTemplate))
	mux.Handle("PUT /api/templates/{id}", a.authed(a.updateTemplate))
	mux.Handle("DELETE /api/templates/{id}", a.authed(a.deleteTemplate))
	mux.Handle("GET /api/templates/{id}/thumb", a.authed(a.templateThumb))
	mux.Handle("POST /api/templates/{id}/share", a.authed(a.shareTemplate))
	mux.Handle("DELETE /api/templates/{id}/share", a.authed(a.unshareTemplate))
	mux.HandleFunc("GET /api/shared/{shareId}", a.getShared)
	mux.HandleFunc("GET /api/shared/{shareId}/thumb", a.sharedThumb)
	mux.Handle("POST /api/shared/{shareId}/import", a.authed(a.importShared))

	// Google Photos (Picker API)
	mux.Handle("GET /api/gphotos/status", a.authed(a.gphotosStatus))
	mux.Handle("DELETE /api/gphotos/link", a.authed(a.gphotosDisconnect))
	mux.Handle("POST /api/gphotos/sessions", a.limit(a.importLimit, a.authed(a.createPickerSession)))
	mux.Handle("GET /api/gphotos/sessions/{id}", a.limit(a.importLimit, a.authed(a.pollPickerSession)))
	mux.Handle("GET /api/gphotos/sessions/{id}/events", a.limit(a.importLimit, a.authed(a.pickerEvents)))
	mux.Handle("DELETE /api/gphotos/sessions/{id}", a.limit(a.importLimit, a.authed(a.cancelPickerSession)))

	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "not_found", "no such endpoint")
	})
	mux.Handle("/", a.spa())

	return a.recoverer(a.logRequests(a.securityHeaders(a.csrf(mux))))
}

func (a *App) healthz(w http.ResponseWriter, r *http.Request) {
	if err := a.db.PingContext(r.Context()); err != nil {
		writeError(w, http.StatusServiceUnavailable, "db_unavailable", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// janitor removes expired sessions and finished import jobs.
func (a *App) janitor(ctx context.Context) {
	t := time.NewTicker(5 * time.Minute)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if _, err := a.db.ExecContext(ctx, `DELETE FROM sessions WHERE expires_at < ?`, a.now().Unix()); err != nil {
				a.log.Warn("session cleanup failed", "err", err)
			}
			a.jobs.prune(a.now())
			a.authLimit.prune(a.now())
			a.pwLimit.prune(a.now())
			a.importLimit.prune(a.now())
		}
	}
}

// ---- helpers ----

type apiError struct {
	Error   string `json:"error"`
	Message string `json:"message,omitempty"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, apiError{Error: code, Message: msg})
}

func readJSON(w http.ResponseWriter, r *http.Request, maxBytes int64, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(v); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeError(w, http.StatusRequestEntityTooLarge, "too_large", "request body too large")
		} else {
			writeError(w, http.StatusBadRequest, "bad_json", err.Error())
		}
		return false
	}
	return true
}

func randomID(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

const base62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

func randomBase62(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	for i := range b {
		b[i] = base62[int(b[i])%len(base62)]
	}
	return string(b)
}

// validDoc reports whether raw is a JSON object.
func validDoc(raw json.RawMessage) bool {
	s := strings.TrimSpace(string(raw))
	if !strings.HasPrefix(s, "{") {
		return false
	}
	var m map[string]any
	return json.Unmarshal(raw, &m) == nil
}
