package app

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
)

const maxDocBytes = 4 << 20

type Project struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Doc       json.RawMessage `json:"doc,omitempty"`
	Version   int64           `json:"version"`
	CreatedAt int64           `json:"createdAt"`
	UpdatedAt int64           `json:"updatedAt"`
}

func cleanName(n, def string) string {
	n = strings.TrimSpace(n)
	if n == "" {
		return def
	}
	if len(n) > 200 {
		n = n[:200]
	}
	return n
}

func (a *App) listProjects(w http.ResponseWriter, r *http.Request) {
	rows, err := a.db.QueryContext(r.Context(), `SELECT id, name, version, created_at, updated_at FROM projects WHERE user_id = ? ORDER BY updated_at DESC`, userFrom(r).ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	defer rows.Close()
	out := []Project{}
	for rows.Next() {
		var p Project
		if err := rows.Scan(&p.ID, &p.Name, &p.Version, &p.CreatedAt, &p.UpdatedAt); err != nil {
			writeError(w, http.StatusInternalServerError, "internal", err.Error())
			return
		}
		out = append(out, p)
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *App) loadProject(r *http.Request, id string) (*Project, error) {
	var p Project
	var doc string
	err := a.db.QueryRowContext(r.Context(), `SELECT id, name, doc, version, created_at, updated_at FROM projects WHERE id = ? AND user_id = ?`,
		id, userFrom(r).ID).Scan(&p.ID, &p.Name, &doc, &p.Version, &p.CreatedAt, &p.UpdatedAt)
	if err != nil {
		return nil, err
	}
	p.Doc = json.RawMessage(doc)
	return &p, nil
}

func (a *App) getProject(w http.ResponseWriter, r *http.Request) {
	p, err := a.loadProject(r, r.PathValue("id"))
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "not_found", "no such project")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (a *App) createProject(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name string          `json:"name"`
		Doc  json.RawMessage `json:"doc"`
	}
	if !readJSON(w, r, maxDocBytes, &in) {
		return
	}
	if !validDoc(in.Doc) {
		writeError(w, http.StatusBadRequest, "bad_doc", "doc must be a JSON object")
		return
	}
	now := a.now().Unix()
	p := Project{ID: randomID(12), Name: cleanName(in.Name, "Untitled carousel"), Doc: in.Doc, Version: 1, CreatedAt: now, UpdatedAt: now}
	_, err := a.db.ExecContext(r.Context(), `INSERT INTO projects (id, user_id, name, doc, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)`,
		p.ID, userFrom(r).ID, p.Name, string(p.Doc), now, now)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, p)
}

// updateProject applies optimistic concurrency: the client sends the version
// it last loaded and gets 409 plus the current document if it is stale.
func (a *App) updateProject(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name    *string         `json:"name"`
		Doc     json.RawMessage `json:"doc"`
		Version int64           `json:"version"`
	}
	if !readJSON(w, r, maxDocBytes, &in) {
		return
	}
	id := r.PathValue("id")
	cur, err := a.loadProject(r, id)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "not_found", "no such project")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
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
	now := a.now().Unix()
	res, err := a.db.ExecContext(r.Context(), `UPDATE projects SET name = ?, doc = ?, version = version + 1, updated_at = ?
		WHERE id = ? AND user_id = ? AND version = ?`, name, string(doc), now, id, userFrom(r).ID, in.Version)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		latest, err := a.loadProject(r, id)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "internal", err.Error())
			return
		}
		writeJSON(w, http.StatusConflict, map[string]any{"error": "version_conflict", "message": "changed elsewhere", "current": latest})
		return
	}
	writeJSON(w, http.StatusOK, Project{ID: id, Name: name, Doc: doc, Version: in.Version + 1, CreatedAt: cur.CreatedAt, UpdatedAt: now})
}

func (a *App) deleteProject(w http.ResponseWriter, r *http.Request) {
	res, err := a.db.ExecContext(r.Context(), `DELETE FROM projects WHERE id = ? AND user_id = ?`, r.PathValue("id"), userFrom(r).ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeError(w, http.StatusNotFound, "not_found", "no such project")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
