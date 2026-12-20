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

### 让 AI 帮你安装

把下面这句话发给能操作本机终端的 AI 助手。

> 请从 https://github.com/eriodesign/artoday 获取 Artoday，阅读仓库根目录的 INSTALL.md，按 AI 安装流程完成本机安装。验证登录页和健康检查，告诉我访问地址和初始密码文件位置。不要展示密钥、覆盖旧数据或调用付费模型。

### 本机安装（无需 Docker）

在 macOS 或 Linux 上准备 Python 3.9+、Go 1.24+、Node.js 22+、npm、MySQL 8 服务端和客户端、Redis 7+、FFmpeg。首次构建需要联网。无需手动建库或启动数据库服务。

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
./install.sh
```

打开终端返回的登录地址，用 `admin@localhost` 和本机 `.artoday/.env` 中的 `ADMIN_PASSWORD` 登录。可直接体验演示模式。希望自动选择本机或 Docker 时，首次运行用 `./install.sh auto`。详见[安装、停止和更新](INSTALL.md)。

### 直接使用 Docker Compose

以下命令适用于单独的新安装，使用独立的数据卷。已经用安装器启动过的用户，请继续用 `./install.sh` 管理。

安装带 Compose v2 的 Docker。首次构建需要联网下载镜像和依赖。没有模型密钥也能体验。

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
docker compose up -d --build --wait
docker compose logs backend
```

1. 在日志里找到 `first account`，保存该行的初始密码。打开 <http://localhost:5173/login>，用 `admin@localhost` 登录。无需注册或邮件验证码。日志包含密码，请勿公开。
2. 登录后点「新建画布」，尝试文字生图。未配置模型密钥时，演示模式提供占位图片、示例视频和模拟回复，不能用来评估真实生成质量。管理入口在「设置 → 管理后台」或 [/bm](http://localhost:5173/bm)。
3. 要接入真实模型，请先保存初始密码，再将 `.env.example` 复制为 `.env`（已有文件时直接编辑）。按 [模型配置](docs/providers.md) 填写密钥，再运行 `docker compose up -d --wait`。请同时检查终端环境里已有的密钥，真实调用可能产生费用。

默认只在本机开放网页端口，API 和文件使用同一地址。若 5173 被占用，在 `.env` 写入 `WEB_PORT=5174` 再启动。启动异常时检查 `docker compose ps` 和 `docker compose logs --tail=80 backend frontend`。

**保留数据**　用 `docker compose stop` 和 `docker compose start` 暂停和恢复。备份数据库、`backend_storage` 和 `backend_keys` 卷。不要用 `down -v`，也不要更换已有的 `APP_KEY`，它关系到登录和项目编号。旧安装请保留原来的 `.env`、密钥和 Compose 项目名。账号仅在空库创建，重建容器不会重置密码。可在首次启动前设置 `ADMIN_EMAIL` 和 `ADMIN_PASSWORD`，设置 `ADMIN_STUDIO=false` 可将管理员限制在后台。

## 本地开发

需要 Go 1.24+、Node.js 22+、MySQL 8、Redis 7、FFmpeg（视频工具）。

```bash
# 后端：读取 backend/.env（参考 .env.example），启动时自动执行数据库迁移
cp -n .env.example backend/.env
# 先创建空数据库。在 backend/.env 设置 APP_KEY（openssl rand -hex 32）、
# DB_HOST、DB_DATABASE、DB_USERNAME、DB_PASSWORD 和 REDIS_HOST。
(cd backend && go run ./cmd/server)

# 前端：Vite 运行在 http://localhost:5173，/api 代理到后端
(cd frontend && npm ci && npm run dev)
```

检查：

```bash
(cd backend && go test ./... -skip TestFullStackEndToEndWithLiveRustAI)
(cd frontend && npm run typecheck && node --test tests/*.test.mjs)
(cd mcp && npm ci && npm test)
python3 scripts/test-compose.py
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
