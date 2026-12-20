# Artoday

**开源的 AI 设计工作室。** 说出需求，智能体在无限画布上规划并执行；它的每一步都会变成可查看、可重新连线、可单独重跑的节点。内置应用把同样的流程做成表单：商品图、详情页、海报、换模特、短视频。接一个[算汐](https://suanxi.app)密钥即可使用全部模型，也可以用你自己的服务商密钥；没有密钥也能离线体验演示模式。

[English](README.md)

## 功能

- **画布 + 智能体**：和设计智能体对话，它把图片、文字、视频和版式画板放到无限画布上；用 `@` 引用素材，花钱前先确认。
- **可组装的流程**：每个 AI 步骤都是节点（生图、改图、遮罩与合成、文本、视频、质检评分）。连线、调参，只重跑改动过的部分；流程可以存成自己的应用。
- **电商应用**：主图、详情页、海报、买家秀、SKU 图、换装与换模特（商品像素锁定）、表格批量；服务端运行，关掉页面也会继续。
- **模特库**：AI 模特或经授权的真人模特，多视图身份包保证一致性。
- **视频**：分镜成片、时间轴剪辑、拆镜分析。
- **模型随你选**：默认接[算汐](https://suanxi.app)网关（一个密钥覆盖文本、图片和视频模型）；也可以通过内置网关用自己的 OpenAI 兼容接口（OpenAI、OpenRouter、LiteLLM、Ollama）、Google Gemini（Nano Banana、Veo）、fal.ai 和 Replicate 密钥，见 [docs/providers.md](docs/providers.md)。
- **开放 API 与 MCP**：用 HTTP 调用应用并接收回调，或从 MCP 客户端操作画布。
- 实时协作、版本历史，导出 PNG / PSD / PPTX / DOCX，界面支持七种语言。

## 快速开始

需要 Docker（含 Compose）。

```bash
cp .env.example .env
# 设置 APP_KEY（openssl rand -hex 32）
# 推荐：设置 SUANXI_API_KEY（在 https://suanxi.app 申请）
docker compose up
```

打开 <http://localhost:5173>。首次启动会创建管理员账号，密码只在后端日志里打印一次：

```bash
docker compose logs backend | grep "first account"
```

设置 `SUANXI_API_KEY` 后即可使用算汐的全部文本、图片和视频模型；也可以改填自己的 `GEMINI_API_KEY`、`OPENAI_API_KEY`、`FAL_KEY` 或 `REPLICATE_API_TOKEN`。一个密钥都没有时，内置网关使用**演示服务商**：所有功能都能完整跑通，图片和视频是占位内容，请求不会离开你的电脑。

## 本地开发

需要 Go 1.24+、Node.js 20+、MySQL 8、Redis 7、FFmpeg（视频工具）。

```bash
# 后端：读取 backend/.env（参考 .env.example），启动时自动执行数据库迁移
cd backend && go run ./cmd/server

# 前端：Vite 运行在 http://localhost:5173，/api 代理到后端
cd frontend && npm install && npm run dev
```

检查：

```bash
cd backend && go test ./...
cd frontend && npm run typecheck && node --test tests/*.test.mjs
cd mcp && npm test
```

## 架构

| 部分 | 路径 | 技术栈 |
|---|---|---|
| API、智能体、流程运行时、模型网关 | `backend/` | Go、MySQL、Redis |
| Web 应用 | `frontend/` | React 19、TypeScript、Vite、React Flow、Zustand、Tailwind CSS 4 |
| 画布 MCP 服务 | `mcp/` | Node.js |

后端通过一套 HTTP 协议调用模型（[docs/gateway-protocol.md](docs/gateway-protocol.md)），默认由 `backend/internal/gateway` 在进程内提供，也可以接任何兼容的远程网关。画布文档格式见 [docs/canvas-schema.md](docs/canvas-schema.md)，REST API 见 [docs/api.md](docs/api.md)。

## 参与贡献

欢迎贡献，请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。贡献者在第一次提交 Pull Request 时通过机器人签署一次贡献者许可协议（CLA）。安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 许可证

Artoday 以 [GNU Affero 通用公共许可证 v3.0 或更新版本](LICENSE) 发布。如果你把修改后的版本作为网络服务提供，必须向它的用户提供相应源码。第三方声明见 [NOTICE](NOTICE)。
