package app

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"golang.org/x/oauth2"
)

func linkPhotos(t *testing.T, e *testEnv, uid int64) {
	t.Helper()
	// Access token already expired, so the first API call forces a refresh.
	tok := &oauth2.Token{AccessToken: "stale", RefreshToken: "rt-1", Expiry: time.Unix(0, 0)}
	if err := e.app.saveLink(context.Background(), uid, tok, ScopePhotosPicker); err != nil {
		t.Fatal(err)
	}
}

func TestPickerImportFlow(t *testing.T) {
	e := newTestEnv(t)
	alice := e.signIn("alice@example.com")

	// Not connected yet.
	resp, body := alice.do("POST", "/api/gphotos/sessions", nil)
	if resp.StatusCode != http.StatusForbidden || !strings.Contains(string(body), "gphotos_not_connected") {
		t.Fatalf("unlinked: %d %s", resp.StatusCode, body)
	}
	linkPhotos(t, e, alice.uid)

	var sess struct {
		SessionID      string `json:"sessionId"`
		PickerURI      string `json:"pickerUri"`
		PollIntervalMs int64  `json:"pollIntervalMs"`
	}
	alice.mustJSON("POST", "/api/gphotos/sessions", nil, 201, &sess)
	if sess.SessionID != "sess-1" || !strings.HasPrefix(sess.PickerURI, "https://photos.google.com/") || sess.PollIntervalMs != 2000 {
		t.Fatalf("session %+v", sess)
	}

	// Another user can't see or stream this session.
	bob := e.signIn("bob@example.com")
	if resp, _ := bob.do("GET", "/api/gphotos/sessions/sess-1", nil); resp.StatusCode != 404 {
		t.Fatalf("bob poll %d", resp.StatusCode)
	}
	if resp, _ := bob.do("GET", "/api/gphotos/sessions/sess-1/events", nil); resp.StatusCode != 404 {
		t.Fatalf("bob events %d", resp.StatusCode)
	}

	var st struct {
		State         string `json:"state"`
		MediaItemsSet bool   `json:"mediaItemsSet"`
	}
	alice.mustJSON("GET", "/api/gphotos/sessions/sess-1", nil, 200, &st)
	if st.State != "picking" || st.MediaItemsSet {
		t.Fatalf("first poll %+v", st)
	}
	// Polling faster than pollInterval doesn't hit Google.
	alice.mustJSON("GET", "/api/gphotos/sessions/sess-1", nil, 200, &st)
	e.google.mu.Lock()
	polls := e.google.polls
	e.google.mu.Unlock()
	if polls != 1 {
		t.Fatalf("google polled %d times, want 1", polls)
	}
	e.clock.Advance(2 * time.Second)
	alice.mustJSON("GET", "/api/gphotos/sessions/sess-1", nil, 200, &st)
	if !st.MediaItemsSet || st.State != "importing" {
		t.Fatalf("after pick %+v", st)
	}

	// Stream progress until done.
	req, _ := http.NewRequest("GET", e.srv.URL+"/api/gphotos/sessions/sess-1/events", nil)
	stream, err := alice.http.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if ct := stream.Header.Get("Content-Type"); ct != "text/event-stream" {
		t.Fatalf("content type %q", ct)
	}
	events := readSSE(t, stream.Body)
	stream.Body.Close()

	var imported, failed, skipped int
	var last importEvent
	for _, ev := range events {
		switch ev.Type {
		case "item":
			imported++
			if ev.Image == nil || ev.Image.Source != "gphotos" {
				t.Errorf("item event without image: %+v", ev)
			}
		case "item_failed":
			failed++
			if ev.MediaID != "broken" || !strings.Contains(ev.Reason, "404") {
				t.Errorf("failure event %+v", ev)
			}
		case "skipped":
			skipped++
			if ev.MediaID != "v1" {
				t.Errorf("skipped %+v", ev)
			}
		}
		last = ev
	}
	if imported != 3 || failed != 1 || skipped != 1 {
		t.Fatalf("imported=%d failed=%d skipped=%d events=%+v", imported, failed, skipped, events)
	}
	if last.Type != "done" || last.Counts == nil || *last.Counts != (counts{Total: 5, Imported: 3, Failed: 1, Skipped: 1}) {
		t.Fatalf("last event %+v", last)
	}
	e.google.mu.Lock()
	if e.google.downloads["flaky=w4096-h4096"] != 2 {
		t.Errorf("flaky downloads = %d, want 2 (one retry)", e.google.downloads["flaky=w4096-h4096"])
	}
	for _, h := range e.google.authHeaders {
		if h != "Bearer at-refreshed" {
			t.Errorf("picker call with auth %q", h)
		}
	}
	e.google.mu.Unlock()

	// The picker session is deleted afterwards.
	deadline := time.Now().Add(3 * time.Second)
	for {
		e.google.mu.Lock()
		deleted := len(e.google.deletedSessions) == 1 && e.google.deletedSessions[0] == "sess-1"
		e.google.mu.Unlock()
		if deleted {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("picker session not deleted")
		}
		time.Sleep(20 * time.Millisecond)
	}

	var imgs []ImageInfo
	alice.mustJSON("GET", "/api/images", nil, 200, &imgs)
	if len(imgs) != 3 {
		t.Fatalf("images = %d", len(imgs))
	}
	for _, im := range imgs {
		if im.Source != "gphotos" || im.GPhotosID == "" || im.TakenAt == "" || im.Filename == "" {
			t.Errorf("image metadata %+v", im)
		}
	}
	// baseUrls are never persisted.
	var n int
	e.app.db.QueryRow(`SELECT COUNT(*) FROM images WHERE gphotos_id LIKE '%http%' OR filename LIKE '%http%' OR taken_at LIKE '%http%'`).Scan(&n)
	if n != 0 {
		t.Fatal("baseUrl persisted")
	}
	// Late subscribers replay the full history and terminate.
	resp, body = alice.do("GET", "/api/gphotos/sessions/sess-1/events", nil)
	if resp.StatusCode != 200 || !strings.Contains(string(body), "event: done") {
		t.Fatalf("replay %d %s", resp.StatusCode, body)
	}
}

func TestPickerRefreshFailureMarksExpired(t *testing.T) {
	e := newTestEnv(t)
	alice := e.signIn("alice@example.com")
	linkPhotos(t, e, alice.uid)
	e.google.mu.Lock()
	e.google.refreshFails = true
	e.google.mu.Unlock()

	resp, body := alice.do("POST", "/api/gphotos/sessions", nil)
	if resp.StatusCode != http.StatusForbidden || !strings.Contains(string(body), "gphotos_reconnect") {
		t.Fatalf("revoked refresh: %d %s", resp.StatusCode, body)
	}
	var st struct{ Status string }
	alice.mustJSON("GET", "/api/gphotos/status", nil, 200, &st)
	if st.Status != "expired" {
		t.Fatalf("status %q", st.Status)
	}
	// Reconnecting (new consent) restores the link.
	linkPhotos(t, e, alice.uid)
	alice.mustJSON("GET", "/api/gphotos/status", nil, 200, &st)
	if st.Status != "active" {
		t.Fatalf("status after relink %q", st.Status)
	}
}

func TestPickerCancel(t *testing.T) {
	e := newTestEnv(t)
	alice := e.signIn("alice@example.com")
	linkPhotos(t, e, alice.uid)
	alice.mustJSON("POST", "/api/gphotos/sessions", nil, 201, nil)
	alice.mustJSON("DELETE", "/api/gphotos/sessions/sess-1", nil, 204, nil)
	resp, err := alice.http.Get(e.srv.URL + "/api/gphotos/sessions/sess-1/events")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if !strings.Contains(string(b), "Import cancelled") {
		t.Fatalf("events %s", b)
	}
}
