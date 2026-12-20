# Contributing to Artoday

Thanks for your interest! Bug reports, fixes, new providers, translations and documentation are all
welcome.

## Before you start

- For anything larger than a small fix, open an issue first so we can agree on the approach.
- Contributions are accepted under the project's licence (AGPL-3.0-or-later). The first time you open
  a pull request, a bot asks you to sign the [Contributor License Agreement](CLA.md) — once, for all
  future contributions.
- Be kind: this project follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Development setup

See [README.md](README.md#development). The fastest loop is the offline demo provider: leave every
provider key unset and the whole app runs without network access or cost.

## Checks before a pull request

```bash
cd backend && gofmt -l ./internal ./cmd && go vet ./... && go test ./...
cd frontend && npm run typecheck && node --test tests/*.test.mjs && npm run build
cd mcp && npm test
```

Integration tests use the database configured in `backend/.env`; point it at a scratch database.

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
- Code comments may be in English or Chinese; new code should prefer English.

## Adding a model provider

1. Implement `provider.Provider` in `backend/internal/gateway/providers/<name>/` (see `fal` for a
   template-driven adapter, `gemini` for a native one) with tests against a fake upstream.
2. Register it in `backend/internal/gateway/builtin/builtin.go` and add its key and models to
   `catalog/models.yaml`.
3. Document the variables in `docs/providers.md`.

## Pull requests

Keep them focused, describe what changed and how you verified it, and include screenshots for UI
changes (light and dark theme).
