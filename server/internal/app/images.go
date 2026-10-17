package app

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"carouselstudio/internal/imaging"
)

const maxUploadBytes = 25 << 20

var hashRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

type ImageInfo struct {
	Hash      string `json:"hash"`
	Width     int    `json:"width"`
	Height    int    `json:"height"`
	Size      int64  `json:"size"`
	Source    string `json:"source"`
	GPhotosID string `json:"gphotosId,omitempty"`
	Filename  string `json:"filename,omitempty"`
	TakenAt   string `json:"takenAt,omitempty"`
	CreatedAt int64  `json:"createdAt"`
}

func (a *App) blobPath(hash string, thumb bool) string {
	name := hash + ".jpg"
	if thumb {
		name = hash + ".thumb.jpg"
	}
	return filepath.Join(a.imagesDir(), hash[:2], name)
}

func (a *App) storageUsed(ctx context.Context, uid int64) (int64, error) {
	var used int64
	err := a.db.QueryRowContext(ctx, `SELECT COALESCE(SUM(size_bytes), 0) FROM images WHERE user_id = ?`, uid).Scan(&used)
	return used, err
}

var errQuota = errors.New("storage quota exceeded")

type imageMeta struct {
	source, gphotosID, filename, takenAt string
}

// storeImage writes a normalized image content-addressed and records ownership.
func (a *App) storeImage(ctx context.Context, uid int64, res *imaging.Result, meta imageMeta) (*ImageInfo, error) {
	sum := sha256.Sum256(res.JPEG)
	hash := hex.EncodeToString(sum[:])

	var existing ImageInfo
	err := a.db.QueryRowContext(ctx, `SELECT hash, width, height, size_bytes, source, COALESCE(gphotos_id, ''), filename, taken_at, created_at
		FROM images WHERE user_id = ? AND hash = ?`, uid, hash).
		Scan(&existing.Hash, &existing.Width, &existing.Height, &existing.Size, &existing.Source, &existing.GPhotosID, &existing.Filename, &existing.TakenAt, &existing.CreatedAt)
	if err == nil {
		return &existing, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}

	used, err := a.storageUsed(ctx, uid)
	if err != nil {
		return nil, err
	}
	if used+int64(len(res.JPEG)) > a.cfg.QuotaBytes {
		return nil, errQuota
	}
	if err := writeFileAtomic(a.blobPath(hash, false), res.JPEG); err != nil {
		return nil, err
	}
	if err := writeFileAtomic(a.blobPath(hash, true), res.Thumb); err != nil {
		return nil, err
	}
	info := &ImageInfo{Hash: hash, Width: res.Width, Height: res.Height, Size: int64(len(res.JPEG)), Source: meta.source,
		GPhotosID: meta.gphotosID, Filename: meta.filename, TakenAt: meta.takenAt, CreatedAt: a.now().Unix()}
	var gid any
	if meta.gphotosID != "" {
		gid = meta.gphotosID
	}
	_, err = a.db.ExecContext(ctx, `INSERT OR IGNORE INTO images (hash, user_id, width, height, size_bytes, source, gphotos_id, filename, taken_at, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, hash, uid, info.Width, info.Height, info.Size, info.Source, gid, info.Filename, info.TakenAt, info.CreatedAt)
	if err != nil {
		return nil, err
	}
	return info, nil
}

func writeFileAtomic(path string, data []byte) error {
	if _, err := os.Stat(path); err == nil {
		return nil // content-addressed: already present
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func (a *App) uploadImage(w http.ResponseWriter, r *http.Request) {
	u := userFrom(r)
	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes)
	data, err := io.ReadAll(r.Body)
	if err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "too_large", "images must be 25 MB or smaller")
		return
	}
	res, err := imaging.Normalize(data)
	switch {
	case errors.Is(err, imaging.ErrHEIC):
		writeError(w, http.StatusUnsupportedMediaType, "heic_client_side", err.Error())
		return
	case errors.Is(err, imaging.ErrUnsupported), errors.Is(err, imaging.ErrTooLarge):
		writeError(w, http.StatusUnsupportedMediaType, "unsupported", err.Error())
		return
	case err != nil:
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	filename := r.Header.Get("X-Filename")
	if len(filename) > 255 {
		filename = filename[:255]
	}
	info, err := a.storeImage(r.Context(), u.ID, res, imageMeta{source: "upload", filename: filename})
	if errors.Is(err, errQuota) {
		writeError(w, http.StatusRequestEntityTooLarge, "quota_exceeded", err.Error())
		return
	}
	if err != nil {
		a.log.Error("store image", "err", err)
		writeError(w, http.StatusInternalServerError, "internal", "could not store image")
		return
	}
	writeJSON(w, http.StatusCreated, info)
}

func (a *App) listImages(w http.ResponseWriter, r *http.Request) {
	u := userFrom(r)
	rows, err := a.db.QueryContext(r.Context(), `SELECT hash, width, height, size_bytes, source, COALESCE(gphotos_id, ''), filename, taken_at, created_at
		FROM images WHERE user_id = ? ORDER BY created_at DESC`, u.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	defer rows.Close()
	out := []ImageInfo{}
	for rows.Next() {
		var i ImageInfo
		if err := rows.Scan(&i.Hash, &i.Width, &i.Height, &i.Size, &i.Source, &i.GPhotosID, &i.Filename, &i.TakenAt, &i.CreatedAt); err != nil {
			writeError(w, http.StatusInternalServerError, "internal", err.Error())
			return
		}
		out = append(out, i)
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *App) ownsImage(ctx context.Context, uid int64, hash string) (bool, error) {
	var n int
	err := a.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM images WHERE user_id = ? AND hash = ?`, uid, hash).Scan(&n)
	return n > 0, err
}

func (a *App) serveImage(thumb bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		hash := r.PathValue("hash")
		if !hashRe.MatchString(hash) {
			writeError(w, http.StatusNotFound, "not_found", "no such image")
			return
		}
		ok, err := a.ownsImage(r.Context(), userFrom(r).ID, hash)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "internal", err.Error())
			return
		}
		if !ok {
			writeError(w, http.StatusNotFound, "not_found", "no such image")
			return
		}
		f, err := os.Open(a.blobPath(hash, thumb))
		if err != nil {
			writeError(w, http.StatusNotFound, "not_found", "image file missing")
			return
		}
		defer f.Close()
		w.Header().Set("Content-Type", "image/jpeg")
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
		w.Header().Set("ETag", `"`+hash+boolSuffix(thumb)+`"`)
		http.ServeContent(w, r, "", time.Time{}, f)
	}
}

func boolSuffix(thumb bool) string {
	if thumb {
		return "-t"
	}
	return ""
}

func (a *App) deleteImage(w http.ResponseWriter, r *http.Request) {
	hash := r.PathValue("hash")
	if !hashRe.MatchString(hash) {
		writeError(w, http.StatusNotFound, "not_found", "no such image")
		return
	}
	res, err := a.db.ExecContext(r.Context(), `DELETE FROM images WHERE user_id = ? AND hash = ?`, userFrom(r).ID, hash)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeError(w, http.StatusNotFound, "not_found", "no such image")
		return
	}
	var refs int
	if err := a.db.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM images WHERE hash = ?`, hash).Scan(&refs); err == nil && refs == 0 {
		os.Remove(a.blobPath(hash, false))
		os.Remove(a.blobPath(hash, true))
	}
	w.WriteHeader(http.StatusNoContent)
}
