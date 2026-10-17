package app

import (
	"bytes"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
)

const maxThumbBytes = 512 << 10

type Template struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Doc       json.RawMessage `json:"doc"`
	IsBuiltin bool            `json:"isBuiltin"`
	HasThumb  bool            `json:"hasThumb"`
	ShareID   *string         `json:"shareId"`
	Version   int64           `json:"version"`
	CreatedAt int64           `json:"createdAt"`
	UpdatedAt int64           `json:"updatedAt"`
}

const templateCols = `id, name, doc, is_builtin, thumb IS NOT NULL, share_id, version, created_at, updated_at`

func scanTemplate(s interface{ Scan(...any) error }) (*Template, error) {
	var t Template
	var doc string
	if err := s.Scan(&t.ID, &t.Name, &doc, &t.IsBuiltin, &t.HasThumb, &t.ShareID, &t.Version, &t.CreatedAt, &t.UpdatedAt); err != nil {
		return nil, err
	}
	t.Doc = json.RawMessage(doc)
	return &t, nil
}

// decodeThumb accepts a base64 PNG (optionally a data: URL).
func decodeThumb(s string) ([]byte, error) {
	if i := strings.Index(s, ","); strings.HasPrefix(s, "data:") && i > 0 {
		s = s[i+1:]
	}
	b, err := base64.StdEncoding.DecodeString(s)
	if err != nil {
		return nil, err
	}
	if len(b) > maxThumbBytes || !bytes.HasPrefix(b, []byte("\x89PNG\r\n\x1a\n")) {
		return nil, errors.New("thumbnail must be a PNG under 512 KB")
	}
	return b, nil
}

func (a *App) listTemplates(w http.ResponseWriter, r *http.Request) {
	rows, err := a.db.QueryContext(r.Context(), `SELECT `+templateCols+` FROM templates
		WHERE user_id = ? OR is_builtin = 1 ORDER BY is_builtin DESC, updated_at DESC`, userFrom(r).ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	defer rows.Close()
	out := []*Template{}
	for rows.Next() {
		t, err := scanTemplate(rows)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "internal", err.Error())
			return
		}
		out = append(out, t)
	}
	writeJSON(w, http.StatusOK, out)
}

// loadTemplate returns a template the user may read (own or built-in).
func (a *App) loadTemplate(r *http.Request, id string) (*Template, error) {
	return scanTemplate(a.db.QueryRowContext(r.Context(), `SELECT `+templateCols+` FROM templates
		WHERE id = ? AND (user_id = ? OR is_builtin = 1)`, id, userFrom(r).ID))
}

func (a *App) getTemplate(w http.ResponseWriter, r *http.Request) {
	t, err := a.loadTemplate(r, r.PathValue("id"))
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "not_found", "no such template")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, t)
}

type templateInput struct {
	Name    *string         `json:"name"`
	Doc     json.RawMessage `json:"doc"`
	Thumb   *string         `json:"thumb"`
	Version int64           `json:"version"`
}

func (a *App) createTemplate(w http.ResponseWriter, r *http.Request) {
	var in templateInput
	if !readJSON(w, r, maxDocBytes, &in) {
		return
	}
	if !validDoc(in.Doc) {
		writeError(w, http.StatusBadRequest, "bad_doc", "doc must be a JSON object")
		return
	}
	var thumb []byte
	if in.Thumb != nil && *in.Thumb != "" {
		var err error
		if thumb, err = decodeThumb(*in.Thumb); err != nil {
			writeError(w, http.StatusBadRequest, "bad_thumb", err.Error())
			return
		}
	}
	name := "Untitled template"
	if in.Name != nil {
		name = cleanName(*in.Name, name)
	}
	t, err := a.insertTemplate(r, name, in.Doc, thumb)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, t)
}

func (a *App) insertTemplate(r *http.Request, name string, doc json.RawMessage, thumb []byte) (*Template, error) {
	now := a.now().Unix()
	id := randomID(12)
	_, err := a.db.ExecContext(r.Context(), `INSERT INTO templates (id, user_id, name, doc, thumb, is_builtin, version, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, 0, 1, ?, ?)`, id, userFrom(r).ID, name, string(doc), thumb, now, now)
	if err != nil {
		return nil, err
	}
	return &Template{ID: id, Name: name, Doc: doc, HasThumb: thumb != nil, Version: 1, CreatedAt: now, UpdatedAt: now}, nil
}

// ownTemplate loads a template the user may modify; built-ins are read-only.
func (a *App) ownTemplate(w http.ResponseWriter, r *http.Request) *Template {
	t, err := a.loadTemplate(r, r.PathValue("id"))
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "not_found", "no such template")
		return nil
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return nil
	}
	if t.IsBuiltin {
		writeError(w, http.StatusForbidden, "builtin", "built-in templates are read-only; duplicate it first")
		return nil
	}
	return t
}

func (a *App) updateTemplate(w http.ResponseWriter, r *http.Request) {
	var in templateInput
	if !readJSON(w, r, maxDocBytes, &in) {
		return
	}
	cur := a.ownTemplate(w, r)
	if cur == nil {
		return
	}
	name, doc := cur.Name, cur.Doc
	if in.Name != nil {
		name = cleanName(*in.Name, cur.Name)
	}
	if in.Doc != nil {
		if !validDoc(in.Doc) {
			writeError(w, http.StatusBadRequest, "bad_doc", "doc must be a JSON object")
			return
		}
		doc = in.Doc
	}
	q := `UPDATE templates SET name = ?, doc = ?, version = version + 1, updated_at = ?`
	now := a.now().Unix()
	args := []any{name, string(doc), now}
	if in.Thumb != nil {
		thumb, err := decodeThumb(*in.Thumb)
		if err != nil {
			writeError(w, http.StatusBadRequest, "bad_thumb", err.Error())
			return
		}
		q += `, thumb = ?`
		args = append(args, thumb)
	}
	q += ` WHERE id = ? AND user_id = ? AND version = ?`
	args = append(args, cur.ID, userFrom(r).ID, in.Version)
	res, err := a.db.ExecContext(r.Context(), q, args...)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "version_conflict", "message": "changed elsewhere", "current": cur})
		return
	}
	t, err := a.loadTemplate(r, cur.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, t)
}

func (a *App) deleteTemplate(w http.ResponseWriter, r *http.Request) {
	if a.ownTemplate(w, r) == nil {
		return
	}
	if _, err := a.db.ExecContext(r.Context(), `DELETE FROM templates WHERE id = ? AND user_id = ?`, r.PathValue("id"), userFrom(r).ID); err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) writeThumb(w http.ResponseWriter, r *http.Request, query string, arg ...any) {
	var thumb []byte
	err := a.db.QueryRowContext(r.Context(), query, arg...).Scan(&thumb)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && thumb == nil) {
		writeError(w, http.StatusNotFound, "not_found", "no thumbnail")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "private, no-cache")
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(thumb))
}

func (a *App) templateThumb(w http.ResponseWriter, r *http.Request) {
	a.writeThumb(w, r, `SELECT thumb FROM templates WHERE id = ? AND (user_id = ? OR is_builtin = 1)`, r.PathValue("id"), userFrom(r).ID)
}

func (a *App) shareTemplate(w http.ResponseWriter, r *http.Request) {
	t := a.ownTemplate(w, r)
	if t == nil {
		return
	}
	share := ""
	if t.ShareID != nil {
		share = *t.ShareID
	} else {
		share = randomBase62(12)
		if _, err := a.db.ExecContext(r.Context(), `UPDATE templates SET share_id = ? WHERE id = ? AND user_id = ?`, share, t.ID, userFrom(r).ID); err != nil {
			writeError(w, http.StatusInternalServerError, "internal", err.Error())
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]string{"shareId": share, "url": a.cfg.BaseURL + "/t/" + share})
}

func (a *App) unshareTemplate(w http.ResponseWriter, r *http.Request) {
	t := a.ownTemplate(w, r)
	if t == nil {
		return
	}
	if _, err := a.db.ExecContext(r.Context(), `UPDATE templates SET share_id = NULL WHERE id = ? AND user_id = ?`, t.ID, userFrom(r).ID); err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) getShared(w http.ResponseWriter, r *http.Request) {
	var name, doc string
	var hasThumb bool
	err := a.db.QueryRowContext(r.Context(), `SELECT name, doc, thumb IS NOT NULL FROM templates WHERE share_id = ?`, r.PathValue("shareId")).
		Scan(&name, &doc, &hasThumb)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "not_found", "this share link is invalid or was revoked")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"name": name, "doc": json.RawMessage(doc), "hasThumb": hasThumb})
}

func (a *App) sharedThumb(w http.ResponseWriter, r *http.Request) {
	a.writeThumb(w, r, `SELECT thumb FROM templates WHERE share_id = ?`, r.PathValue("shareId"))
}

func (a *App) importShared(w http.ResponseWriter, r *http.Request) {
	var name, doc string
	var thumb []byte
	err := a.db.QueryRowContext(r.Context(), `SELECT name, doc, thumb FROM templates WHERE share_id = ?`, r.PathValue("shareId")).Scan(&name, &doc, &thumb)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "not_found", "this share link is invalid or was revoked")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	t, err := a.insertTemplate(r, name, json.RawMessage(doc), thumb)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, t)
}
