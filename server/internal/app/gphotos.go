package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"carouselstudio/internal/imaging"
)

// ---- Google Photos Picker API client ----

type pollingConfig struct {
	PollInterval string `json:"pollInterval"`
	TimeoutIn    string `json:"timeoutIn"`
}

type pickerSession struct {
	ID            string        `json:"id"`
	PickerURI     string        `json:"pickerUri"`
	PollingConfig pollingConfig `json:"pollingConfig"`
	ExpireTime    string        `json:"expireTime"`
	MediaItemsSet bool          `json:"mediaItemsSet"`
}

type pickedItem struct {
	ID         string `json:"id"`
	CreateTime string `json:"createTime"`
	Type       string `json:"type"`
	MediaFile  struct {
		BaseURL  string `json:"baseUrl"`
		MimeType string `json:"mimeType"`
		Filename string `json:"filename"`
	} `json:"mediaFile"`
}

type googleAPIError struct {
	Status int
	Body   string
}

func (e *googleAPIError) Error() string {
	return fmt.Sprintf("google api: status %d: %s", e.Status, e.Body)
}

// parseDuration parses protobuf JSON durations such as "5s" or "1799.5s".
func parseDuration(s string, def time.Duration) time.Duration {
	f, err := strconv.ParseFloat(strings.TrimSuffix(s, "s"), 64)
	if err != nil || f <= 0 {
		return def
	}
	return time.Duration(f * float64(time.Second))
}

func (a *App) pickerCall(ctx context.Context, token, method, path string, out any) error {
	req, err := http.NewRequestWithContext(ctx, method, a.cfg.PickerAPIBase+path, nil)
	if err != nil {
		return err
	}
	if method == http.MethodPost {
		req.Body = io.NopCloser(strings.NewReader("{}"))
		req.ContentLength = 2
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := a.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return &googleAPIError{Status: resp.StatusCode, Body: string(body)}
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

// ---- import jobs ----

type importEvent struct {
	Type     string     `json:"type"`
	MediaID  string     `json:"mediaId,omitempty"`
	Filename string     `json:"filename,omitempty"`
	Reason   string     `json:"reason,omitempty"`
	Image    *ImageInfo `json:"image,omitempty"`
	Counts   *counts    `json:"counts,omitempty"`
}

type counts struct {
	Total    int `json:"total"`
	Imported int `json:"imported"`
	Failed   int `json:"failed"`
	Skipped  int `json:"skipped"`
}

type importJob struct {
	id     string
	userID int64

	mu           sync.Mutex
	state        string // picking | importing | done | expired | failed | cancelled
	pollInterval time.Duration
	timeoutAt    time.Time
	lastPoll     time.Time
	counts       counts
	events       []importEvent
	changed      chan struct{}
	finishedAt   time.Time
	cancel       context.CancelFunc
}

func (j *importJob) emit(ev importEvent) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.emitLocked(ev)
}

func (j *importJob) emitLocked(ev importEvent) {
	j.events = append(j.events, ev)
	close(j.changed)
	j.changed = make(chan struct{})
}

func (j *importJob) finished() bool {
	switch j.state {
	case "done", "expired", "failed", "cancelled":
		return true
	}
	return false
}

func (j *importJob) finish(state string, ev importEvent, now time.Time) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.finished() {
		return
	}
	j.state = state
	j.finishedAt = now
	c := j.counts
	ev.Counts = &c
	j.emitLocked(ev)
}

type jobRegistry struct {
	mu   sync.Mutex
	jobs map[string]*importJob
}

func newJobRegistry() *jobRegistry { return &jobRegistry{jobs: map[string]*importJob{}} }

func (r *jobRegistry) add(j *importJob) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.jobs[j.id] = j
}

// get returns the job only if it belongs to uid.
func (r *jobRegistry) get(id string, uid int64) *importJob {
	r.mu.Lock()
	defer r.mu.Unlock()
	j := r.jobs[id]
	if j == nil || j.userID != uid {
		return nil
	}
	return j
}

func (r *jobRegistry) prune(now time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for id, j := range r.jobs {
		j.mu.Lock()
		stale := (j.finished() && now.Sub(j.finishedAt) > 30*time.Minute) || now.Sub(j.timeoutAt) > 2*time.Hour
		j.mu.Unlock()
		if stale {
			delete(r.jobs, id)
		}
	}
}

// ---- handlers ----

func (a *App) writeGoogleError(w http.ResponseWriter, uid int64, err error) {
	switch {
	case errors.Is(err, errNotLinked):
		writeError(w, http.StatusForbidden, "gphotos_not_connected", "Connect Google Photos first")
	case errors.Is(err, errReconnect):
		writeError(w, http.StatusForbidden, "gphotos_reconnect", "Google Photos access expired; reconnect Google Photos")
	default:
		var ge *googleAPIError
		if errors.As(err, &ge) && (ge.Status == http.StatusUnauthorized || ge.Status == http.StatusForbidden) {
			a.markLinkExpired(context.Background(), uid, err)
			writeError(w, http.StatusForbidden, "gphotos_reconnect", "Google rejected the stored authorization; reconnect Google Photos")
			return
		}
		a.log.Error("google photos call failed", "user_id", uid, "err", err)
		writeError(w, http.StatusBadGateway, "google_error", "Google Photos request failed")
	}
}

func (a *App) gphotosStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": a.linkStatus(r.Context(), userFrom(r).ID)})
}

func (a *App) gphotosDisconnect(w http.ResponseWriter, r *http.Request) {
	if _, err := a.db.ExecContext(r.Context(), `DELETE FROM google_links WHERE user_id = ?`, userFrom(r).ID); err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) createPickerSession(w http.ResponseWriter, r *http.Request) {
	u := userFrom(r)
	tok, err := a.googleAccessToken(r.Context(), u.ID)
	if err != nil {
		a.writeGoogleError(w, u.ID, err)
		return
	}
	var s pickerSession
	if err := a.pickerCall(r.Context(), tok, http.MethodPost, "/sessions", &s); err != nil {
		a.writeGoogleError(w, u.ID, err)
		return
	}
	interval := max(parseDuration(s.PollingConfig.PollInterval, 5*time.Second), time.Second)
	timeout := parseDuration(s.PollingConfig.TimeoutIn, 30*time.Minute)
	j := &importJob{id: s.ID, userID: u.ID, state: "picking", pollInterval: interval,
		timeoutAt: a.now().Add(timeout), changed: make(chan struct{})}
	a.jobs.add(j)
	a.log.Info("picker session created", "user_id", u.ID, "session", s.ID)
	writeJSON(w, http.StatusCreated, map[string]any{
		"sessionId":      s.ID,
		"pickerUri":      s.PickerURI,
		"pollingConfig":  s.PollingConfig,
		"pollIntervalMs": interval.Milliseconds(),
		"timeoutMs":      timeout.Milliseconds(),
	})
}

func (a *App) jobStatus(j *importJob) map[string]any {
	j.mu.Lock()
	defer j.mu.Unlock()
	return map[string]any{
		"state":          j.state,
		"mediaItemsSet":  j.state != "picking",
		"pollIntervalMs": j.pollInterval.Milliseconds(),
		"counts":         j.counts,
	}
}

// pollPickerSession checks sessions.get (no more often than pollInterval) and
// starts the server-side import once the user has finished picking.
func (a *App) pollPickerSession(w http.ResponseWriter, r *http.Request) {
	u := userFrom(r)
	j := a.jobs.get(r.PathValue("id"), u.ID)
	if j == nil {
		writeError(w, http.StatusNotFound, "not_found", "no such picker session")
		return
	}
	now := a.now()
	j.mu.Lock()
	if j.state != "picking" || now.Sub(j.lastPoll) < j.pollInterval {
		j.mu.Unlock()
		writeJSON(w, http.StatusOK, a.jobStatus(j))
		return
	}
	if now.After(j.timeoutAt) {
		j.mu.Unlock()
		j.finish("expired", importEvent{Type: "error", Reason: "The picker session timed out. Start a new import."}, now)
		go a.deletePickerSession(j)
		writeJSON(w, http.StatusOK, a.jobStatus(j))
		return
	}
	j.lastPoll = now
	j.mu.Unlock()

	tok, err := a.googleAccessToken(r.Context(), u.ID)
	if err != nil {
		a.writeGoogleError(w, u.ID, err)
		return
	}
	var s pickerSession
	if err := a.pickerCall(r.Context(), tok, http.MethodGet, "/sessions/"+url.PathEscape(j.id), &s); err != nil {
		a.writeGoogleError(w, u.ID, err)
		return
	}
	j.mu.Lock()
	if s.PollingConfig.PollInterval != "" {
		j.pollInterval = max(parseDuration(s.PollingConfig.PollInterval, j.pollInterval), time.Second)
	}
	if s.PollingConfig.TimeoutIn != "" {
		j.timeoutAt = now.Add(parseDuration(s.PollingConfig.TimeoutIn, time.Until(j.timeoutAt)))
	}
	start := s.MediaItemsSet && j.state == "picking"
	if start {
		j.state = "importing"
	}
	j.mu.Unlock()
	if start {
		ctx, cancel := context.WithTimeout(a.ctx, time.Hour)
		j.mu.Lock()
		j.cancel = cancel
		j.mu.Unlock()
		go func() {
			defer cancel()
			a.runImport(ctx, j)
		}()
	}
	writeJSON(w, http.StatusOK, a.jobStatus(j))
}

func (a *App) cancelPickerSession(w http.ResponseWriter, r *http.Request) {
	j := a.jobs.get(r.PathValue("id"), userFrom(r).ID)
	if j == nil {
		writeError(w, http.StatusNotFound, "not_found", "no such picker session")
		return
	}
	j.mu.Lock()
	if j.cancel != nil {
		j.cancel()
	}
	j.mu.Unlock()
	j.finish("cancelled", importEvent{Type: "error", Reason: "Import cancelled."}, a.now())
	go a.deletePickerSession(j)
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) deletePickerSession(j *importJob) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(a.ctx), 30*time.Second)
	defer cancel()
	tok, err := a.googleAccessToken(ctx, j.userID)
	if err == nil {
		err = a.pickerCall(ctx, tok, http.MethodDelete, "/sessions/"+url.PathEscape(j.id), nil)
	}
	if err != nil {
		a.log.Warn("delete picker session failed", "session", j.id, "err", err)
	}
}

const importConcurrency = 4

func (a *App) runImport(ctx context.Context, j *importJob) {
	log := a.log.With("user_id", j.userID, "session", j.id)
	defer a.deletePickerSession(j)

	fatal := func(err error) {
		reason := "Import failed: " + err.Error()
		if errors.Is(err, errReconnect) || errors.Is(err, errNotLinked) {
			reason = "gphotos_reconnect"
		}
		log.Error("import failed", "err", err)
		j.finish("failed", importEvent{Type: "error", Reason: reason}, a.now())
	}

	// 1. List every picked item.
	var items []pickedItem
	pageToken := ""
	for {
		tok, err := a.googleAccessToken(ctx, j.userID)
		if err != nil {
			fatal(err)
			return
		}
		q := url.Values{"sessionId": {j.id}, "pageSize": {"100"}}
		if pageToken != "" {
			q.Set("pageToken", pageToken)
		}
		var page struct {
			MediaItems    []pickedItem `json:"mediaItems"`
			NextPageToken string       `json:"nextPageToken"`
		}
		if err := a.pickerCall(ctx, tok, http.MethodGet, "/mediaItems?"+q.Encode(), &page); err != nil {
			var ge *googleAPIError
			if errors.As(err, &ge) && ge.Status == http.StatusUnauthorized {
				a.markLinkExpired(ctx, j.userID, err)
				err = errReconnect
			}
			fatal(err)
			return
		}
		items = append(items, page.MediaItems...)
		if page.NextPageToken == "" {
			break
		}
		pageToken = page.NextPageToken
	}

	j.mu.Lock()
	j.counts.Total = len(items)
	j.emitLocked(importEvent{Type: "progress", Counts: &counts{Total: len(items)}})
	j.mu.Unlock()

	// 2. Download, normalize and store photos concurrently.
	sem := make(chan struct{}, importConcurrency)
	var wg sync.WaitGroup
	for _, it := range items {
		if it.Type != "PHOTO" {
			j.mu.Lock()
			j.counts.Skipped++
			c := j.counts
			j.emitLocked(importEvent{Type: "skipped", MediaID: it.ID, Filename: it.MediaFile.Filename, Reason: "Videos are not supported yet", Counts: &c})
			j.mu.Unlock()
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(it pickedItem) {
			defer wg.Done()
			defer func() { <-sem }()
			info, err := a.importItem(ctx, j.userID, it)
			j.mu.Lock()
			defer j.mu.Unlock()
			if err != nil {
				j.counts.Failed++
				c := j.counts
				log.Warn("import item failed", "media_id", it.ID, "err", err)
				j.emitLocked(importEvent{Type: "item_failed", MediaID: it.ID, Filename: it.MediaFile.Filename, Reason: friendlyReason(err), Counts: &c})
				return
			}
			j.counts.Imported++
			c := j.counts
			j.emitLocked(importEvent{Type: "item", MediaID: it.ID, Filename: it.MediaFile.Filename, Image: info, Counts: &c})
		}(it)
	}
	wg.Wait()
	if ctx.Err() != nil {
		j.finish("cancelled", importEvent{Type: "error", Reason: "Import cancelled."}, a.now())
		return
	}
	log.Info("import finished", "total", j.counts.Total, "imported", j.counts.Imported, "failed", j.counts.Failed, "skipped", j.counts.Skipped)
	j.finish("done", importEvent{Type: "done"}, a.now())
}

func friendlyReason(err error) string {
	switch {
	case errors.Is(err, errQuota):
		return "Storage quota exceeded"
	case errors.Is(err, errReconnect):
		return "Google Photos access expired; reconnect Google Photos"
	case errors.Is(err, imaging.ErrUnsupported), errors.Is(err, imaging.ErrHEIC):
		return "Unsupported image format"
	case errors.Is(err, imaging.ErrTooLarge):
		return "Image is too large"
	}
	var ge *googleAPIError
	if errors.As(err, &ge) {
		return fmt.Sprintf("Download failed (HTTP %d)", ge.Status)
	}
	return "Download failed: " + err.Error()
}

const maxDownloadBytes = 80 << 20

func (a *App) importItem(ctx context.Context, uid int64, it pickedItem) (*ImageInfo, error) {
	if it.MediaFile.BaseURL == "" {
		return nil, errors.New("missing baseUrl")
	}
	// baseUrls expire after 60 minutes; they're used immediately and never stored.
	src := it.MediaFile.BaseURL + "=w4096-h4096"
	var data []byte
	var lastErr error
	for attempt := 0; attempt < 4; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(time.Duration(1<<attempt) * 250 * time.Millisecond):
			}
		}
		tok, err := a.googleAccessToken(ctx, uid)
		if err != nil {
			return nil, err
		}
		data, lastErr = a.download(ctx, src, tok)
		if lastErr == nil {
			break
		}
		var ge *googleAPIError
		if errors.As(lastErr, &ge) && ge.Status != http.StatusTooManyRequests && ge.Status < 500 {
			return nil, lastErr // not retryable
		}
	}
	if lastErr != nil {
		return nil, lastErr
	}
	res, err := imaging.Normalize(data)
	if err != nil {
		return nil, err
	}
	return a.storeImage(ctx, uid, res, imageMeta{source: "gphotos", gphotosID: it.ID, filename: it.MediaFile.Filename, takenAt: it.CreateTime})
}

func (a *App) download(ctx context.Context, src, token string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, src, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := a.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, &googleAPIError{Status: resp.StatusCode, Body: string(body)}
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxDownloadBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxDownloadBytes {
		return nil, imaging.ErrTooLarge
	}
	return data, nil
}

// pickerEvents streams import progress as Server-Sent Events.
func (a *App) pickerEvents(w http.ResponseWriter, r *http.Request) {
	j := a.jobs.get(r.PathValue("id"), userFrom(r).ID)
	if j == nil {
		writeError(w, http.StatusNotFound, "not_found", "no such picker session")
		return
	}
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Time{})
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, "retry: 3000\n\n")
	_ = rc.Flush()

	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	idx := 0
	for {
		j.mu.Lock()
		pending := append([]importEvent(nil), j.events[idx:]...)
		idx = len(j.events)
		changed := j.changed
		done := j.finished()
		j.mu.Unlock()
		for _, ev := range pending {
			b, _ := json.Marshal(ev)
			if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, b); err != nil {
				return
			}
		}
		if err := rc.Flush(); err != nil {
			return
		}
		if done {
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-a.ctx.Done():
			return
		case <-changed:
		case <-heartbeat.C:
			if _, err := io.WriteString(w, ": ping\n\n"); err != nil {
				return
			}
		}
	}
}
