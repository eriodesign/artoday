# 多人协作

> [English](../collab-protocol.md) · **简体中文**

## 团队工作事件

团队工作台和各应用使用 [HTTP 接口](api.md#团队工作) 保存数据。[浏览器](../../frontend/src/components/work/useTeamEvents.ts) 通过 fetch 订阅 `GET /api/team/events?after=<cursor>`，JWT 和空间 ID 只放请求头。反向代理需透传 `text/event-stream`，关闭响应缓存和缓冲。会话首次收到 `snapshot`，每帧含 `id` 及 JSON 数据，例如下面这一帧。

```text
id: 821
data: {"cursor":"821","kind":"refresh","role":"editor"}

```

- `cursor` 是十进制字符串，仅供重连使用。`refresh` 表示应重读当前空间数据，`draft.<工作 ID>`、`presence.<工作 ID>` 和 `run.progress` 用于局部刷新。同一游标可有多条临时事件。`role` 是连接账号在此空间最新的角色，用于刷新菜单与编辑权限。事件不带草稿正文、附件或定价，客户端对账号和空间分别缓存。完整历史从 `/works/{id}/events` 读取。
- [服务器](../../backend/internal/collab/events.go) 在事务提交后发布 Redis 提醒。每 3 秒复查权限和数据库事件序号，有任务运行时提示更新进度，空闲约 15 秒发一次 `heartbeat`。单次连接最多 4 分钟，前端用最新游标重连。收到 `revoked` 或 401、403、404 时停止订阅、清缓存并重新读取空间列表。Redis 中断期间，在线标记可能缺失，已提交的工作、审核与批注仍能通过数据库刷新。
- `membership` 通知客户端重读空间、成员目录和团队工作。接受或撤回邀请、变更邀请权、调整直属主管、退出或降级后均会刷新。组织关系写入与工作权限校验共享工作空间事务锁。启动生成的写事务会重新校验，不能复用估价阶段缓存的主管关系。
- `POST /api/works/{id}/presence` 携 `{session,state,instance_id?}`。同一用户的浏览器标签各有会话，状态为 `viewing / editing / away / offline`。前台每 30 秒续期，90 秒无心跳失效。只上报所在工作、应用和状态，个人空间不上报。
- 应用草稿以 `instance + branch_user + target_version_id` 隔离。`base_revision` 冲突返回 HTTP 409，客户端以共同基线合并独立字段，同一字段由用户选择。恢复历史或选择保留本地改动会留存被替换的参数。

## 画布 WebSocket 协议（第一版）

第一版只做「广播复制」：任意客户端的画布操作通过 WebSocket 广播给同一画布
的其他客户端，对方原样 apply 到 store。**不做** CRDT、不做 OT、不做完整
冲突解决——并发编辑同一节点时是「最后写入获胜」。这对单人 + 偶发多人编辑
够用。

当前由 Go 服务的 [`internal/ws`](../../backend/internal/ws/hub.go) 在 `/ws` 上实现：它原样转发 `op` 和 `presence`，并附加发送方的 `from_client_id` 与公开 `from_user_id`。React 前端目前只订阅 `workflow:` 房间接收运行进度，画布编辑通过 REST 保存（见[一致性边界](#一致性边界)）。下文 `ops` 示例中的节点结构沿用旧版 CanvasDoc，仅作协议说明。

## 连接

```
wss://<host>/ws?room=canvas:<画布公开ID>
```

- 浏览器使用 `new WebSocket(url, ['artoday', 'auth.' + token])`，服务端只协商 `artoday`。反向代理须转发 `Sec-WebSocket-Protocol`，避免记录包含令牌的头部。
- 连接成功后服务端推送 `room.joined`，包含 `room`、`client_id` 和 `peers`。每个在线连接包含 `client_id` 和公开 `user_id`。工作流进度订阅使用 `room=workflow:<运行公开ID>`。

## 客户端 → 服务端 / 服务端 → 客户端

所有消息都是 JSON，必带 `type` 字段。

### `op` 编辑操作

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

服务端把 `ops` 原样广播给同 room 的其它连接。同一连接不回显。

### `presence` 鼠标位置（高频）

```json
{
  "type": "presence",
  "user_id": 1,
  "x": 240,
  "y": 120
}
```

服务端广播，前端展示同伴鼠标光标。可选实现。

### `pong` / `ping`

客户端每 25s 发 `{"type":"ping"}`；服务端回 `{"type":"pong"}`。90s 内收不到任何消息的
连接会被断开。

## 一致性边界

- 任何不能用上面 op kind 表达的操作（例如本地撤销重做）**不广播**。每个
  客户端的 history stack 是私有的。
- 「保存」仍由发起方调用 REST `POST /api/projects/{id}/canvas/save`。
  保存后服务端可以选择 broadcast 一条 `doc.snapshot`，但 MVP 不做。

## 安全

- JWT 模式从登录令牌识别用户，忽略 URL 中的用户 ID。无权加入时拒绝握手。收发业务帧时复查令牌、账号状态及资源权限。
- 画布房间限有效协作空间成员。查看者只能接收，所有者和编辑者可以发送编辑与在线状态。工作流进度只允许项目所属账号订阅，业务事件由服务端发送。

## 退化策略

WS 连接断开时前端**不阻塞**编辑——本地照常改本地 doc，只是不同步。重连后
不主动 reconcile（MVP 接受偏差）。

---

## CRDT 模式（已移除）

早期 Vue 前端曾通过 `VITE_COLLAB_MODE=yjs` 连接独立的 y-websocket 服务做字段级 CRDT 合并。当前 React 前端和 Go 后端都不包含 yjs 模式，只提供上面的 JSON 广播协议和团队工作事件。
