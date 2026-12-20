# Architecture Overview

> **English** · [简体中文](zh-CN/architecture.md)

This document describes the current implementation: the Go backend (`backend/`) and the React 19 + Vite frontend (`frontend/`). Earlier versions used a PHP (Webman) backend, a Vue + Konva frontend, and an optional Python queue worker; that code is not in the public repository.

## Layers

```
Browser     React 19 + TypeScript + Vite
            React Flow infinite canvas · Zustand stores · lib/http.ts (unified response envelope)
   │
   │  HTTP /api/* · SSE · WebSocket /ws
   ▼
Go Backend  backend/cmd/server
            internal/handlers   Routing and request handling
            internal/agent      Design agent and tools
            internal/flowrun    Server-side workflow runs
            internal/collab     Team Work
            internal/billing    Credit ledger
            internal/storage    Files and pixel processing
            internal/ws         WebSocket rooms
            internal/rustai     Model gateway client
   │
   ├──► MySQL · Redis · File storage
   └──► Model gateway: SuanXi (default) or in-process internal/gateway
```

## Module Boundaries

- `handlers` only perform post-authentication parameter validation, call business packages, and return the unified `{code, message, data}` envelope via `internal/httpx`.
- Business tables are prefixed with `ai_`. Migration files live in `backend/database/migrations`; they run automatically on server startup and can also be run manually with `go run ./cmd/migrate`.
- All model calls go through the same gateway protocol ([gateway-protocol.md](gateway-protocol.md)), served by SuanXi or the built-in gateway; see [providers.md](providers.md) for provider configuration. Business code never calls specific vendors directly.
- Canvas documents are defined by the frontend; the backend stores and retrieves the entire JSON blob without parsing its internal structure ([canvas-schema.md](canvas-schema.md)).

## AI Invocation Paths

1. Canvas agent: `POST /api/agent/stream` streams AG-UI events over SSE, materializing each tool call as an AI node on the canvas.
2. Canvas nodes: submitted via [canvas node background jobs](api.md#canvas-node-background-jobs); events can continue to be read after closing the page.
3. Apps, batch jobs, and model generation: `POST /api/flow-runs` is scheduled server-side by `internal/flowrun` and continues running after closing the page ([async-worker.md](async-worker.md)).
4. Legacy `/api/ai/chat`, `/api/ai/generate-image`, and `/api/ai/design-plan` endpoints remain available; they execute synchronously and log to `ai_prompt_runs`.

## Extension Guide

- Integrating a new model provider: configure the built-in gateway per [providers.md](providers.md), or connect any remote gateway implementing the [gateway protocol](gateway-protocol.md).
- Adding a new canvas node type: frontend specs live in `frontend/src/lib/opNodes.ts` and the server-side port table lives in `backend/internal/flowrun/ports.json`; update both in sync (see [studio-board.md](studio-board.md)).
- Multi-user collaboration: see [team-work.md](team-work.md) for Team Work and [collab-protocol.md](collab-protocol.md) for real-time events and WebSockets.

## Key Entry Points

- `backend/cmd/server/main.go` — Server startup
- `backend/internal/handlers/server.go` — Master route table
- `backend/internal/config/config.go` — Environment variables
- `frontend/src/App.tsx` — Frontend routes
- `frontend/src/types/board.ts` — Canvas document `BoardDoc`
- `frontend/src/stores/board.ts` — Canvas state, undo/redo, and saving
- `frontend/src/lib/opNodes.ts` — Canvas node specs
