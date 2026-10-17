# syntax=docker/dockerfile:1

# ---- web build ----
FROM node:22-alpine AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# ---- server build ----
FROM golang:1.26-alpine AS server
WORKDIR /src/server
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
COPY --from=web /src/web/dist/ ./internal/webui/dist/
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/carousel-studio ./cmd/carousel-studio \
 && mkdir -p /out/data/images

# ---- runtime ----
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=server /out/carousel-studio /carousel-studio
# The named volume inherits this ownership on first mount.
COPY --from=server --chown=65532:65532 /out/data /data
ENV DATA_DIR=/data LISTEN_ADDR=:8080
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["/carousel-studio", "healthcheck"]
ENTRYPOINT ["/carousel-studio"]
