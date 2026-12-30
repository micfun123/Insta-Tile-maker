# Carousel Studio

Self-hosted web app for composing **seamless Instagram carousels**: panoramas and layouts that flow across slide seams, saved templates, and Google Photos import.

- `web/`: Vite + React + TypeScript editor (react-konva, Zustand, Tailwind)
- `server/`: Go 1.26 API (stdlib `net/http`, SQLite via `modernc.org/sqlite`, no CGO). The built frontend is embedded, so `make build` produces one static binary at `bin/carousel-studio`.

## Features

- 1–20 slides at 1:1, 4:5 or 3:4 on one continuous strip. Layers can span seams.
- Layout blocks (recursive split trees, about 30 presets) with draggable dividers, gutters, margins and corner radius. Freeform photo frames, text and shapes, with snapping.
- Crop mode (drag to pan, wheel or pinch to zoom), frame-to-frame swap, Fill from tray, Shuffle, slide reordering, 50-step undo.
- Export runs entirely in the browser. Each slide is rendered on its own canvas at 1080 px wide and saved as JPEG (quality 0.92) named `01.jpg…`. On mobile you can share straight to Photos or Instagram; on desktop you get a ZIP or individual files. Frames upscaled more than 1.2× trigger a warning.
- Templates: a library with thumbnails, public share links (`/t/{id}`), and JSON import/export. Six templates are built in.
- Autosave with conflict detection, plus an offline draft buffer kept in IndexedDB. The app is an installable PWA.

## Configuration (environment variables)

| Variable | Required | Description |
|---|---|---|
| `BASE_URL` | yes | Public URL, e.g. `https://carousel.example.com` (no trailing slash) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | yes, unless `APP_PASSWORD` is set | OAuth client (see below). With `APP_PASSWORD` they are only needed for Google Photos import. |
| `APP_PASSWORD` | no | ≥ 12 chars. Single-user mode: sign in with this password instead of Google. |
| `SESSION_SECRET` | yes | ≥ 32 chars; generate with `openssl rand -base64 48`. Also derives the key that encrypts Google refresh tokens: **changing it invalidates all sessions and Google Photos links.** |
| `DATA_DIR` | no | Default `/data`. Holds `carousel.db` and `images/`. |
| `ALLOWED_EMAILS` | no | Comma-separated allowlist. Empty means any Google account can sign in. |
| `STORAGE_QUOTA_GB` | no | Per-user photo quota, default `5` |
| `LISTEN_ADDR` | no | Default `:8080` |
| `TRUST_PROXY` | no | `1` to take the client IP from `X-Forwarded-For` (set in compose; Caddy is in front) |

## Google Cloud Console setup

1. Go to <https://console.cloud.google.com/> and create a project (or pick an existing one).
2. **Enable the API:** *APIs & Services → Library*, search for **"Google Photos Picker API"**, then **Enable**. Do *not* use the Photos Library API; it can no longer read users' albums.
3. **OAuth consent screen** (*APIs & Services → OAuth consent screen*, also called *Google Auth Platform → Branding / Audience / Data access*):
   - User type: **External**.
   - App name "Carousel Studio", support email, and your domain under *Authorized domains* (e.g. `example.com`).
   - **Data access / Scopes:** add `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile` and `https://www.googleapis.com/auth/photospicker.mediaitems.readonly`.
   - **Audience → Test users:** while the app is in *Testing*, add every Google account that will use it (up to 100).
   - Note: in Testing mode Google expires refresh tokens after **7 days**. Carousel Studio then shows **"Reconnect Google Photos"**. To avoid this, publish the app ("In production"). The Photos scope is sensitive, so Google may require verification for public use.
4. **Credentials:** *Credentials → Create credentials → OAuth client ID*:
   - Application type: **Web application**.
   - **Authorized JavaScript origins:** `https://carousel.example.com`
   - **Authorized redirect URIs:** `https://carousel.example.com/auth/google/callback` (exactly `BASE_URL` + `/auth/google/callback`)
   - Copy the client ID and secret into `.env`.

Sign-in only asks for `openid email profile`. The Photos permission is requested separately (incremental consent, offline access) the first time someone clicks **Import from Google Photos**. Picking happens in Google's own Picker window, and the app only receives the photos the user selects.

## Deploying on a VPS

Requirements: a Linux VPS with Docker and the compose plugin, and a DNS **A/AAAA record** pointing your domain at the VPS. Ports 80 and 443 must be open; Caddy obtains the HTTPS certificate automatically.

```sh
git clone <this repo> carousel-studio && cd carousel-studio
cp .env.example .env
$EDITOR .env          # DOMAIN, BASE_URL, Google credentials, SESSION_SECRET, ALLOWED_EMAILS
docker compose up -d --build
docker compose logs -f app
```

- `app`: distroless, non-root image with the single binary. It has a built-in healthcheck (`/healthz`) and shuts down gracefully on SIGTERM.
- `caddy`: TLS termination plus reverse proxy (`Caddyfile`), with response buffering disabled for the import progress stream.
- Data lives in the named volume **`carousel-data`**, mounted at `/data`.

Update with `git pull && docker compose up -d --build`. Migrations run automatically on startup.

## Backup and restore

Everything is in the `/data` volume: `carousel.db` (SQLite, WAL mode) and `images/`.

```sh
# Consistent backup while running: SQLite online backup + image blobs.
docker run --rm -v carousel-studio_carousel-data:/data -v "$PWD":/backup alpine \
  sh -c 'apk add -q sqlite && sqlite3 /data/carousel.db ".backup /backup/carousel.db" && tar czf /backup/images.tgz -C /data images'
```

(The volume name is `<compose-project>_carousel-data`; check it with `docker volume ls`.) To be fully safe you can instead `docker compose stop app`, tar the whole volume, then start it again. To restore, stop `app`, copy `carousel.db` and extract `images/` into the volume, then start `app`. Keep `SESSION_SECRET` with your backups: without it, stored Google Photos links can't be decrypted. Users would just need to reconnect.

## Development

```sh
make test                         # go vet, go test, vitest
make dev-server                   # API on :8080 (needs the env vars above; BASE_URL=http://localhost:5173)
make dev-web                      # Vite on :5173, proxies /api and /auth
make build                        # bin/carousel-studio with the frontend embedded
```

For local OAuth, add `http://localhost:5173/auth/google/callback` as a second redirect URI.

## Design notes

- **HEIC:** converted **client-side** before upload. Safari decodes it natively; elsewhere the app lazy-loads `heic2any`. There is no production-ready pure-Go HEVC decoder, so the server rejects HEIC with `415 heic_client_side`. heic2any's emscripten build runs `new Function` inside a blob worker, which is why the CSP includes `'unsafe-eval'`. No inline scripts are allowed. If you never need HEIC on non-Safari browsers, you can remove `'unsafe-eval'` in `server/internal/app/middleware.go`.
- **Images:** the server normalizes every image. It applies EXIF orientation, caps the long edge at 4096 px, and re-encodes as JPEG, which strips all metadata including GPS. Files are stored content-addressed at `/data/images/ab/<sha256>.jpg`, plus a 512 px thumbnail.
- **Google Photos:** `baseUrl`s are used immediately and never stored; only the media item id, filename and creation time are kept. Picker sessions are deleted after import. Import progress lives in memory, so a server restart mid-import loses that import (the photos already stored remain).
- **Coordinates:** layers are stored in units of slide height. A 4:5 slide is 0.8 units wide, and slide *i* spans `[0.8·i, 0.8·(i+1)]`.
