#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
LOG_DIR="$ROOT_DIR/.dev-logs"
PID_FILE="$LOG_DIR/dev.pids"
BIN_PATH="$LOG_DIR/creator-server"

mkdir -p "$LOG_DIR"

# Colors
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

log_info()  { printf "${BLUE}[start-dev]${NC} %s\n" "$*"; }
log_ok()    { printf "${GREEN}[start-dev]${NC} %s\n" "$*"; }
log_warn()  { printf "${YELLOW}[start-dev]${NC} %s\n" "$*"; }
log_err()   { printf "${RED}[start-dev]${NC} %s\n" "$*" >&2; }

port_in_use() {
  lsof -iTCP:"$1" -sTCP:LISTEN -P -n >/dev/null 2>&1
}

find_free_port() {
  local p="$1"
  local avoid="${2:-0}"
  while port_in_use "$p" || [ "$p" -eq "$avoid" ]; do
    p=$((p + 1))
  done
  echo "$p"
}

stop_services() {
  if [ -f "$PID_FILE" ]; then
    log_info "Stopping running dev services..."
    while IFS= read -r pid; do
      if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
        kill "$pid" 2>/dev/null || true
      fi
    done < "$PID_FILE"
    rm -f "$PID_FILE"
    log_ok "Stopped."
  else
    log_info "No tracked dev processes found."
  fi
}

ENABLE_TUNNEL=0
BG_MODE=0
for arg in "$@"; do
  case "$arg" in
    stop)
      stop_services
      exit 0
      ;;
    --tunnel|-t)
      ENABLE_TUNNEL=1
      ;;
    --bg|-d)
      BG_MODE=1
      ;;
  esac
done

# Stop any previous instance launched by this script
stop_services

# 1. Check dependencies (Go, Node, MySQL, Redis)
if ! command -v go >/dev/null 2>&1; then
  log_err "Go 未安装，请先安装 Go 1.24+"
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  log_err "Node.js / npm 未安装，请先安装 Node 20+"
  exit 1
fi

if ! port_in_use 3306; then
  log_warn "MySQL (3306) 未检测到监听，请确保 MySQL 已启动"
fi
if ! port_in_use 6379; then
  log_warn "Redis (6379) 未检测到监听，后端将在降级模式下启动"
fi

# 2. Load default ports from backend/.env if present
DEFAULT_APP_PORT=8788
DEFAULT_WS_PORT=8789
if [ -f "$BACKEND_DIR/.env" ]; then
  ENV_APP_PORT="$(grep -E '^APP_PORT=' "$BACKEND_DIR/.env" | tail -n1 | cut -d= -f2 | tr -d '[:space:]"' || true)"
  ENV_WS_PORT="$(grep -E '^COLLAB_WS_PORT=' "$BACKEND_DIR/.env" | tail -n1 | cut -d= -f2 | tr -d '[:space:]"' || true)"
  [ -n "$ENV_APP_PORT" ] && DEFAULT_APP_PORT="$ENV_APP_PORT"
  [ -n "$ENV_WS_PORT" ] && DEFAULT_WS_PORT="$ENV_WS_PORT"
fi

REQ_APP_PORT="${APP_PORT:-$DEFAULT_APP_PORT}"
REQ_WS_PORT="${COLLAB_WS_PORT:-$DEFAULT_WS_PORT}"
REQ_FE_PORT="${FRONTEND_PORT:-5173}"

APP_PORT="$(find_free_port "$REQ_APP_PORT")"
if [ "$APP_PORT" != "$REQ_APP_PORT" ]; then
  log_warn "端口 $REQ_APP_PORT 已被其他进程占用，自动切换到后端端口 $APP_PORT"
fi

COLLAB_WS_PORT="$(find_free_port "$REQ_WS_PORT" "$APP_PORT")"
if [ "$COLLAB_WS_PORT" != "$REQ_WS_PORT" ]; then
  log_warn "端口 $REQ_WS_PORT 已被占用，自动切换到 WS 端口 $COLLAB_WS_PORT"
fi

FRONTEND_PORT="$(find_free_port "$REQ_FE_PORT" "$APP_PORT")"
if [ "$FRONTEND_PORT" != "$REQ_FE_PORT" ]; then
  log_warn "端口 $REQ_FE_PORT 已被占用，自动切换到前端端口 $FRONTEND_PORT"
fi

# 3. Build Go backend binary (clean process tree + fast startup)
log_info "Building Go backend..."
(cd "$BACKEND_DIR" && go build -o "$BIN_PATH" ./cmd/server)
log_ok "Go backend compiled -> $BIN_PATH"

# 4. Ensure frontend dependencies exist
if [ ! -d "$FRONTEND_DIR/node_modules" ]; then
  log_info "Installing frontend dependencies..."
  (cd "$FRONTEND_DIR" && npm install)
fi

# 5. Start Go backend
log_info "Starting Go backend on HTTP :$APP_PORT, WS :$COLLAB_WS_PORT (models: ${RUST_AI_BASE_URL:-算汐 with SUANXI_API_KEY, otherwise the built-in gateway})..."
(
  cd "$BACKEND_DIR"
  APP_PORT="$APP_PORT" \
  COLLAB_WS_PORT="$COLLAB_WS_PORT" \
  APP_URL="http://127.0.0.1:$APP_PORT" \
  "$BIN_PATH" > "$LOG_DIR/backend.log" 2>&1
) &
BACKEND_PID=$!

# Wait for Go backend health check
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$APP_PORT/api/health" >/dev/null 2>&1; then
    break
  fi
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    log_err "Go backend exited unexpectedly! Check $LOG_DIR/backend.log:"
    cat "$LOG_DIR/backend.log" >&2
    exit 1
  fi
  sleep 0.3
done

if curl -fsS "http://127.0.0.1:$APP_PORT/api/health" >/dev/null 2>&1; then
  log_ok "Go backend healthy -> http://127.0.0.1:$APP_PORT/api/health"
else
  log_warn "Go backend health check did not return 200 yet; see $LOG_DIR/backend.log"
fi

# 6. Start Vite frontend
log_info "Starting Vite frontend on :$FRONTEND_PORT (proxy -> http://127.0.0.1:$APP_PORT)..."
(
  cd "$FRONTEND_DIR"
  VITE_PROXY_BACKEND="http://127.0.0.1:$APP_PORT" \
  VITE_COLLAB_WS_PORT="$COLLAB_WS_PORT" \
  npm run dev -- --port "$FRONTEND_PORT" --host 0.0.0.0 > "$LOG_DIR/frontend.log" 2>&1
) &
FRONTEND_PID=$!

printf "%s\n%s\n" "$BACKEND_PID" "$FRONTEND_PID" > "$PID_FILE"

for _ in $(seq 1 30); do
  if port_in_use "$FRONTEND_PORT"; then
    break
  fi
  if ! kill -0 "$FRONTEND_PID" 2>/dev/null; then
    log_err "Vite frontend exited unexpectedly! Check $LOG_DIR/frontend.log:"
    cat "$LOG_DIR/frontend.log" >&2
    stop_services
    exit 1
  fi
  sleep 0.3
done

TUNNEL_PID=""
PUBLIC_URL=""
if [ "$ENABLE_TUNNEL" -eq 1 ]; then
  if command -v cloudflared >/dev/null 2>&1; then
    log_info "Starting Cloudflare Quick Tunnel -> http://127.0.0.1:$FRONTEND_PORT ..."
    rm -f "$LOG_DIR/tunnel.log"
    cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$FRONTEND_PORT" > "$LOG_DIR/tunnel.log" 2>&1 &
    TUNNEL_PID=$!
    printf "%s\n" "$TUNNEL_PID" >> "$PID_FILE"
    for _ in $(seq 1 40); do
      PUBLIC_URL="$(grep -Eo 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' "$LOG_DIR/tunnel.log" | head -n1 || true)"
      [ -n "$PUBLIC_URL" ] && break
      sleep 0.3
    done
  else
    log_warn "未检测到 cloudflared，无法开启外网隧道（可通过 brew install cloudflared 安装）"
  fi
fi

echo ""
log_ok "========================================================"
log_ok " Creator Dev Stack 已启动！"
log_ok "  Frontend : http://localhost:$FRONTEND_PORT"
[ -n "$PUBLIC_URL" ] && log_ok "  Public   : $PUBLIC_URL"
log_ok "  Backend  : http://127.0.0.1:$APP_PORT  (Go)"
log_ok "  Collab WS: ws://127.0.0.1:$COLLAB_WS_PORT  (及 /ws 同源代理)"
log_ok "  Models   : ${RUST_AI_BASE_URL:-算汐 with SUANXI_API_KEY, otherwise the built-in gateway}"
log_ok "  Logs     : $LOG_DIR/{backend,frontend,tunnel}.log"
log_ok "  Stop     : ./start-dev.sh stop  (或按 Ctrl+C)"
log_ok "========================================================"
echo ""

if [ "$BG_MODE" -eq 1 ]; then
  exit 0
fi

cleanup() {
  echo ""
  log_info "Shutting down Creator Dev Stack..."
  kill "$BACKEND_PID" "$FRONTEND_PID" ${TUNNEL_PID:+"$TUNNEL_PID"} 2>/dev/null || true
  rm -f "$PID_FILE"
  exit 0
}
trap cleanup INT TERM

# Stream both logs cleanly while keeping foreground process alive
tail -n 20 -f "$LOG_DIR/backend.log" "$LOG_DIR/frontend.log" &
TAIL_PID=$!
wait "$BACKEND_PID" "$FRONTEND_PID" || true
kill "$TAIL_PID" ${TUNNEL_PID:+"$TUNNEL_PID"} 2>/dev/null || true
