# 架构总览

> [English](../architecture.md) · **简体中文**

本文描述当前实现：Go 后端（`backend/`）和 React 19 + Vite 前端（`frontend/`）。早期版本使用 PHP（Webman）后端、Vue + Konva 前端和可选的 Python 队列 worker，这些代码不在公开仓库中。

## 分层

```
浏览器   React 19 + TypeScript + Vite
         React Flow 无限画布 · Zustand stores · lib/http.ts（统一响应包装）
   │
   │  HTTP /api/* · SSE · WebSocket /ws
   ▼
Go 后端  backend/cmd/server
         internal/handlers   路由与处理
         internal/agent      设计智能体与工具
         internal/flowrun    服务端流程运行
         internal/collab     团队工作
         internal/billing    积分账本
         internal/storage    文件与像素处理
         internal/ws         WebSocket 房间
         internal/rustai     模型网关客户端
   │
   ├──► MySQL · Redis · 文件存储
   └──► 模型网关：算汐（默认）或进程内的 internal/gateway
```

## 模块边界

- handlers 只做鉴权后的参数校验、调用业务包，并经 `internal/httpx` 返回统一的 `{code, message, data}` 包装。
- 业务表以 `ai_` 为前缀。迁移文件在 `backend/database/migrations`，服务启动时自动执行，也可用 `go run ./cmd/migrate`。
- 所有模型调用都走同一套网关协议（[gateway-protocol.md](gateway-protocol.md)），由算汐或内置网关提供，提供商配置见 [providers.md](providers.md)。业务代码不直接调用具体厂商。
- 画布文档由前端定义，后端按整份 JSON 存取，不解析内部结构（[canvas-schema.md](canvas-schema.md)）。

## AI 调用路径

1. 画布智能体：`POST /api/agent/stream` 以 SSE 返回 AG-UI 事件，每次工具调用在画布上落成一个 AI 节点。
2. 画布节点：经[节点后台任务](api.md#画布节点后台任务)提交，关闭页面后可续读事件。
3. 应用、批量和模特生成：`POST /api/flow-runs` 由 `internal/flowrun` 在服务端调度，关页不中断（[async-worker.md](async-worker.md)）。
4. 早期的 `/api/ai/chat`、`/api/ai/generate-image`、`/api/ai/design-plan` 仍保留，同步执行并记录到 `ai_prompt_runs`。

## 扩展指引

- 接入新的模型提供商：按 [providers.md](providers.md) 配置内置网关，或接任何实现 [网关协议](gateway-protocol.md) 的远程网关。
- 新增画布节点类型：前端规格在 `frontend/src/lib/opNodes.ts`，服务端端口表在 `backend/internal/flowrun/ports.json`，两处同步修改（见 [studio-board.md](studio-board.md)）。
- 多人协作：团队工作见 [team-work.md](team-work.md)，实时事件与 WebSocket 见 [collab-protocol.md](collab-protocol.md)。

## 关键文件入口

- `backend/cmd/server/main.go` — 服务启动
- `backend/internal/handlers/server.go` — 路由总表
- `backend/internal/config/config.go` — 环境变量
- `frontend/src/App.tsx` — 前端路由
- `frontend/src/types/board.ts` — 画布文档 BoardDoc
- `frontend/src/stores/board.ts` — 画布状态、撤销与保存
- `frontend/src/lib/opNodes.ts` — 画布节点规格
