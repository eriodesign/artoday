# Artoday

**An open-source AI design studio.** Describe what you need and an agent plans it on an infinite
canvas; every step it takes becomes a node you can inspect, rewire and re-run. Ready-made apps turn
the same workflows into forms for product photos, detail pages, posters, model swaps and short
videos. Connect one [算汐 (Suanxi)](https://suanxi.app) key for every model, bring your own provider
keys, or run the offline demo with none.

[简体中文](README.zh-CN.md)

## Features

- **Canvas + agent** — chat with a design agent that places images, text, video and layout frames on
  an infinite canvas, references your assets with `@`, and asks before spending.
- **Composable workflows** — each AI step is a node (generate, edit, masks and compositing, text,
  video, QA scoring). Connect, tune and re-run only what changed; save flows as reusable apps.
- **Apps for e-commerce** — main images, detail pages, posters, buyer shows, SKU sets, outfit and
  model swaps with pixel-locked products, batch edits from a spreadsheet, server-side runs that keep
  going after the tab closes.
- **Model library** — consistent AI or consented real models with multi-view identity packs.
- **Video** — storyboards to clips, timeline editing, shot analysis.
- **Models your way** — the [算汐](https://suanxi.app) gateway (one key for text, image and video
  models), or your own OpenAI-compatible (OpenAI, OpenRouter, LiteLLM, Ollama), Google Gemini (Nano
  Banana, Veo), fal.ai and Replicate keys through a built-in gateway; see
  [docs/providers.md](docs/providers.md).
- **Open API and MCP** — run apps over HTTP with webhooks, or drive the canvas from an MCP client.
- Real-time collaboration, version history, export to PNG / PSD / PPTX / DOCX, UI in seven languages.

## Quick start

### Ask an AI assistant to install

Paste this into a coding assistant with access to your local terminal.

> Get Artoday from https://github.com/eriodesign/artoday and follow the AI installation steps in INSTALL.md. Verify the login page and health endpoint. Return the local URL and path to the initial password file. Keep secrets private, preserve existing data and skip paid models.

### Native installation without Docker

On macOS or Linux, install Python 3.9+, Go 1.24+, Node.js 22+, npm, MySQL 8 server and client, Redis 7+ and FFmpeg. The initial build needs internet access. The installer starts its own database services.

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
./install.sh
```

Open the printed URL and sign in as `admin@localhost` using `ADMIN_PASSWORD` in your local `.artoday/.env`. Demo mode works without model keys. To select native or Docker automatically, use `./install.sh auto` for the first start. See [installation and maintenance](INSTALL.md).

### Direct Docker Compose

Use this option for a separate new installation with its own volumes. If you started with the installer, keep using `./install.sh` to manage it.

Install Docker with Compose v2. The first build downloads images and dependencies. You can try the studio without a model key.

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
docker compose up -d --build --wait
docker compose logs backend
```

1. Save the password on the `first account` log line. Sign in at <http://localhost:5173/login> as `admin@localhost`. You can skip registration and email setup. Keep the log private.
2. Choose **New canvas** and try a text-to-image request. Without keys the demo returns placeholder images, sample clips and simulated replies. Open **Settings → Admin console** or [/bm](http://localhost:5173/bm) for administration.
3. For real generation, save the initial password before recreating containers. Copy `.env.example` to `.env` if it does not already exist, add a key following [provider setup](docs/providers.md), then run `docker compose up -d --wait`. Check keys already exported in your shell too. Live requests may incur charges.

The web port is bound to loopback. API and media use the same address. If 5173 is busy, put `WEB_PORT=5174` in `.env` and start again. For startup issues, check `docker compose ps` and `docker compose logs --tail=80 backend frontend`.

**Keep your data.** Pause and resume with `docker compose stop` and `docker compose start`. Back up the database, `backend_storage` and `backend_keys`. Avoid `down -v`. Keep your Compose project name and existing `.env` when upgrading. Changing `APP_KEY` changes public IDs and invalidates sessions. Only empty databases get an initial account. Optionally set `ADMIN_EMAIL` and `ADMIN_PASSWORD` before first startup. Set `ADMIN_STUDIO=false` to restrict the administrator to the console.

## Development

Requirements: Go 1.24+, Node.js 22+, MySQL 8, Redis 7, FFmpeg (video tools).

```bash
# backend — reads backend/.env (see .env.example); runs migrations on start
cp -n .env.example backend/.env
# Set APP_KEY (openssl rand -hex 32), DB_HOST, DB_DATABASE, DB_USERNAME, DB_PASSWORD
# and REDIS_HOST in backend/.env. Create the empty database first.
(cd backend && go run ./cmd/server)

# frontend — Vite on http://localhost:5173, proxies /api to the backend
(cd frontend && npm ci && npm run dev)
```

Checks:

```bash
(cd backend && go test ./... -skip TestFullStackEndToEndWithLiveRustAI)
(cd frontend && npm run typecheck && node --test tests/*.test.mjs)
(cd mcp && npm ci && npm test)
python3 scripts/test-compose.py
```

## Architecture

| Part | Path | Stack |
|---|---|---|
| API, agent, workflow runtime, model gateway | `backend/` | Go, MySQL, Redis |
| Web app | `frontend/` | React 19, TypeScript, Vite, React Flow, Zustand, Tailwind CSS 4 |
| MCP server for the canvas | `mcp/` | Node.js |

The backend talks to models through one HTTP protocol ([docs/gateway-protocol.md](docs/gateway-protocol.md)),
served in-process by `backend/internal/gateway` or by any compatible remote gateway. The canvas
document format is described in [docs/canvas-schema.md](docs/canvas-schema.md) and the REST API in
[docs/api.md](docs/api.md).

## Contributing

Contributions are welcome — please read [CONTRIBUTING.md](CONTRIBUTING.md). Contributors sign a
Contributor License Agreement once, through a bot on the first pull request. Report security issues
privately as described in [SECURITY.md](SECURITY.md).

## License

Artoday is free software under the [GNU Affero General Public License v3.0 or later](LICENSE). If you
run a modified version as a network service, you must offer its source to its users. Third-party
notices are in [NOTICE](NOTICE).
