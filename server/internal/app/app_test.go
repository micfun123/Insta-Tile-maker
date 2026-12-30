package app

import (
	"encoding/json"
	"image/color"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"carouselstudio/internal/config"
)

func TestHealthz(t *testing.T) {
	e := newTestEnv(t)
	resp, _ := e.anon().do("GET", "/healthz", nil)
	if resp.StatusCode != 200 {
		t.Fatalf("status %d", resp.StatusCode)
	}
	if resp.Header.Get("Content-Security-Policy") == "" {
		t.Fatal("missing CSP")
	}
}

func TestAuthMiddleware(t *testing.T) {
	e := newTestEnv(t)
	anon := e.anon()
	for _, p := range []string{"/api/me", "/api/projects", "/api/images", "/api/templates", "/api/gphotos/status"} {
		if resp, _ := anon.do("GET", p, nil); resp.StatusCode != http.StatusUnauthorized {
			t.Errorf("GET %s anon: %d", p, resp.StatusCode)
		}
	}
	// A forged session cookie is rejected.
	u, _ := url.Parse(e.srv.URL)
	anon.http.Jar.SetCookies(u, []*http.Cookie{{Name: sessionCookie, Value: "forged"}})
	if resp, _ := anon.do("GET", "/api/me", nil); resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("forged session: %d", resp.StatusCode)
	}

	alice := e.signIn("alice@example.com")
	var me struct {
		User    User             `json:"user"`
		GPhotos string           `json:"gphotos"`
		Storage map[string]int64 `json:"storage"`
	}
	alice.mustJSON("GET", "/api/me", nil, 200, &me)
	if me.User.Email != "alice@example.com" || me.GPhotos != "none" || me.Storage["quota"] != 1<<30 {
		t.Fatalf("me = %+v", me)
	}

	// Expired session.
	e.clock.Advance(31 * 24 * time.Hour)
	if resp, _ := alice.do("GET", "/api/me", nil); resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("expired session: %d", resp.StatusCode)
	}
}

func TestCSRF(t *testing.T) {
	e := newTestEnv(t)
	alice := e.signIn("alice@example.com")
	doc := map[string]any{"name": "p", "doc": map[string]any{"slideCount": 1}}

	token := alice.csrf
	alice.csrf = ""
	if resp, _ := alice.do("POST", "/api/projects", doc); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("no token: %d", resp.StatusCode)
	}
	alice.csrf = "wrong"
	if resp, _ := alice.do("POST", "/api/projects", doc); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("wrong token: %d", resp.StatusCode)
	}
	// Another user's valid token doesn't work with this session.
	bob := e.signIn("bob@example.com")
	alice.csrf = bob.csrf
	if resp, _ := alice.do("POST", "/api/projects", doc); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-session token: %d", resp.StatusCode)
	}
	alice.csrf = token
	alice.mustJSON("POST", "/api/projects", doc, http.StatusCreated, nil)
}

func TestAllowlist(t *testing.T) {
	e := newTestEnv(t, func(c *config.Config) { c.AllowedEmails = config.ParseEmails("bob@example.com") })
	alice := e.signIn("alice@example.com")
	if resp, _ := alice.do("GET", "/api/me", nil); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("non-allowlisted session: %d", resp.StatusCode)
	}
	e.signIn("bob@example.com").mustJSON("GET", "/api/me", nil, 200, nil)
}

func TestLoginFlow(t *testing.T) {
	e := newTestEnv(t)
	c := e.anon()
	resp, _ := c.do("GET", "/auth/google/login?return=/p/123", nil)
	if resp.StatusCode != http.StatusFound {
		t.Fatalf("login: %d", resp.StatusCode)
	}
	loc, _ := url.Parse(resp.Header.Get("Location"))
	q := loc.Query()
	if q.Get("code_challenge") == "" || !strings.Contains(q.Get("scope"), "openid") {
		t.Fatalf("auth url %s", loc)
	}
	// Tampered state is rejected.
	resp, _ = c.do("GET", "/auth/google/callback?code=x&state=nope", nil)
	if !strings.Contains(resp.Header.Get("Location"), "auth_error=state") {
		t.Fatalf("bad state redirect: %s", resp.Header.Get("Location"))
	}
	resp, _ = c.do("GET", "/auth/google/login?return=/p/123", nil)
	loc, _ = url.Parse(resp.Header.Get("Location"))
	resp, _ = c.do("GET", "/auth/google/callback?code=good&state="+loc.Query().Get("state"), nil)
	if resp.Header.Get("Location") != "/p/123" {
		t.Fatalf("callback redirect %q", resp.Header.Get("Location"))
	}
	for _, ck := range resp.Cookies() {
		if ck.Name == sessionCookie && (!ck.HttpOnly || !ck.Secure || ck.SameSite != http.SameSiteLaxMode || ck.MaxAge != int(sessionTTL.Seconds())) {
			t.Fatalf("session cookie flags: %+v", ck)
		}
		if ck.Name == csrfCookie {
			c.csrf = ck.Value
		}
	}
	var me struct{ User User }
	c.mustJSON("GET", "/api/me", nil, 200, &me)
	if me.User.Email != "alice@example.com" {
		t.Fatalf("me %+v", me)
	}

	// Incremental Photos consent.
	resp, _ = c.do("GET", "/auth/google/photos?return=/p/123", nil)
	loc, _ = url.Parse(resp.Header.Get("Location"))
	q = loc.Query()
	if q.Get("scope") != ScopePhotosPicker || q.Get("access_type") != "offline" || q.Get("include_granted_scopes") != "true" {
		t.Fatalf("photos auth url %s", loc)
	}
	resp, _ = c.do("GET", "/auth/google/callback?code=good&state="+q.Get("state"), nil)
	if resp.Header.Get("Location") != "/p/123?gphotos=connected" {
		t.Fatalf("photos redirect %q", resp.Header.Get("Location"))
	}
	var rt []byte
	if err := e.app.db.QueryRow(`SELECT refresh_token_enc FROM google_links`).Scan(&rt); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(rt), "rt-1") {
		t.Fatal("refresh token stored in plaintext")
	}
	if pt, err := e.app.decrypt(rt); err != nil || pt != "rt-1" {
		t.Fatalf("decrypt = %q, %v", pt, err)
	}
}

func TestLoginRejectsNonAllowlisted(t *testing.T) {
	e := newTestEnv(t, func(c *config.Config) { c.AllowedEmails = config.ParseEmails("bob@example.com") })
	c := e.anon()
	resp, _ := c.do("GET", "/auth/google/login", nil)
	loc, _ := url.Parse(resp.Header.Get("Location"))
	resp, _ = c.do("GET", "/auth/google/callback?code=good&state="+loc.Query().Get("state"), nil)
	if !strings.Contains(resp.Header.Get("Location"), "auth_error=not_allowed") {
		t.Fatalf("redirect %q", resp.Header.Get("Location"))
	}
}

func TestProjectConflict(t *testing.T) {
	e := newTestEnv(t)
	alice := e.signIn("alice@example.com")
	var p Project
	alice.mustJSON("POST", "/api/projects", map[string]any{"name": "Trip", "doc": map[string]any{"slideCount": 3}}, 201, &p)
	if p.Version != 1 {
		t.Fatalf("version %d", p.Version)
	}
	var p2 Project
	alice.mustJSON("PUT", "/api/projects/"+p.ID, map[string]any{"doc": map[string]any{"slideCount": 4}, "version": 1}, 200, &p2)
	if p2.Version != 2 {
		t.Fatalf("version after update %d", p2.Version)
	}
	// A second tab still holding version 1 gets a 409 with the current document.
	resp, body := alice.do("PUT", "/api/projects/"+p.ID, map[string]any{"doc": map[string]any{"slideCount": 9}, "version": 1})
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("stale update: %d %s", resp.StatusCode, body)
	}
	var conflict struct {
		Error   string  `json:"error"`
		Current Project `json:"current"`
	}
	json.Unmarshal(body, &conflict)
	if conflict.Error != "version_conflict" || conflict.Current.Version != 2 || !strings.Contains(string(conflict.Current.Doc), `"slideCount":4`) {
		t.Fatalf("conflict body %s", body)
	}
	// Overwrite: resend with the server's version.
	alice.mustJSON("PUT", "/api/projects/"+p.ID, map[string]any{"doc": map[string]any{"slideCount": 9}, "version": 2}, 200, &p2)
	if p2.Version != 3 {
		t.Fatalf("overwrite version %d", p2.Version)
	}
}

func TestCrossUserAccess(t *testing.T) {
	e := newTestEnv(t)
	alice := e.signIn("alice@example.com")
	bob := e.signIn("bob@example.com")

	var p Project
	alice.mustJSON("POST", "/api/projects", map[string]any{"name": "A", "doc": map[string]any{}}, 201, &p)
	var img ImageInfo
	alice.mustJSON("POST", "/api/images", testJPEG(t, 32, 32, color.White), 201, &img)
	var tpl Template
	alice.mustJSON("POST", "/api/templates", map[string]any{"name": "T", "doc": map[string]any{}}, 201, &tpl)

	checks := []struct {
		method, path string
		body         any
	}{
		{"GET", "/api/projects/" + p.ID, nil},
		{"PUT", "/api/projects/" + p.ID, map[string]any{"doc": map[string]any{}, "version": 1}},
		{"DELETE", "/api/projects/" + p.ID, nil},
		{"GET", "/api/images/" + img.Hash, nil},
		{"GET", "/api/images/" + img.Hash + "/thumb", nil},
		{"DELETE", "/api/images/" + img.Hash, nil},
		{"GET", "/api/templates/" + tpl.ID, nil},
		{"PUT", "/api/templates/" + tpl.ID, map[string]any{"name": "x", "version": 1}},
		{"DELETE", "/api/templates/" + tpl.ID, nil},
		{"POST", "/api/templates/" + tpl.ID + "/share", nil},
		{"DELETE", "/api/templates/" + tpl.ID + "/share", nil},
		{"GET", "/api/templates/" + tpl.ID + "/thumb", nil},
	}
	for _, c := range checks {
		if resp, body := bob.do(c.method, c.path, c.body); resp.StatusCode != http.StatusNotFound {
			t.Errorf("bob %s %s = %d %s", c.method, c.path, resp.StatusCode, body)
		}
	}
	var list []Project
	bob.mustJSON("GET", "/api/projects", nil, 200, &list)
	if len(list) != 0 {
		t.Fatalf("bob sees %d projects", len(list))
	}
	var imgs []ImageInfo
	bob.mustJSON("GET", "/api/images", nil, 200, &imgs)
	if len(imgs) != 0 {
		t.Fatalf("bob sees %d images", len(imgs))
	}
	// Alice still has everything.
	alice.mustJSON("GET", "/api/projects/"+p.ID, nil, 200, nil)
	resp, _ := alice.do("GET", "/api/images/"+img.Hash, nil)
	if resp.StatusCode != 200 || resp.Header.Get("Cache-Control") != "private, max-age=31536000, immutable" {
		t.Fatalf("alice image: %d %q", resp.StatusCode, resp.Header.Get("Cache-Control"))
	}

	// Bob uploading the same bytes gets his own ownership row; deleting his
	// copy must not remove Alice's.
	bob.mustJSON("POST", "/api/images", testJPEG(t, 32, 32, color.White), 201, nil)
	if resp, _ := bob.do("DELETE", "/api/images/"+img.Hash, nil); resp.StatusCode != 204 {
		t.Fatalf("bob delete own copy: %d", resp.StatusCode)
	}
	if resp, _ := alice.do("GET", "/api/images/"+img.Hash, nil); resp.StatusCode != 200 {
		t.Fatalf("alice image after bob delete: %d", resp.StatusCode)
	}
}

func TestTemplatesBuiltinAndShare(t *testing.T) {
	e := newTestEnv(t)
	alice := e.signIn("alice@example.com")
	bob := e.signIn("bob@example.com")

	var list []Template
	alice.mustJSON("GET", "/api/templates", nil, 200, &list)
	if len(list) != len(builtinTemplates()) {
		t.Fatalf("builtins = %d", len(list))
	}
	if resp, _ := alice.do("DELETE", "/api/templates/"+list[0].ID, nil); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("delete builtin: %d", resp.StatusCode)
	}

	thumb := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
	var tpl Template
	alice.mustJSON("POST", "/api/templates", map[string]any{"name": "Mine", "doc": map[string]any{"slideCount": 2}, "thumb": thumb}, 201, &tpl)
	var share struct{ ShareID, URL string }
	alice.mustJSON("POST", "/api/templates/"+tpl.ID+"/share", nil, 200, &share)
	if share.URL != "https://carousel.test/t/"+share.ShareID {
		t.Fatalf("share url %q", share.URL)
	}
	// Public preview needs no session.
	e.anon().mustJSON("GET", "/api/shared/"+share.ShareID, nil, 200, nil)
	if resp, _ := e.anon().do("GET", "/api/shared/"+share.ShareID+"/thumb", nil); resp.StatusCode != 200 {
		t.Fatalf("public thumb %d", resp.StatusCode)
	}
	// Import requires sign-in.
	if resp, _ := e.anon().do("POST", "/api/shared/"+share.ShareID+"/import", nil); resp.StatusCode != http.StatusForbidden && resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anon import %d", resp.StatusCode)
	}
	var imported Template
	bob.mustJSON("POST", "/api/shared/"+share.ShareID+"/import", nil, 201, &imported)
	if imported.ID == tpl.ID || imported.ShareID != nil || !imported.HasThumb {
		t.Fatalf("imported %+v", imported)
	}
	// Revoke.
	alice.mustJSON("DELETE", "/api/templates/"+tpl.ID+"/share", nil, 204, nil)
	if resp, _ := e.anon().do("GET", "/api/shared/"+share.ShareID, nil); resp.StatusCode != 404 {
		t.Fatalf("revoked share %d", resp.StatusCode)
	}
	// Template optimistic concurrency.
	alice.mustJSON("PUT", "/api/templates/"+tpl.ID, map[string]any{"name": "Renamed", "version": 1}, 200, nil)
	if resp, _ := alice.do("PUT", "/api/templates/"+tpl.ID, map[string]any{"name": "Again", "version": 1}); resp.StatusCode != 409 {
		t.Fatalf("stale template update %d", resp.StatusCode)
	}
}

func TestUploadValidation(t *testing.T) {
	e := newTestEnv(t, func(c *config.Config) { c.QuotaBytes = 2000 })
	alice := e.signIn("alice@example.com")
	resp, body := alice.do("POST", "/api/images", []byte("not an image"))
	if resp.StatusCode != http.StatusUnsupportedMediaType {
		t.Fatalf("garbage upload %d %s", resp.StatusCode, body)
	}
	resp, body = alice.do("POST", "/api/images", []byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00"))
	if resp.StatusCode != http.StatusUnsupportedMediaType || !strings.Contains(string(body), "heic_client_side") {
		t.Fatalf("heic upload %d %s", resp.StatusCode, body)
	}
	resp, body = alice.do("POST", "/api/images", testJPEG(t, 400, 400, color.RGBA{1, 2, 3, 255}))
	if resp.StatusCode != http.StatusRequestEntityTooLarge || !strings.Contains(string(body), "quota_exceeded") {
		t.Fatalf("over quota %d %s", resp.StatusCode, body)
	}
}

func TestRateLimitAuth(t *testing.T) {
	e := newTestEnv(t)
	c := e.anon()
	got429 := false
	for i := 0; i < 30; i++ {
		resp, _ := c.do("GET", "/auth/google/login", nil)
		if resp.StatusCode == http.StatusTooManyRequests {
			got429 = true
			break
		}
	}
	if !got429 {
		t.Fatal("auth endpoint never rate limited")
	}
}
