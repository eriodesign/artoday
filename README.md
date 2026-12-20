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

Requirements: Docker with Compose.

```bash
cp .env.example .env
# set APP_KEY (openssl rand -hex 32)
# recommended: set SUANXI_API_KEY (get one at https://suanxi.app)
docker compose up
```

Open <http://localhost:5173>. The first start creates an administrator account; its password is
printed once in the backend log:

```bash
docker compose logs backend | grep "first account"
```

With `SUANXI_API_KEY` set, every text, image and video model of 算汐 is available. You can instead
add your own `GEMINI_API_KEY`, `OPENAI_API_KEY`, `FAL_KEY` or `REPLICATE_API_TOKEN`. With no key at all
the built-in gateway runs a **demo provider**: everything works end to end with placeholder images
and sample videos, and nothing leaves your machine.

## Development

Requirements: Go 1.24+, Node.js 20+, MySQL 8, Redis 7, FFmpeg (video tools).

```bash
# backend — reads backend/.env (see .env.example); runs migrations on start
cd backend && go run ./cmd/server

# frontend — Vite on http://localhost:5173, proxies /api to the backend
cd frontend && npm install && npm run dev
```

Checks:

```bash
cd backend && go test ./...
cd frontend && npm run typecheck && node --test tests/*.test.mjs
cd mcp && npm test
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
