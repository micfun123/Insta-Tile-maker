package app

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"carouselstudio/internal/config"
	"carouselstudio/internal/db"
)

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *fakeClock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
}

type testEnv struct {
	t      *testing.T
	app    *App
	srv    *httptest.Server
	clock  *fakeClock
	google *fakeGoogle
}

func newTestEnv(t *testing.T, mutate ...func(*config.Config)) *testEnv {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	conn, err := db.Open(ctx, ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })

	g := newFakeGoogle(t)
	cfg := &config.Config{
		BaseURL: "https://carousel.test", GoogleClientID: "cid", GoogleClientSecret: "csecret",
		SessionSecret: strings.Repeat("s", 40), DataDir: t.TempDir(), AllowedEmails: map[string]bool{},
		QuotaBytes: 1 << 30,
		GoogleAuthURL: g.srv.URL + "/auth", GoogleTokenURL: g.srv.URL + "/token",
		GoogleUserInfoURL: g.srv.URL + "/userinfo", PickerAPIBase: g.srv.URL + "/v1",
	}
	for _, m := range mutate {
		m(cfg)
	}
	clock := &fakeClock{t: time.Date(2026, 10, 1, 12, 0, 0, 0, time.UTC)}
	a, err := New(ctx, Options{Config: cfg, DB: conn, Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
		HTTPClient: g.srv.Client(), Now: clock.Now})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewTLSServer(a.Handler())
	t.Cleanup(srv.Close)
	return &testEnv{t: t, app: a, srv: srv, clock: clock, google: g}
}

// client is a signed-in browser with its cookie jar.
type client struct {
	env  *testEnv
	http *http.Client
	csrf string
	uid  int64
}

func (e *testEnv) anon() *client {
	jar, _ := cookiejar.New(nil)
	base := *e.srv.Client() // copy: Client() returns a shared instance
	hc := &base
	hc.Jar = jar
	hc.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &client{env: e, http: hc}
}

// signIn creates a user and session directly in the database.
func (e *testEnv) signIn(email string) *client {
	e.t.Helper()
	c := e.anon()
	var uid int64
	err := e.app.db.QueryRow(`INSERT INTO users (google_sub, email, name, created_at) VALUES (?, ?, ?, 0) RETURNING id`,
		"sub-"+email, email, email).Scan(&uid)
	if err != nil {
		e.t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	if err := e.app.createSession(rec, context.Background(), uid); err != nil {
		e.t.Fatal(err)
	}
	u, _ := url.Parse(e.srv.URL)
	cookies := rec.Result().Cookies()
	c.http.Jar.SetCookies(u, cookies)
	for _, ck := range cookies {
		if ck.Name == csrfCookie {
			c.csrf = ck.Value
		}
	}
	c.uid = uid
	return c
}

func (c *client) do(method, path string, body any) (*http.Response, []byte) {
	c.env.t.Helper()
	var rdr io.Reader
	switch b := body.(type) {
	case nil:
	case []byte:
		rdr = bytes.NewReader(b)
	default:
		js, _ := json.Marshal(b)
		rdr = bytes.NewReader(js)
	}
	req, _ := http.NewRequest(method, c.env.srv.URL+path, rdr)
	if c.csrf != "" {
		req.Header.Set(csrfHeader, c.csrf)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		c.env.t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return resp, data
}

func (c *client) mustJSON(method, path string, body any, want int, out any) {
	c.env.t.Helper()
	resp, data := c.do(method, path, body)
	if resp.StatusCode != want {
		c.env.t.Fatalf("%s %s: status %d, want %d: %s", method, path, resp.StatusCode, want, data)
	}
	if out != nil {
		if err := json.Unmarshal(data, out); err != nil {
			c.env.t.Fatalf("decode %s: %v", data, err)
		}
	}
}

func testJPEG(t testing.TB, w, h int, c color.Color) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// ---- fake Google (OAuth + Picker API + media downloads) ----

type fakeGoogle struct {
	t   *testing.T
	srv *httptest.Server

	mu              sync.Mutex
	refreshFails    bool
	pollsUntilSet   int
	polls           int
	deletedSessions []string
	downloads       map[string]int
	userEmail       string
	authHeaders     []string
}

func newFakeGoogle(t *testing.T) *fakeGoogle {
	g := &fakeGoogle{t: t, pollsUntilSet: 1, downloads: map[string]int{}, userEmail: "alice@example.com"}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /token", g.token)
	mux.HandleFunc("GET /userinfo", func(w http.ResponseWriter, r *http.Request) {
		g.mu.Lock()
		email := g.userEmail
		g.mu.Unlock()
		json.NewEncoder(w).Encode(map[string]any{"sub": "g-" + email, "email": email, "email_verified": true, "name": "Test"})
	})
	mux.HandleFunc("POST /v1/sessions", func(w http.ResponseWriter, r *http.Request) {
		g.recordAuth(r)
		json.NewEncoder(w).Encode(map[string]any{"id": "sess-1", "pickerUri": "https://photos.google.com/picker/sess-1",
			"pollingConfig": map[string]string{"pollInterval": "2s", "timeoutIn": "600s"}, "mediaItemsSet": false})
	})
	mux.HandleFunc("GET /v1/sessions/{id}", func(w http.ResponseWriter, r *http.Request) {
		g.recordAuth(r)
		g.mu.Lock()
		g.polls++
		set := g.polls > g.pollsUntilSet
		g.mu.Unlock()
		json.NewEncoder(w).Encode(map[string]any{"id": r.PathValue("id"), "mediaItemsSet": set,
			"pollingConfig": map[string]string{"pollInterval": "2s", "timeoutIn": "590s"}})
	})
	mux.HandleFunc("DELETE /v1/sessions/{id}", func(w http.ResponseWriter, r *http.Request) {
		g.mu.Lock()
		g.deletedSessions = append(g.deletedSessions, r.PathValue("id"))
		g.mu.Unlock()
		w.Write([]byte("{}"))
	})
	mux.HandleFunc("GET /v1/mediaItems", g.mediaItems)
	mux.HandleFunc("GET /media/{name}", g.media)
	g.srv = httptest.NewTLSServer(mux)
	t.Cleanup(g.srv.Close)
	return g
}

func (g *fakeGoogle) recordAuth(r *http.Request) {
	g.mu.Lock()
	g.authHeaders = append(g.authHeaders, r.Header.Get("Authorization"))
	g.mu.Unlock()
}

func (g *fakeGoogle) token(w http.ResponseWriter, r *http.Request) {
	r.ParseForm()
	w.Header().Set("Content-Type", "application/json")
	switch r.Form.Get("grant_type") {
	case "authorization_code":
		if r.Form.Get("code_verifier") == "" {
			http.Error(w, `{"error":"invalid_request"}`, 400)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"access_token": "at-code", "refresh_token": "rt-1", "expires_in": 3600,
			"token_type": "Bearer", "scope": "openid email " + ScopePhotosPicker})
	case "refresh_token":
		g.mu.Lock()
		fails := g.refreshFails
		g.mu.Unlock()
		if fails || r.Form.Get("refresh_token") != "rt-1" {
			w.WriteHeader(400)
			w.Write([]byte(`{"error":"invalid_grant","error_description":"Token has been expired or revoked."}`))
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"access_token": "at-refreshed", "expires_in": 3600, "token_type": "Bearer"})
	default:
		http.Error(w, "bad grant", 400)
	}
}

func (g *fakeGoogle) mediaItems(w http.ResponseWriter, r *http.Request) {
	g.recordAuth(r)
	base := g.srv.URL + "/media/"
	item := func(id, typ string) map[string]any {
		return map[string]any{"id": id, "type": typ, "createTime": "2026-09-01T10:00:00Z",
			"mediaFile": map[string]any{"baseUrl": base + id, "mimeType": "image/jpeg", "filename": id + ".jpg"}}
	}
	if r.URL.Query().Get("sessionId") != "sess-1" {
		http.Error(w, "bad session", 400)
		return
	}
	if r.URL.Query().Get("pageToken") == "" {
		json.NewEncoder(w).Encode(map[string]any{"mediaItems": []any{item("p1", "PHOTO"), item("v1", "VIDEO")}, "nextPageToken": "page2"})
		return
	}
	json.NewEncoder(w).Encode(map[string]any{"mediaItems": []any{item("p2", "PHOTO"), item("broken", "PHOTO"), item("flaky", "PHOTO")}})
}

func (g *fakeGoogle) media(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	g.mu.Lock()
	g.downloads[name]++
	n := g.downloads[name]
	g.mu.Unlock()
	if r.Header.Get("Authorization") != "Bearer at-refreshed" {
		http.Error(w, "unauthorized", 401)
		return
	}
	id, size, ok := strings.Cut(name, "=")
	if !ok || size != "w4096-h4096" {
		http.Error(w, "missing size suffix", 400)
		return
	}
	switch id {
	case "broken":
		http.Error(w, "gone", 404)
	case "flaky":
		if n == 1 {
			http.Error(w, "try again", 503)
			return
		}
		fallthrough
	default:
		c := color.RGBA{uint8(len(id) * 40), 10, 200, 255}
		if id == "p2" {
			c = color.RGBA{10, 200, 10, 255}
		}
		w.Header().Set("Content-Type", "image/jpeg")
		w.Write(testJPEG(g.t, 64, 48, c))
	}
}

// readSSE collects events until the stream ends.
func readSSE(t *testing.T, r io.Reader) []importEvent {
	var out []importEvent
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		line := sc.Text()
		if data, ok := strings.CutPrefix(line, "data: "); ok {
			var ev importEvent
			if err := json.Unmarshal([]byte(data), &ev); err != nil {
				t.Fatalf("bad event %q: %v", data, err)
			}
			out = append(out, ev)
		}
	}
	return out
}
