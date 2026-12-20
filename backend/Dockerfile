# Multi-stage build for Creator Go Backend
FROM golang:1.24-alpine AS builder

WORKDIR /src
RUN apk add --no-cache git ca-certificates tzdata

COPY go.mod go.sum* ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /out/creator-server ./cmd/server && \
    CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /out/creator-migrate ./cmd/migrate

FROM alpine:3.21 AS runtime

WORKDIR /app
RUN apk add --no-cache ca-certificates tzdata ffmpeg && mkdir -p /app/public/storage

COPY --from=builder /out/creator-server /app/creator-server
COPY --from=builder /out/creator-migrate /app/creator-migrate
COPY database/migrations /app/database/migrations

COPY compose-start.sh /app/compose-start.sh
EXPOSE 8788 8789

CMD ["/app/creator-server"]

# Optional glibc runtime for the offline sherpa-onnx wheels. Build with
# --target voices to include the pinned voice pack without bloating the default.
FROM debian:bookworm-slim AS voices
WORKDIR /app
ENV ARTODAY_VOICE_DIR=/opt/artoday-voices
COPY scripts/install-voices.sh /tmp/install-voices.sh
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates ffmpeg python3-venv curl bzip2 libgomp1 tzdata && \
    rm -rf /var/lib/apt/lists/* && mkdir -p /app/public/storage && \
    PIP_NO_CACHE_DIR=1 sh /tmp/install-voices.sh
COPY --from=builder /out/ /app/
COPY database/migrations /app/database/migrations
EXPOSE 8788 8789
CMD ["/app/creator-server"]

FROM runtime
