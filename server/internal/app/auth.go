package app

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"golang.org/x/oauth2"
)

type oauthState struct {
	State    string `json:"s"`
	Verifier string `json:"v"`
	Purpose  string `json:"p"` // "login" | "photos"
	UserID   int64  `json:"u,omitempty"`
	ReturnTo string `json:"r"`
	Exp      int64  `json:"e"`
}

func (a *App) setCookie(w http.ResponseWriter, name, value string, maxAge time.Duration, httpOnly bool) {
	http.SetCookie(w, &http.Cookie{
		Name: name, Value: value, Path: "/", MaxAge: int(maxAge.Seconds()),
		HttpOnly: httpOnly, Secure: true, SameSite: http.SameSiteLaxMode,
	})
}

func (a *App) clearCookie(w http.ResponseWriter, name string, httpOnly bool) {
	http.SetCookie(w, &http.Cookie{Name: name, Value: "", Path: "/", MaxAge: -1, HttpOnly: httpOnly, Secure: true, SameSite: http.SameSiteLaxMode})
}

// safeReturn only allows local absolute paths.
func safeReturn(p string) string {
	if p == "" || !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.HasPrefix(p, "/\\") {
		return "/"
	}
	return p
}

func (a *App) startOAuth(w http.ResponseWriter, r *http.Request, cfg *oauth2.Config, st oauthState, opts ...oauth2.AuthCodeOption) {
	st.State = randomID(16)
	st.Verifier = oauth2.GenerateVerifier()
	st.Exp = a.now().Add(10 * time.Minute).Unix()
	st.ReturnTo = safeReturn(r.URL.Query().Get("return"))
	raw, _ := json.Marshal(st)
	payload := base64.RawURLEncoding.EncodeToString(raw)
	a.setCookie(w, oauthCookie, payload+"."+a.sign("oauth", payload), 10*time.Minute, true)
	opts = append(opts, oauth2.S256ChallengeOption(st.Verifier))
	http.Redirect(w, r, cfg.AuthCodeURL(st.State, opts...), http.StatusFound)
}

func (a *App) readOAuthState(r *http.Request) (*oauthState, error) {
	c, err := r.Cookie(oauthCookie)
	if err != nil {
		return nil, errors.New("missing oauth state cookie")
	}
	payload, sig, ok := strings.Cut(c.Value, ".")
	if !ok || sig != a.sign("oauth", payload) {
		return nil, errors.New("bad oauth state signature")
	}
	raw, err := base64.RawURLEncoding.DecodeString(payload)
	if err != nil {
		return nil, err
	}
	var st oauthState
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, err
	}
	if a.now().Unix() > st.Exp {
		return nil, errors.New("oauth state expired")
	}
	if r.URL.Query().Get("state") != st.State {
		return nil, errors.New("oauth state mismatch")
	}
	return &st, nil
}

func (a *App) authLogin(w http.ResponseWriter, r *http.Request) {
	if a.cfg.AppPassword != "" {
		// Password mode: Google sign-in is off; the SPA shows the password form at the return path.
		http.Redirect(w, r, safeReturn(r.URL.Query().Get("return")), http.StatusFound)
		return
	}
	a.startOAuth(w, r, a.loginOAuth, oauthState{Purpose: "login"}, oauth2.SetAuthURLParam("prompt", "select_account"))
}

// authPhotos starts the incremental consent for the Photos Picker scope.
func (a *App) authPhotos(w http.ResponseWriter, r *http.Request) {
	if !a.cfg.GoogleEnabled() {
		// shortcut: plain-text error page, upgrade to a UI state if Photos import is ever optional for many users.
		http.Error(w, "Google Photos import needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to be set.", http.StatusServiceUnavailable)
		return
	}
	u := userFrom(r)
	opts := []oauth2.AuthCodeOption{
		oauth2.AccessTypeOffline,
		oauth2.SetAuthURLParam("include_granted_scopes", "true"),
		oauth2.SetAuthURLParam("prompt", "consent"),
	}
	if u.Email != "" {
		opts = append(opts, oauth2.SetAuthURLParam("login_hint", u.Email))
	}
	a.startOAuth(w, r, a.photosOAuth, oauthState{Purpose: "photos", UserID: u.ID}, opts...)
}

func (a *App) authMode(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]bool{"password": a.cfg.AppPassword != ""})
}

// authPassword signs in the single local owner when APP_PASSWORD is set.
func (a *App) authPassword(w http.ResponseWriter, r *http.Request) {
	if a.cfg.AppPassword == "" {
		writeError(w, http.StatusNotFound, "not_found", "password login is disabled")
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	got, want := sha256.Sum256([]byte(body.Password)), sha256.Sum256([]byte(a.cfg.AppPassword))
	if subtle.ConstantTimeCompare(got[:], want[:]) != 1 {
		a.log.Warn("password login failed", "ip", a.clientIP(r))
		writeError(w, http.StatusUnauthorized, "bad_password", "wrong password")
		return
	}
	var uid int64
	err := a.db.QueryRowContext(r.Context(), `
		INSERT INTO users (google_sub, email, name, created_at) VALUES ('local:owner', '', 'Owner', ?)
		ON CONFLICT(google_sub) DO UPDATE SET name = users.name
		RETURNING id`, a.now().Unix()).Scan(&uid)
	if err == nil {
		err = a.createSession(w, r.Context(), uid)
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "login failed")
		return
	}
	a.log.Info("login", "user_id", uid, "method", "password")
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) oauthCtx(ctx context.Context) context.Context {
	return context.WithValue(ctx, oauth2.HTTPClient, a.http)
}

func (a *App) authCallback(w http.ResponseWriter, r *http.Request) {
	fail := func(code string, err error) {
		a.log.Warn("oauth callback failed", "reason", code, "err", err)
		http.Redirect(w, r, "/?auth_error="+url.QueryEscape(code), http.StatusFound)
	}
	st, err := a.readOAuthState(r)
	a.clearCookie(w, oauthCookie, true)
	if err != nil {
		fail("state", err)
		return
	}
	if e := r.URL.Query().Get("error"); e != "" {
		if st.Purpose == "photos" {
			http.Redirect(w, r, appendQuery(st.ReturnTo, "gphotos", "denied"), http.StatusFound)
			return
		}
		fail("denied", errors.New(e))
		return
	}
	switch st.Purpose {
	case "login":
		a.finishLogin(w, r, st, fail)
	case "photos":
		a.finishPhotos(w, r, st, fail)
	default:
		fail("state", errors.New("unknown purpose"))
	}
}

type googleUserInfo struct {
	Sub           string `json:"sub"`
	Email         string `json:"email"`
	EmailVerified bool   `json:"email_verified"`
	Name          string `json:"name"`
	Picture       string `json:"picture"`
}

func (a *App) finishLogin(w http.ResponseWriter, r *http.Request, st *oauthState, fail func(string, error)) {
	ctx := a.oauthCtx(r.Context())
	tok, err := a.loginOAuth.Exchange(ctx, r.URL.Query().Get("code"), oauth2.VerifierOption(st.Verifier))
	if err != nil {
		fail("exchange", err)
		return
	}
	req, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, a.cfg.GoogleUserInfoURL, nil)
	tok.SetAuthHeader(req)
	resp, err := a.http.Do(req)
	if err != nil {
		fail("userinfo", err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		fail("userinfo", fmt.Errorf("status %d", resp.StatusCode))
		return
	}
	var info googleUserInfo
	if err := json.NewDecoder(resp.Body).Decode(&info); err != nil || info.Sub == "" {
		fail("userinfo", err)
		return
	}
	if !info.EmailVerified {
		fail("email_unverified", nil)
		return
	}
	if !a.cfg.EmailAllowed(info.Email) {
		fail("not_allowed", fmt.Errorf("email %s not in allowlist", info.Email))
		return
	}
	now := a.now().Unix()
	var uid int64
	err = a.db.QueryRowContext(r.Context(), `
		INSERT INTO users (google_sub, email, name, picture, created_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(google_sub) DO UPDATE SET email = excluded.email, name = excluded.name, picture = excluded.picture
		RETURNING id`, info.Sub, info.Email, info.Name, info.Picture, now).Scan(&uid)
	if err != nil {
		fail("db", err)
		return
	}
	if err := a.createSession(w, r.Context(), uid); err != nil {
		fail("db", err)
		return
	}
	a.log.Info("login", "user_id", uid)
	http.Redirect(w, r, st.ReturnTo, http.StatusFound)
}

func (a *App) createSession(w http.ResponseWriter, ctx context.Context, uid int64) error {
	tok := randomID(32)
	h := hashToken(tok)
	now := a.now()
	if _, err := a.db.ExecContext(ctx, `INSERT INTO sessions (id_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`,
		h, uid, now.Unix(), now.Add(sessionTTL).Unix()); err != nil {
		return err
	}
	a.setCookie(w, sessionCookie, tok, sessionTTL, true)
	a.setCookie(w, csrfCookie, a.csrfToken(h), sessionTTL, false)
	return nil
}

func (a *App) finishPhotos(w http.ResponseWriter, r *http.Request, st *oauthState, fail func(string, error)) {
	u, err := a.sessionUser(r)
	if err != nil || u == nil || u.ID != st.UserID {
		fail("session", errors.New("photos consent finished without matching session"))
		return
	}
	tok, err := a.photosOAuth.Exchange(a.oauthCtx(r.Context()), r.URL.Query().Get("code"), oauth2.VerifierOption(st.Verifier))
	if err != nil {
		fail("exchange", err)
		return
	}
	scopes, _ := tok.Extra("scope").(string)
	if !strings.Contains(scopes, ScopePhotosPicker) {
		http.Redirect(w, r, appendQuery(st.ReturnTo, "gphotos", "scope_missing"), http.StatusFound)
		return
	}
	if tok.RefreshToken == "" {
		fail("no_refresh_token", errors.New("google returned no refresh token"))
		return
	}
	if err := a.saveLink(r.Context(), u.ID, tok, scopes); err != nil {
		fail("db", err)
		return
	}
	a.log.Info("google photos linked", "user_id", u.ID)
	http.Redirect(w, r, appendQuery(st.ReturnTo, "gphotos", "connected"), http.StatusFound)
}

func appendQuery(p, k, v string) string {
	u, err := url.Parse(p)
	if err != nil {
		return "/"
	}
	q := u.Query()
	q.Set(k, v)
	u.RawQuery = q.Encode()
	return u.String()
}

func (a *App) saveLink(ctx context.Context, uid int64, tok *oauth2.Token, scopes string) error {
	rt, err := a.encrypt(tok.RefreshToken)
	if err != nil {
		return err
	}
	at, err := a.encrypt(tok.AccessToken)
	if err != nil {
		return err
	}
	_, err = a.db.ExecContext(ctx, `
		INSERT INTO google_links (user_id, refresh_token_enc, access_token_enc, access_expiry, scopes, status, updated_at)
		VALUES (?, ?, ?, ?, ?, 'active', ?)
		ON CONFLICT(user_id) DO UPDATE SET refresh_token_enc = excluded.refresh_token_enc,
			access_token_enc = excluded.access_token_enc, access_expiry = excluded.access_expiry,
			scopes = excluded.scopes, status = 'active', updated_at = excluded.updated_at`,
		uid, rt, at, tok.Expiry.Unix(), scopes, a.now().Unix())
	return err
}

var (
	errNotLinked = errors.New("google photos not connected")
	errReconnect = errors.New("google photos authorization expired")
)

var refreshMu sync.Mutex

// googleAccessToken returns a valid access token for the user, refreshing it
// server-side when needed. A failed refresh marks the link expired.
func (a *App) googleAccessToken(ctx context.Context, uid int64) (string, error) {
	refreshMu.Lock()
	defer refreshMu.Unlock()
	var rtEnc, atEnc []byte
	var expiry int64
	var status string
	err := a.db.QueryRowContext(ctx, `SELECT refresh_token_enc, access_token_enc, access_expiry, status FROM google_links WHERE user_id = ?`, uid).
		Scan(&rtEnc, &atEnc, &expiry, &status)
	if errors.Is(err, sql.ErrNoRows) {
		return "", errNotLinked
	}
	if err != nil {
		return "", err
	}
	if status != "active" {
		return "", errReconnect
	}
	if len(atEnc) > 0 && a.now().Add(2*time.Minute).Unix() < expiry {
		if at, err := a.decrypt(atEnc); err == nil && at != "" {
			return at, nil
		}
	}
	rt, err := a.decrypt(rtEnc)
	if err != nil {
		a.markLinkExpired(ctx, uid, err)
		return "", errReconnect
	}
	tok, err := a.photosOAuth.TokenSource(a.oauthCtx(ctx), &oauth2.Token{RefreshToken: rt}).Token()
	if err != nil {
		var re *oauth2.RetrieveError
		if errors.As(err, &re) {
			// invalid_grant: revoked, or the 7-day expiry of apps in Testing mode.
			a.markLinkExpired(ctx, uid, err)
			return "", errReconnect
		}
		return "", fmt.Errorf("refresh google token: %w", err)
	}
	if tok.RefreshToken == "" {
		tok.RefreshToken = rt
	}
	scopes, _ := tok.Extra("scope").(string)
	if scopes == "" {
		_ = a.db.QueryRowContext(ctx, `SELECT scopes FROM google_links WHERE user_id = ?`, uid).Scan(&scopes)
	}
	if err := a.saveLink(ctx, uid, tok, scopes); err != nil {
		return "", err
	}
	return tok.AccessToken, nil
}

func (a *App) markLinkExpired(ctx context.Context, uid int64, cause error) {
	a.log.Warn("google photos link expired", "user_id", uid, "err", cause)
	if _, err := a.db.ExecContext(context.WithoutCancel(ctx), `UPDATE google_links SET status = 'expired', access_token_enc = NULL, updated_at = ? WHERE user_id = ?`,
		a.now().Unix(), uid); err != nil {
		a.log.Error("mark link expired", "err", err)
	}
}

func (a *App) linkStatus(ctx context.Context, uid int64) string {
	var status string
	err := a.db.QueryRowContext(ctx, `SELECT status FROM google_links WHERE user_id = ?`, uid).Scan(&status)
	if err != nil {
		return "none"
	}
	return status
}

func (a *App) authLogout(w http.ResponseWriter, r *http.Request) {
	u := userFrom(r)
	if _, err := a.db.ExecContext(r.Context(), `DELETE FROM sessions WHERE id_hash = ?`, u.sessionHash); err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "logout failed")
		return
	}
	a.clearCookie(w, sessionCookie, true)
	a.clearCookie(w, csrfCookie, false)
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) me(w http.ResponseWriter, r *http.Request) {
	u := userFrom(r)
	used, err := a.storageUsed(r.Context(), u.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	// Re-issue the CSRF cookie in case it was cleared.
	a.setCookie(w, csrfCookie, a.csrfToken(u.sessionHash), sessionTTL, false)
	writeJSON(w, http.StatusOK, map[string]any{
		"user":    u,
		"gphotos": a.linkStatus(r.Context(), u.ID),
		"storage": map[string]int64{"used": used, "quota": a.cfg.QuotaBytes},
	})
}
