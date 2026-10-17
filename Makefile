# Carousel Studio — one static binary with the frontend embedded.
BIN      ?= bin/carousel-studio
EMBED    := server/internal/webui/dist

.PHONY: build web server test test-go test-web vet dev-server dev-web docker clean

build: web server

web:
	cd web && npm ci && npm run build
	find $(EMBED) -mindepth 1 ! -name .keep -delete
	cp -r web/dist/. $(EMBED)/

server:
	cd server && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o ../$(BIN) ./cmd/carousel-studio

test: vet test-go test-web

test-go:
	cd server && go test ./...

vet:
	cd server && go vet ./...

test-web:
	cd web && npx vitest run

# Local development: API on :8080, Vite on :5173 proxying /api and /auth.
dev-server:
	cd server && DATA_DIR=../.data BASE_URL=http://localhost:5173 go run ./cmd/carousel-studio

dev-web:
	cd web && npm run dev

docker:
	docker compose build

clean:
	rm -rf bin web/dist
	find $(EMBED) -mindepth 1 ! -name .keep -delete
