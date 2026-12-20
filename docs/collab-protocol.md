# Multi-User Collaboration

> **English** · [简体中文](zh-CN/collab-protocol.md)

## Team Work Events

The Team Workbench and individual apps persist data via the [HTTP API](api.md#team-work). The [browser](../frontend/src/components/work/useTeamEvents.ts) subscribes to `GET /api/team/events?after=<cursor>` via `fetch`, sending the JWT and workspace ID only in request headers. Reverse proxies must pass through `text/event-stream` and disable response caching and buffering. Each session first receives a `snapshot`; every frame includes an `id` and JSON payload, such as the frame below.

```text
id: 821
data: {"cursor":"821","kind":"refresh","role":"editor"}

```

- `cursor` is a decimal string used solely for reconnection. `refresh` indicates current workspace data should be reloaded, while `draft.<work_id>`, `presence.<work_id>`, and `run.progress` trigger partial refreshes. Multiple ephemeral events may share the same cursor. `role` is the connected account's latest role in this workspace, used to refresh menus and edit permissions. Events omit draft bodies, attachments, and pricing; clients cache separately by account and workspace. Full history is fetched from `/works/{id}/events`.
- The [server](../backend/internal/collab/events.go) publishes a Redis notification after a transaction commits. Every 3 seconds it rechecks permissions and the database event sequence, hints progress updates while jobs are running, and sends a `heartbeat` roughly every 15 seconds when idle. Each connection lasts at most 4 minutes, after which the frontend reconnects with the latest cursor. On `revoked` or HTTP 401, 403, or 404, the client stops subscribing, clears caches, and reloads the workspace list. During a Redis outage, online presence markers may be missing, but committed works, reviews, and annotations still refresh from the database.
- `membership` notifies clients to reload workspaces, the member directory, and team works. It fires after accepting or revoking invitations, changing invite permissions, reassigning direct managers, leaving, or demoting members. Organization-chart writes and work permission checks share a workspace transaction lock. Write transactions starting generation re-verify permissions and never reuse manager relationships cached during quoting.
- `POST /api/works/{id}/presence` carries `{session,state,instance_id?}`. Each browser tab for the same user has its own session, with states `viewing / editing / away / offline`. Foreground tabs renew every 30 seconds and expire after 90 seconds without a heartbeat. Only the current work, app, and state are reported; personal workspaces do not report presence.
- App drafts are isolated by `instance + branch_user + target_version_id`. A `base_revision` conflict returns HTTP 409; the client merges independent fields against their common baseline and lets the user resolve conflicts on the same field. Restoring history or choosing to keep local edits preserves the replaced parameters.

## Canvas WebSocket Protocol (v1)

Version 1 performs broadcast replication only: canvas operations from any client are broadcast over WebSocket to all other clients on the same canvas, which apply them verbatim to their store. It does **not** perform CRDTs, OT, or full conflict resolution—concurrent edits to the same node follow last-write-wins. This is sufficient for single-user workflows with occasional multi-user editing.

This is implemented by [`internal/ws`](../backend/internal/ws/hub.go) on `/ws` in the Go service: it forwards `op` and `presence` verbatim while attaching the sender's `from_client_id` and public `from_user_id`. The React frontend currently subscribes only to `workflow:` rooms for run progress; canvas edits are saved via REST (see [Consistency Boundaries](#consistency-boundaries)). The node structure in the `ops` example below follows the legacy `CanvasDoc` and is shown for protocol illustration only.

## Connection

```
wss://<host>/ws?room=canvas:<canvas_public_id>
```

- Browsers connect with `new WebSocket(url, ['artoday', 'auth.' + token])`, and the server negotiates only `artoday`. Reverse proxies must forward `Sec-WebSocket-Protocol` and avoid logging headers containing tokens.
- Upon connection, the server pushes `room.joined` containing `room`, `client_id`, and `peers`. Each online connection includes `client_id` and public `user_id`. Workflow progress subscriptions use `room=workflow:<run_public_id>`.

## Client → Server / Server → Client

All messages are JSON objects and must carry a `type` field.

### `op` Edit Operations

```json
{
  "type": "op",
  "user_id": 1,
  "ops": [
    { "kind": "node.add",    "node": { "id": "abcd1234", "x": 0, "y": 0 } },
    { "kind": "node.update", "id": "abcd1234", "patch": { "x": 100 } },
    { "kind": "node.remove", "id": "abcd1234" },
    { "kind": "doc.meta",    "patch": { "width": 1920 } }
  ]
}
```

The server broadcasts `ops` verbatim to all other connections in the same room. Messages are not echoed back to the sending connection.

### `presence` Cursor Position (High Frequency)

```json
{
  "type": "presence",
  "user_id": 1,
  "x": 240,
  "y": 120
}
```

Broadcast by the server so the frontend can display peer mouse cursors. Optional implementation.

### `pong` / `ping`

Clients send `{"type":"ping"}` every 25s; the server replies with `{"type":"pong"}`. Connections that send no messages within 90s are disconnected.

## Consistency Boundaries

- Any operation that cannot be expressed with the `op` kinds above (such as local undo/redo) is **not broadcast**. Each client's history stack is private.
- Saving is still performed by the initiating client via REST `POST /api/projects/{id}/canvas/save`. After saving, the server could optionally broadcast a `doc.snapshot`, though the MVP omits this.

## Security

- In JWT mode, the user is identified from the login token and any user ID in the URL is ignored. Unauthorized joins are rejected at handshake. Tokens, account status, and resource permissions are rechecked when sending or receiving application frames.
- Canvas rooms are limited to valid workspace members. Viewers can only receive; owners and editors can send edits and presence updates. Workflow progress rooms allow subscriptions only from the project's owning account, and business events are emitted exclusively by the server.

## Degradation Strategy

When the WebSocket connection drops, the frontend does **not** block editing—local edits continue against the local document without syncing. On reconnect, no active reconciliation is performed (the MVP accepts divergence).

---

## CRDT Mode (Removed)

Earlier Vue frontends supported `VITE_COLLAB_MODE=yjs` to connect to an independent `y-websocket` service for field-level CRDT merging. Neither the current React frontend nor the Go backend includes `yjs` mode; only the JSON broadcast protocol and Team Work events above are provided.
