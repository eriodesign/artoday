# Contributing to Artoday

Thanks for your interest! Bug reports, fixes, new providers, translations and documentation are all
welcome.

## Before you start

- For anything larger than a small fix, open an issue first so we can agree on the approach.
- Contributions follow the [project license](LICENSE) (AGPL-3.0-or-later).
  The [contributor agreement](CLA.md) is a draft and is currently inactive.
- Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Development setup

Use [native development mode](INSTALL.md#local-development) for hot reload. Check the
[requirements](README.md#local-installer) first. Run `./install.sh dev` and open the login URL printed
in the terminal. Leave provider keys unset for demo results. Installing dependencies and fetching
remote media still require a network connection.

## Checks before a pull request

```bash
# Run only with a disposable test database and Redis. CI uses Node.js 24.
(cd backend && gofmt -l ./internal ./cmd && go vet ./... && go run ./cmd/migrate && go test ./... -skip TestFullStackEndToEndWithLiveRustAI)
(cd mcp && npm ci && npm test)
(cd frontend && npm ci && npm run typecheck && node --test --test-concurrency=4 tests/*.test.mjs && npm run build)
python3 scripts/test-install.py
python3 scripts/test-compose.py
```

Configure an empty MySQL database and Redis through `backend/.env` or the environment.
See [CI](.github/workflows/ci.yml) for the service setup. The Compose test needs a running Docker
engine and creates its own temporary project. Use a clean checkout for dependency reinstalls.

## Conventions

- **Interface text is written in Simplified Chinese** and translated at runtime: the Chinese string is
  the dictionary key in `frontend/src/i18n/locales/*.ts`. When you add or change visible text, add the
  same key to every locale (`node frontend/scripts/find-missing-i18n.mjs` lists missing ones). Put
  names inside 「」 and build whole sentences as one template string so they translate cleanly.
- **No purple** anywhere in the UI (including indigo, violet and fuchsia); the accent colours are the
  lime and olive tokens in `frontend/src/styles/global.css`.
- **No hard-coded model ids** in app logic. Ask the catalog for a role (`agent`, `edit`,
  `image_to_video`…) and add models in `backend/internal/gateway/catalog/models.yaml`.
- Keep the canvas document backward compatible: `frontend/src/types/board.ts` is the contract between
  frontend and backend; existing documents must keep loading.
- Write code comments in English. Preserve localization keys, fixture text and proper names.

## Adding a model provider

1. Implement `provider.Provider` in `backend/internal/gateway/providers/<name>/` (see `fal` for a
   template-driven adapter, `gemini` for a native one) with tests against a fake upstream.
2. Register it in `backend/internal/gateway/builtin/builtin.go` and add its key and models to
   `catalog/models.yaml`.
3. Document the variables in `docs/providers.md`.

## Pull requests

Branch from `main` and open a focused pull request. Describe what changed and how you verified it.
Include light and dark screenshots for UI changes. Resolve review conversations, update the branch
and wait for the five required checks (backend, frontend, MCP, first install and secrets) before merging.
