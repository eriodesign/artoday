# API 列表

> [English](../api.md) · **简体中文**

约定：
- 所有响应统一格式：`{ "code": 0, "message": "ok", "data": ... }`，`code != 0` 即业务错误。
- HTTP 状态码：4xx 为客户端错误（参数/找不到/校验失败），5xx 为服务端。
- 正常登录使用 Bearer JWT。只有模拟模式支持通过 `X-User-Id` 选择测试用户。

## 企业和账号

注册需验证邮箱。个人版创建个人账号，企业版创建独立企业并由注册人担任首位经理。登录和 `GET /api/auth/me` 的用户对象返回 `account_type`（`personal`、`enterprise` 或 `bm`），以及 `enterprise_id`、`enterprise_name`、`enterprise_role`、`home_workspace_id` 和 `shared_workspace_id`。企业角色为 `manager`、`supervisor`、`employee`。升级前的原协作成员保留原空间访问，企业 ID 为空。详见[账号和上线说明](team-work.md)。

| 方法与路径 | 权限与行为 |
|---|---|
| `GET /api/bm/enterprises`、`POST /api/bm/enterprises` | BM 按 `q, page` 查企业或用 `{name}` 创建企业 |
| `GET /api/bm/enterprises/{id}`、`POST /api/bm/enterprises/{id}` | BM 查企业和成员，管理账号及经理任免 |
| `GET /api/enterprise`、`POST /api/enterprise` | 经理查看和管理本人所属企业，含成员、上级、余额和可划拨积分。不可操作其他经理 |
| `GET /api/enterprise/activity` | 经理查看全企业工作、画布项目或应用生成记录。必传 `kind=works`、`projects` 或 `runs`，可用成员 ID `user`、标题 `q` 和 `page` 筛选。包含已归档工作、回收站项目和已移除成员的记录 |
| `GET /api/enterprise/invitations` | 主管查看本人负责的 `groups` 和未过期的 `pending` 邀请 |
| `POST /api/enterprise/invitations` | 主管生成或撤销单次邀请，受邀账号预览及确认，详见下文 |
| `GET /api/enterprise/runs/{id}/results` | 经理查看本企业未关联工作的应用任务最终文本和可展示的输出，支持 `page`。已关联工作走原工作详情和批注接口 |

兼任多家企业经理时，`/api/enterprise` 和 `/api/enterprise/activity` 通过查询参数 `enterprise` 指定企业公开 ID。服务端校验当前任职关系，未指定时按企业 ID 取首个有效的管理身份。工作空间响应包含 `enterprise_id`、`enterprise_name` 和全员空间标记 `common`。创建工作空间时用 `X-Workspace-ID` 指定当前企业下的空间。

列表页从 1 起，每页 25 项。管理接口使用以下 JSON 操作，所有 ID 使用公开字符串。

- `{action:"rename",name}` 修改企业名称。
- `{action:"bind",email,role,lead_id?,team_name?}` 仅 BM 可绑定已注册账号。兼任多家企业仅限经理。绑定保留原有登录和积分，默认不共享已有个人项目、历史任务和资源。创建或绑定主管时传入 `team_name` 可同时创建团队空间及对应主组。
- `{action:"create",name,email,password,role,lead_id?,team_name?}` 开通独立企业账号，初始余额为零。邮箱必须未注册。首位经理由 BM 创建。
- `{action:"role",user_id,role,lead_id?}` 设置角色及全员空间直属上级。省略上级表示清空。主管可向经理汇报，员工还可向主管汇报。仅 BM 可任免经理。
- `{action:"remove",user_id}` 撤销该企业权限并保留历史。还有其他企业身份时可重新登录，否则停用账号。角色改变或移除会使原登录令牌失效。降级或移除最后一名可用经理返回 409。
- `{action:"transfer",user_id,amount,receipt}` 仅经理可从自己的可用积分划给在职主管或员工，金额为 1 到 999999 的整数。凭据要求 6 到 48 位字母、数字、下划线或短横线。余额不足返回 402，重复凭据不会再次扣款。两笔流水和操作记录在同一事务内提交。

主管用 `POST /api/enterprise/invitations` 提交 `{action:"invite",group_id,email}`，只允许选择本人在企业协作空间主管的组。响应中的 `token` 仅返回一次，使用 URL 片段 `/join#<token>` 私发。数据库只存哈希。7 天后过期，重新邀请同一邮箱会撤回旧链接。撤回操作为 `{action:"revoke",id}`。受邀人用指定邮箱登录后提交 `{action:"preview",token}` 查看企业、团队、主管，再提交 `{action:"accept",token}` 确认。绑定、设置上级、主组、加入关联空间与消费邀请在同一事务内完成。不接受跨企业改派、重复使用和已撤销邀请。

## 工作空间

| Method | Path | Body | 说明 |
|---|---|---|---|
| GET | /api/workspaces | - | 列出本人拥有或已加入的空间，返回 `role`、`collaboration` 和 `pending_invites` |
| POST | /api/workspaces | `{name, description?}` | 本企业成员新建空间，自动加入本企业经理，返回空间和协作状态 |
| PUT | /api/workspaces/{id} | `{name, description?}` | 所有者或本企业经理更新工作空间 |

项目列表、项目回收站、新建项目和从模板新建项目接受 `X-Workspace-ID`。省略时企业账号默认使用本人的企业工作空间，个人账号使用个人空间。复制项目沿用原项目所属的空间。空间成员的项目与画布权限见[工作空间协作](#工作空间协作)。`collaboration` 为真时开放[团队工作](#团队工作)。积分和私人素材库继续归账号。

## Project

| Method | Path | Body | 说明 |
|---|---|---|---|
| GET | /api/projects | - | 当前空间项目列表，`personal=1` 只读出本人原有的未归属团队项目 |
| POST | /api/projects | `{name, description?, width?, height?, folder_id?}` | 创建并自动初始化一张空画布 |
| GET | /api/project-folders | - | 当前账号、当前空间的一级文件夹 |
| POST | /api/project-folders | `{name}` | 新建文件夹，名称 1 至 80 个字符 |
| PUT | /api/project-folders/{id} | `{name}` | 重命名文件夹 |
| DELETE | /api/project-folders/{id} | - | 删除文件夹，保留项目并将其移回该空间根目录 |
| PUT | /api/projects/{id}/folder | `{folder_id}` | 移入同空间文件夹，传 null 移回根目录 |
| GET | /api/projects/{id} | - | 详情 |
| PUT | /api/projects/{id} | `{name?, description?, cover_asset_id?}` | 更新 |
| DELETE | /api/projects/{id} | - | 软删除 |
| POST | /api/projects/{id}/duplicate | - | 复制项目（含画布、工作流壳） |

文件夹操作和项目列表、创建、移动均通过 `X-Workspace-ID` 指定工作空间，缺省使用账号默认空间。列表与详情返回 `folder_id`（公开 ID 或 null）。副本沿用原项目的文件夹。

## Canvas

| Method | Path | Body | 说明 |
|---|---|---|---|
| GET | /api/projects/{projectId}/canvas | - | 返回主画布的 id、canvas_json 和 revision，主画布不存在时创建。可用 canvas_id 查询指定画布 |
| POST | /api/projects/{projectId}/canvas/save | `{canvas_id?, canvas_json, base_revision?}` | 写入完整文档，返回 id、saved、revision |
| POST | /api/canvas/{id}/export/png | `{data_url: "data:image/png;base64,..."}` | 持久化前端导出的 PNG，返回 Asset |

Studio 保存已有画布时将上次读取或保存返回的 `revision` 原样传入 `base_revision`，并提供对应的 `canvas_id`。版本值为存储的画布 JSON 的 SHA-256 摘要，客户端无需自行生成。服务端在同一次数据库更新里比较版本。版本过期时返回 HTTP 409 和 `canvas_conflict`，客户端应暂停自动重试并提供另存副本的入口。仅提交文档且内容与当前版本完全相同时，重复提交可以成功。省略版本号的旧客户端仍可覆盖写入。无需新增数据库字段。

## Asset

| Method | Path | Body | 说明 |
|---|---|---|---|
| POST | /api/assets/upload | multipart `file`, `project_id?`, `group?`, `tags?` | 个人素材库可上传图片、视频、音频、PDF、TXT 和 ZIP。返回存储 URL、`mime_type` 和 `file_size`（字节）。标签与更新素材时的格式相同。 |
| GET | /api/assets | `scope?`, `type?`, `group?`, `q?`, `before_id?`, `limit?` | `type` 省略时不过滤文件类型。可选 `image`、`video`、`audio`、`pdf`、`other`。按文件类型过滤后再分页。PDF 按 MIME 或文件后缀区分，存储类型仍可为 `other`。其他文件包括 TXT、ZIP，不含 PDF。返回 `items` 和 `next_before_id`，每项含可空的 `mime_type` 和 `file_size`。 |
| GET | /api/projects/{projectId}/assets | - | 项目下素材列表 |
| DELETE | /api/assets/{id} | - | 删除（同时删本地文件） |
| POST | /api/import/video-link | `{url, project_id?}` | 导入 TikTok、Instagram Reels 或视频直链，返回 `{asset_id, url, poster_url, platform, title, author, duration, width, height, transcript, transcript_cues, source_url, cached}`。同账号按视频标识复用，签名直链保留查询参数。YouTube、抖音没有可复用文件时返回 422 并提示本地上传，不发起付费查询。先验证视频流再查询字幕，视频限 80 MiB。 |
| POST | /api/video/trim | `{asset_id?, url?, start_sec, end_sec, project_id?}` | FFmpeg 裁剪已授权的视频，生成 MP4、封面与对应的 `transcript_cues`。每项 `{start,end,text}` 的时间从截取片段起点算起，单位为秒。无时间码的全文字幕不带入片段。 |

### 模特图片预览

`GET /api/talents` 和 `GET /api/talents/{id}` 用 `cover_display_url` 展示封面，详情用 `assets[].display_url` 展示生成图。草稿或启用状态下，AI 模特与授权有效的真人模特都优先展示已生成的自有 CDN 图片。新生成的正面候选与标准视图若已登记为用户的稳定 CDN 图片，直接保存该地址和尺寸，不再下载到模特私有目录。旧记录仍可用 `cover_url` 和 `assets[].url` 的签名副本回退。画布和流程经 `views` 或 `talent_pack` 取图时复用匹配本人素材的 CDN 地址，未登记的旧图保留签名输入。上传原照、上传后设为基准的照片、授权凭证与模特视频仍用签名访问。

### 模特资料和原照生成

`PUT /api/talents/{id}` 的 `attributes` 使用与创建相同的字段，包括 `age`、`gender`、`heritage`、`skin_tone`、`body_type`。提交时整体替换，编辑器会保留未展示的属性。修改档案不会自动生图或覆盖既有照片。

`POST /api/talents/{id}/generate` 使用 `kind=front_from_photos` 时可提交 `reference_asset_id` 指定首张原照。仅接受该档案中已通过、没有生成记录的原始照片或上传的正面照。所选照片失效时返回 422。未指定时优先使用已设为正面基准的原照，再按上传时间倒序补足至多四张。真人和 AI 模特的正面候选及标准视图默认将长发收成低发髻，短发向后梳，露出额头和耳朵。真人保留原照发际线、发色与发质。非空的 `base_hair` 可覆盖默认发型。

### 真人模特肖像授权

`POST /api/talents` 创建 `source=real` 档案时须提交 `consent.third_party_ai_processing=true`，缺失或为假时返回 422。确认使用 `PUT /api/talents/{id}` 和相同的 consent 对象。新界面只提交勾选项，无需填写范围、期限或上传凭证。无期限的确认返回 `consent_expires_at=null`。旧客户端提交的明确日期仍会校验，已有期限继续生效。过期或缺少授权的档案无法用于生成或读取私有照片，需重新确认。

## AI

| Method | Path | Body | 说明 |
|---|---|---|---|
| POST | /api/ai/chat | `{prompt, project_id?}` | 通用对话，返回 `{reply, suggestions[]}` |
| POST | /api/ai/generate-image | `{prompt, width?, height?, n?, project_id?}` | 生图，并自动落 Asset |
| POST | /api/ai/design-plan | `{brief, project_id?, context?}` | 结构化设计方案 |

包含四种建议类型的 `suggestions` 数组示例

```json
[
  { "type": "text", "title": "...", "content": "..." },
  { "type": "image_task", "title": "...", "prompt": "...", "count": 1, "size": "1080x1440" },
  { "type": "palette", "title": "...", "colors": ["#202712", "#FFFFFF"] },
  { "type": "design_plan_hint", "title": "...", "intent": "campaign_design" }
]
```

`design-plan` 返回 schema：

```json
{
  "intent": "campaign_design",
  "deliverables": [{ "type": "poster", "platform": "xiaohongshu", "size": "1080x1440" }],
  "brand_direction": { "style": "...", "colors": ["..."], "font_style": "..." },
  "tasks": [{ "type": "copywriting", "title": "..." }]
}
```

## AI Runs

上述 `/api/ai/*` 接口同步执行，每次调用都会落地一行 `ai_prompt_runs`，可用下面两个接口查询。

| Method | Path | 说明 |
|---|---|---|
| GET | /api/ai/runs?project_id=&intent= | 当前用户的 run 列表（最多 50 条） |
| GET | /api/ai/runs/{id} | 单条 run，含 status / output_json / error_message |

`intent` 可选值：`chat`、`image`、`design_plan`。

## Workflow

| Method | Path | Body | 说明 |
|---|---|---|---|
| GET | /api/projects/{projectId}/workflow | - | 返回 `{workflow, nodes[], edges[]}` |
| POST | /api/projects/{projectId}/workflow/save | `{name?, nodes, edges}` | 整体替换 nodes/edges |
| POST | /api/workflow/{id}/run | - | 拓扑排序模拟运行，返回 `{order, log[]}` |

节点结构：

```json
{
  "node_key": "abc12345",
  "type": "brief|copy|image_gen|export",
  "position_x": 120,
  "position_y": 200,
  "config_json": { "brief": "..." }
}
```

边结构：

```json
{
  "source_node_key": "...",
  "target_node_key": "...",
  "source_handle": null,
  "target_handle": null
}
```

## Artoday 画布、个人资料和回收站补充

以下接口沿用登录鉴权、公开 ID 和现有响应包装。读写范围限当前用户。先应用 `2026_12_12_000032_profile.sql`，再切换包含新资料查询的服务。

| 方法和路径 | 请求和响应 |
| --- | --- |
| `GET /api/auth/me` | 用户资料增加 `occupation`、`bio`。 |
| `PUT /api/auth/me` | 提交 `{name, occupation, bio, avatar_id?}`，返回更新后的用户。名称必填，三个文本字段上限依次为 120、80、500 个字符。职业和简介省略时清空。头像只接受本人的上传图片 ID，省略或空串沿用当前值。校验失败返回 422。 |
| `GET /api/projects?scope=trash` | 列出本人的软删除项目。一般项目列表排除软删除项目。 |
| `POST /api/projects/{id}/restore` | 清除项目的删除时间，返回 `{id, restored: true}`。无权访问、项目不存在或已恢复时返回 404。 |
| `GET /api/assets?scope=trash` | 列出本人隐藏的素材。通过 `PUT /api/assets/{id}` 提交 `{"hidden":false}` 恢复，保留原文件和画布中的引用。 |
| `GET /api/canvas/{id}/versions/{versionId}` | 返回只读 `{canvas_json}`。版本须匹配画布，且所属项目仍可访问。无权访问或找不到时返回 404。 |

版本面板的「打开副本」先读取快照，然后创建项目并调用新项目的画布保存接口。旧的原地恢复接口仍然保留。单图比较只改变选区和视口。以上两条路径都沿用现有 BoardDoc 格式。


## 爆款社区

登录后可在 `/community` 查看全站公开作品。用户与后台管理员共用读取接口。作品、项目均使用公开 ID。

| 请求 | 行为 |
| --- | --- |
| `GET /api/community` | 默认按最新发布排序。可传 `id` 查单条，`scope=mine/saved` 查我的发布或收藏，`kind=image/video/text`、`source=user/system`、`access=reference/free/paid/remix` 可组合筛选。这里的 `remix` 包括所有可复刻作品。用 `q` 搜索标题、正文、用户昵称及系统译文。传最后一条的 `before` ID 翻页，每页至多 24 条，返回 `{items,more}`。 |
| `POST /api/community` | 发布用户作品，成功返回 201 和 `{id}`。来源、作者和素材类型由服务端确定。 |
| `PUT /api/community/{id}/save` | 提交 `{"saved":true}` 收藏，传 `false` 取消，重复请求幂等。 |
| `POST /api/community/{id}/remix` | 传 `{expected_price}` 确认本次应付积分，返回 `{project_id,charged}`。首次创建返回 201，已有副本返回 200 和 0 扣费。 |
| `DELETE /api/community/{id}/snapshot` | 作者永久停止复刻。清除快照，仅保留公开展示内容和已有副本。 |
| `DELETE /api/community/{id}` | 作者下架，停止展示和创建副本，移除快照及其文件引用。 |
| `POST /api/bm/community`、`DELETE /api/bm/community/{id}` | 限后台管理员发布系统采集或下架社区作品，写入后台操作记录。 |

发布需传 `title`（1–100 字）、`access`、`consent: true`，并至少提供一项正文 `body`（最多 4000 字）、来源 `link`（HTTP(S)，最多 1024 字节）、公开展示 `preview`（按顺序排列的本人图片或视频 URL，最多 9 份）。有视频归为视频，其次为图文，其余为文案与链接。保存来源链接不会发起抓取。采集表单可主动调用已有的 `POST /api/import/link` 从公开商品页或图片直链提取图片并存入个人素材库，标题、正文可编辑，展示项单独勾选。视频可上传或从素材库选择。仅供参考用 `access=reference`，不读取画布。免费复刻用 `free`，以上两种 `price` 均为 0。积分复刻用 `paid`，价格为 1–100000 的整数。可复刻作品另需本人 `project_id` 及主画布的 `revision`，预览必须来自该版画布。

列表仅返回展示信息、`preview: [{type,url}]`、元素与素材数量、收藏与复刻统计、本人状态 `mine/saved/unlocked/copy_id` 等。复刻时服务端检查[发布快照](canvas-schema.md#社区复刻快照)，个人项目、素材记录、解锁和扣费在同一事务中写入。作者自用免费。每位用户每条作品只扣一次，已解锁且原副本在回收站时可在作品仍允许复刻期间免费重建。积分由平台扣收，暂不向作者分账。复刻不启动模型，再次执行按现有计费规则处理。

余额不足返回 402，无权查看、已下架或复刻未开放返回 404，版本过期、价格不符或积分结算关闭返回 409，未授权分享、内容或素材无效返回 422。失败不会扣费。

## 我的常用

登录后从 `GET /api/me/app-pins` 读取当前账号的「我的常用」。返回的 `data.ids` 按最近添加在前排序，无记录时为空数组。首页、应用中心与侧栏跨设备刷新时读取同一份列表。旧地址 `/apps?tab=saved` 与 `/apps?tab=pinned` 打开同一视图。

旧应用收藏按浏览器和账号迁移。读取列表成功后，客户端从当前账号的 `creator.market.favorites.<user_id>` 去重补入缺少的条目。服务端已保存或写入确认后才清除对应的本地记录。中断后可在下次加载时重试。提示词和作品的收藏独立保留。

用 `PUT /api/me/app-pins` 提交 `{"id":"clone_detail","pinned":true}`，将 `pinned` 设为 `false` 可移除。重复提交同一状态不会产生副本或改变顺序。服务端按登录账号操作单项，返回 `data.pinned`。标识可用应用 ID、`/apps/edit/ghost` 形式的编辑入口或 `video:ugc` 形式的视频入口。缺少布尔值、标识格式非法或超过 128 字节返回 HTTP 400。客户端按当前可用目录解析标识，不直接跳转到存储的字符串。

表结构见 [ai_app_pins 迁移](../../backend/database/migrations/2026_12_15_000051_app_pins.sql)。发布时先启动新版 Go 服务并确认迁移成功，再发布前端。

## 创作默认值与平台引擎

BM 在 /bm/engine 统一管理算汐密钥。用户在 /settings/topup 购买积分，在 /settings/ledger 查看明细。个人凭据接口禁止绑定平台引擎。生产环境使用 CREDITS_MODE=enforce，先预留再结算，余额不足时返回 insufficient_credits。

登录、注册及 `GET /api/auth/me` 返回的用户对象包含 `is_admin`、`is_super_admin`、`admin_studio` 和 `creation_defaults`。仅自托管实例开启 `ADMIN_STUDIO` 时，超级管理员的 `admin_studio` 为真，允许在创作页与管理后台间切换。此字段不授予管理权限。仅启用了演示服务且积分记账关闭时，用户对象中的 `demo_mode` 为真，前端标记模拟报价。默认值分为 `personal` 和 `platform`。服务端按当前账号和接口确定写入范围。

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| PUT | /api/me/creation-defaults | 替换当前账号的个人覆盖 |
| PUT | /api/admin/creation-defaults | 仅 bm 可替换平台默认值 |
| GET | /api/admin/engine-key | 仅 bm 获取 configured、environment、version |
| PUT | /api/admin/engine-key | 仅 bm 设置平台密钥，提交 api_key，使用 If-Match 传回版本 |
| DELETE | /api/admin/engine-key | 仅 bm 移除平台密钥，使用 If-Match 传回版本 |

默认值请求和响应格式相同。首次写入使用 revision 0。保存后采用响应中的新 revision。删除某项覆盖时省略该字段，保留其他配置。模型角色支持 image、video、text、vision、agent。并发版本不一致返回 409，无权限返回 403，参数不符合节点定义返回 422。

```json
{
  "revision": 0,
  "models": { "image": "nano-banana-3" },
  "nodes": { "generate_image": { "count": 2, "raw": false } }
}
```

## BM 运营与充值申请

运行 `cd backend && go run ./cmd/migrate` 应用 000034 和 000035。仅 JWT 模式下数据库绑定的超级管理员可访问 `/api/bm/*`。用户和订单 ID 使用公开 ID。分页列表返回 `items`、`more`，从 `page=1` 开始，每页最多 25 条。

| 接口 | 说明 |
| --- | --- |
| GET /api/bm/overview | 用户、负余额、当月充值与用量、未释放预留、计费模式和积分换算率 |
| GET /api/bm/users | q 搜索邮箱与昵称，filter 支持 active、disabled、negative，user 限定账号 |
| PUT /api/bm/users/{id} | 仅提交 disabled 或 plan_id 其中之一。停用后拒绝登录及认证请求 |
| GET /api/bm/plans、PUT /api/bm/plans/{id} | 读取、维护已存在套餐。price 为分，credits 为整数，active 控制上下架 |
| GET /api/me/topups、POST /api/me/topups | 读取本人申请，或提交 plan_id、price、credits。核对当时的上架价格，成功返回 201，价格已变或重复申请返回 409 |
| DELETE /api/me/topups/{id} | 撤回本人的待核实申请 |
| GET /api/bm/topups、DELETE /api/bm/topups/{id} | 按提交顺序读取待核实申请，或驳回申请 |
| POST /api/bm/credits | 提交 user_id、kind、amount、receipt、note。kind 为 topup、add、subtract，amount 为正数且最多两位小数。核实申请时须提交 order_id，使用 topup，目标和金额必须与原申请一致 |
| GET /api/bm/ledger | q 搜索用户或业务单号，user 限定账号，filter 支持流水类型及 manual。delta 为余额变动，credits 为流水积分 |
| GET /api/bm/audit | 操作人、对象、时间、说明、业务单号。平台密钥明文不会写入 |
| GET /api/bm/models | 平台目录、禁用状态和价格来源。统一按平台密钥获取报价，refresh=1 强制刷新。响应不含密钥 |
| PUT /api/bm/models | modality、model 及 enabled，按类型和模型 ID 启停关联线路 |

业务单号由 6 至 64 个字母、数字、下划线或短横线组成。核销申请、登记单号、更新余额与写入流水在同一事务完成。重复单号或已处理的申请返回 409。可用积分不足时，人工扣减返回 422。该流程使用线下确认，不对接支付网关。

### 引擎计价

`/api/engine/models` 返回当前凭据的目录，按凭据隔离缓存 5 分钟。price_source 取 account 或 public。图片按 pricing.image 的分辨率档位和张数估算，参考图按 pricing.ref 另计。视频按 pricing.second 的档位乘秒数。文本 pricing.input 和 pricing.output 的单位为每百万 Token 美元。缺少分档时 estimated_usd 是每次请求的参考金额。

可用积分等于余额减未释放的预留。采购美元费用乘以 CREDITS_PER_USD（默认 100）和生效倍率。预留和结算按计费步骤分别向上取至整数积分，批量任务对各步骤的整数积分求和。实收 billed_usd 优先于成本 cost_usd，明确为零时保持为零。流式响应头可能仅提供预估值，收到数字型 chatcmpl 任务号后会查询完成状态的实收金额。没有最终费用时不会按预估扣款。track 允许负余额，enforce 对预留校验可用积分。历史记录不随目录价格变化重新定价。

## 应用版本授权与批量核价

迁移 000037 增加 ai_template_access。迁移 000058 后定向应用授权和读取限同企业在职成员。以下接口均需登录，路径中的编号沿用公开 ID。

| 请求 | 行为 |
| --- | --- |
| POST /api/templates/{id}/versions/{version}/access | 作者提交 email，授权指定注册用户读取已发布的 board_recipe 版本。重复授权同一版本幂等 |
| GET /api/templates/{id}/access | 作者查看接收人邮箱、授权 ID 和版本 |
| DELETE /api/templates/{id}/access/{grant} | 作者撤销授权。已复制的内容和历史任务保留 |
| GET /api/shared-apps | 列出当前用户收到的版本 |
| GET /api/shared-apps/{grant} | 只允许接收人读取版本名称、版本号和完整 recipe，包含参数、提示词与已固定的 Skill 指令 |

共享表单使用 tpl:shared_{grant} 作为 app_id，核价和提交时检查接收人权限。接收方使用自己的模型配置和额度。共享提供版本副本的读取权，不提供原模板的编辑权，也无法阻止用户自行复制定义。

### 任务中心与应用恢复

`GET /api/flow-runs?app_id=&limit=&before=` 按当前账号和工作空间列出运行，按创建顺序从新到旧。可选的 `before` 使用上一页末项的公开运行 ID，下一页不包含边界项。`limit` 默认 20，范围 1–100。任务中心每页 40 条，自动刷新最近一页，搜索、状态和数量针对已载入记录。

- 个人应用列表的 `market:*` 摘要省略 `meta.input`，可带 `meta.aspectRatio`、`meta.resolution` 和编辑入口 `meta.editor`。个人视频缺少成片封面时，可用 `input_cover` 展示商品缩略图。它不计为产出，`preview` 保留原成品语义。有项目且未绑定团队工作时可返回公开的 `project_id`。
- 点击名称后，应用用 `?restore=<运行 ID>` 和当前工作空间的 `GET /api/flow-runs/{id}` 还原该次提交。地址只传标识和工具入口。还原前核对 `app_id`，按素材角色、图节点及逐项覆盖读取数据。爆款视频渲染阶段沿 `meta.preview_id` 读取首帧任务的原始表单。图片和视频的普通 `?run=` 链接保留原有查看行为。
- 模特库按记录恢复生成设置、视图或可用的原照。身份资料保持当前版本，并重新检查授权。一句话修改使用 `/apps/runs/{source_run}?quick={id}` 并核对父任务。待确认任务继续原确认流程。团队应用按 `work_id`、`instance_id` 和 `work_version_id` 打开只读版本。缺少必要记录或权限时提示用户回到原任务。读取和核价不会启动、重试或确认生成。

POST /api/flow-runs 的 dry_run 与提交使用同一份 graph、bindings、item_overrides。按项覆盖节点参数后分别估价，有 item_overrides 时 estimate.item_usd 为按展开顺序排列的逐项估价数组（美元），per_item_usd 为平均值，total_usd 为合计，max_cost_usd 为运行预算。导入素材发生在核价前。分镜片段运行使用 storyboard-clips，按首帧顺序将镜头索引映射到任务项。

### 视频复刻成片与公开对照

- 登录后可用 `GET /api/flow-runs/{id}/viral-preview` 读取成片缓存（默认或 `?clip=output`），用 `?clip=source` 读取该任务输入 `ref_video` 的原片缓存。沿用任务详情的工作空间和读取权限。请求头 `X-Preview-Source` 必须与对应一侧保存的视频地址完全一致，避免补拍后错用旧片。只读取已完成的单项视频复刻任务，支持待核对的结果。仅提供服务器已缓存、不超过 32 MiB 的本站 MP4，支持字节范围请求，响应为 `video/mp4`、`private, no-store`。无权限、版本不符或没有可用缓存时返回 404，未登录按鉴权中间件处理。此接口不发起外部抓取、生成、计费或公开分享。
- 对已有最终视频的个人任务，`/apps/viral-video?restore=<id>` 和 `?run=<id>` 打开成片。明确复用设置时使用 `?restore=<id>&edit=1`，按原规则检查预览父任务。
- 本人登录后通过 `GET /api/flow-runs/{id}/video-share` 查询授权，未授权返回 `data: null`。同一路径 `POST` 创建或返回原授权 `{token, ttl}`，剩余秒数从首次创建起算，最长 7 天。重复获取不延期。`DELETE` 撤销，返回 `true`。授权存放在 Redis，绑定本人、运行及两条视频地址。仅支持个人空间单项已完成任务，需有唯一的参考视频和最终视频，素材来自本站公开存储。被拒绝的成片及协作任务不能分享。
- 访客入口为 `/share/video#<token>`。匿名 `POST /api/viral-share` 以 JSON 提交 `{token}`，返回 `{tag}` 并写入限媒体路径、有效一小时的 HttpOnly、SameSite=Strict Cookie。刷新页面会重新校验。匿名 `GET /api/viral-share/media?tag=<tag>&clip=source|result` 需携带对应 Cookie，支持 HTTP Range。每次请求核对当前视频与授权，撤销、过期或视频地址变更后，原链接无法继续请求对应内容。已缓冲或另存的数据无法收回。
- 访客只能播放两条有声视频。响应不含原始素材地址、模型参数或任务详情。请勿记录分享请求正文、Cookie 或带片段的完整链接。

### 画布结果与版本核对

- POST /api/assets/availability 接收 urls 数组，每次 1 至 100 个本站媒体路径。只检查本人素材库登记的普通文件，不跟随外链或读取私有路径。返回以路径为键的 available、missing 或 unknown；不支持的路径省略。恢复仅使用 available 的记录，不调用生成接口。
- GET /api/templates/{id}/versions 每项增加 published。应用编辑器仅允许选择显式发布的版本，服务端授权仍再次核对作者和该版本的发布状态。

### 画板只读链接与视频拼接

先应用 2026_12_12_000038_frame_reviews.sql。以下管理接口要求项目所有者登录。

- POST /api/projects/{projectId}/review-links 提交 canvas、frame 和 created（版本毫秒时间戳），返回 id 和仅此一次可见的 token。保存期 7 天，数据库只存令牌摘要。GET 同路径返回有效链接的 id、frame、created、ttl（剩余秒数）。DELETE 同路径追加 /{id} 撤销。
- 浏览器使用 /review#令牌，匿名 POST /api/review 仅提交 token，返回 snapshot 和 base64 PNG。令牌无效、过期、撤销、项目移入回收站或图片缺失、变化均返回 404。请勿记录请求正文。撤销不影响已打开或另存的内容。
- GET /api/video-join 返回 available。后台任务沿用 POST /api/flow-runs，工具 concat_video 返回单个 video 结果。

### 表格按行覆盖参考图

`POST /api/flow-runs` 中的图像列表插槽可提供 `graph.slots[].group_sizes`。该插槽必须有 `list: true` 并在 `graph.fanout` 内。数量数组按实际提交顺序排列，最多 12 行，每行 1–8 张。数组之和必须等于该插槽的 `bindings` 长度。普通批量插槽仍每行一张，所有展开列的行数必须相同。未展开的插槽按原逻辑整批共用。

例如第 1、3 行分别使用两张母版图和一张独立图。请求中母版插槽的 `group_sizes` 为 `[2, 1]`，对应三张连续图片。商品图插槽按顺序传两张，`meta.batch.rows` 为 `[1, 3]`。服务端按每行独立分组保存输入，直接连接至 `reference_images` 的图片纳入逐行预估。核价与确认使用相同的分组及行号。无需迁移数据库。

### 运行详情与单项续做

`GET /api/flow-runs/:id` 的 `items[].overrides` 返回该项累计的原始节点参数，按节点 ref 分组。没有覆盖时可为 null，旧服务可能省略此字段。对外使用公开的模特 ID。每个输入槽返回数组，未填可选槽为空数组。原表行号取 `meta.batch.rows[item.index]`，重跑接口继续使用从零开始的项索引。

`POST /api/flow-runs/:id/items/:index/rerun` 按节点和字段合并 overrides。省略的参数沿用本项上次设置，重跑预留按本行实际参数、直连参考图和受影响步骤计算。运行详情中的 `steps[].args` 仅用于核查实际发送内容，不能代替可编辑参数。

### 应用中心的表单任务

`/apps?group=图片编辑` 展示 13 个用途的 21 个独立地址，「我的常用」以各自的地址为键。常规与批量可分别添加。

图片编辑沿用同一份 `single.json` 和 `market:single` 执行协议。前端根据预设、批量类型和试穿方式生成独立地址。入口 `/apps/single` 和旧地址 `/apps/t/single` 默认空白，实际编辑后进入具体功能。任务摘要中的可选字段 `meta.editor` 记录功能标识，列表无需返回完整表单。旧任务从详情中的 `meta.input` 恢复对应地址。

| 地址 | 用途 |
| --- | --- |
| `/apps/edit/custom`、`/apps/edit/grouped` | 自定义编辑、逐张填写提示词 |
| `/apps/edit/ghost`、`/apps/edit/extract`、`/apps/edit/pattern` | 隐形人台、提取印花、印花变体 |
| `/apps/edit/background`、`/apps/edit/pose` | 仅换背景、仅换姿势 |
| `/apps/edit/outfit`、`/apps/edit/outfit-compare` | 搭配试穿、一人多套 |
| `/apps/edit/batch-<功能>` | 批量预设，以及 `replace-clothing`、`replace-product`、`translate`、`ratio` 等批量操作 |

同一页签中的草稿按账户、工作空间、功能和来源任务隔离。刷新后恢复已上传的素材和可编辑参数。未完成上传的文件与临时地址不进入草稿。普通功能链接只定位工具，不能跨设备读取本地草稿。

- `?run=<run>` 打开流程画布，附加 `&view=gallery` 查看成图列表。刷新只读取当前用户可见的任务，活动任务共用一条轮询。
- `/apps/edit/custom?source=<run>&step=<ref>` 从指定节点取回一张成功的成图作为新原图，清空旧提示词、批量设置和确认状态。
- `?reuse=<run>&frame=<ref>` 只恢复独立编辑或文字生图的指定节点。按原连线取图，逐张提示词使用原序号。跨节点依赖、无效的节点标识和仍在运行的任务不能走此路径。仅重做时重新估价并限制为一个节点，用户点击生成才发起新任务。

图片编辑 `market:single` 的 `meta.input.editPreset` 记录当前预设。普通入口默认留空，手动恢复草稿或复用任务时才带入旧内容。统一提示词的自定义操作选中 `outfit` 时，编辑节点的 `image` 接人物，`reference_images` 接服装。修改提示词后仍保留试穿角色。画布保存实际指令和有序连线。

选择「仅换姿势」时，`meta.input.editPreset=pose`。有姿势图时，`poseFraming` 默认为 `reference`，按姿势图的景别和人物占比取景。姿势库白模和深度图有标准编号时，逐张按全身或半身类别写入取景指令。`full` 要求从头到脚完整入镜，`original` 保留原图裁切。画幅比例仍由 `aspect_ratio` 控制。启用一对一配对时，每张原图只使用对应编号的姿势图。无姿势图时只传原图和可编辑的动作要求。

试穿表单的 `outfitFraming` 取值为 `full`、`upper`、`original`。新建默认全身，旧试穿记录缺少该字段时复用原图取景。全身及上半身支持 `outfitScene` 为 `studio`、`window`、`street`。自动场景和原图取景省略该字段。

- `outfitMode` 省略或为 `mix` 时，共用同一组服装图。一张可提供整套穿搭，两张按上装、下装排列。两张服装图可分别设置 `outfitTopKeep` 与 `outfitBottomKeep`，为 10 到 100 的整数，分别代表从顶部、底部保留的高度百分比。两张写实图库套装的起始值为 30 和 73，可拖动调整。其他图片默认保留整张。仅向模型发送所选区域，原素材和任务输入保持完整。
- 普通编辑的 `outfitMode=compare` 表示一人多套。输入为一张人物图和 1 到 5 张不同的服装图。第 i 个 `edit_image` 节点 `screen<i>` 只接 `primary_1` 和 `aux_<i>`，每套生成一张，按选择顺序输出。不得传上下装裁切参数。估价和提交均检查数量、顺序、连线、取景与场景。

一人多套任务结束后，`/apps/edit/outfit-compare?reuse=<run>&outfit=<i>` 按从 1 开始的序号恢复原人物和指定服装。重新估价和提交只含一个节点，保留原任务。任务缺图时按节点标识匹配成功结果。无法确认对应关系时停止恢复。

**服装穿搭与假发批量套图**沿用 `POST /api/flow-runs`。新应用使用 `app_id=market:outfit_series`、`meta.workflow=outfit_series`。假发仍用 `market:wig_tryon`，仅在 `meta.input.seriesMode=true` 时切换到批量。均使用 `stage=image`，不传 `phase`。估价传 `dry_run=true`。旧版假发的分段确认见下表。

- `input.looks` 为有序数组，1–4 套。首套 `id=1`、`own=[]`。后续 `id` 取 2–4 中的不同整数，`own` 指出独立设置的 `primary`、`model`、`aux`、`place`，其余角色由首套提供。套名 `name` 最长 40 字。商品说明 `product`、搭配 `styling`、场景说明 `setting` 各最多 500 字。假发另选 `texture`。场景 `style` 和构图 `view` 见[选项表](../../frontend/src/schemas/apps/outfit_series.json)。
- 每套 `shots` 有 1–6 个镜头。套内 `id` 为互异的 1–6，顺序以数组为准。可填写 `pose`（500 字）和 `ratio`（空串沿用全局）。多图首镜限定为露脸构图。总数 `input.imageCount` 等于镜头合计，上限 14。按套和镜头顺序输出 `node:screen1,…,node:screenN`。
- 商品主图与补充角度依次放在 `primary_1…3`，假发只用第 1 张。模特、搭配、场景分别是 `model_1`、`aux_1`、`place_1`。后续套的独立角色在下划线前加套 ID，如 `model3_1`。姿势放在 `lookPose<套ID><镜头ID>_1`。提交的 `assetRoles`、图槽和实际端口必须一致。服务端[重建引用关系](../../backend/internal/flowrun/market_lookbook.go)并验证单图计费、输出顺序和参数。
- 单套或单张重做按原图的父节点取出成功结果，必要时绑定 `lookAnchor_1`，只对恢复后的这一套设置 `anchor=all|look`。其他镜头仍引用本次首图。费用仅计算本次新建节点。见[画布接线](canvas-schema.md#假发与服装批量套图)。

假发穿戴 `market:wig_tryon` 使用 `POST /api/flow-runs`。表单和可选值见[定义](../../frontend/src/schemas/apps/wig_tryon.json)。`meta.workflow=wig_tryon`、`meta.stage=image`，`meta.input.imageCount` 为 1 加所选场景数。场景数组按顺序选 0–5 项，不可重复。`wigNotes` 与 `sceneNotes` 每条最多 500 字，`custom` 必须有描述。每个槽位只接一张图片。模特库身份在 `model_1` 中引用，使用已确认的 front 视图。

| 提交阶段 | 生成和计费范围 | 节点与绑定 |
| --- | --- | --- |
| 无 `meta.phase` | 1–6 张 | `screen1` 依次接 `primary_1` 商品、`model_1` 模特。指定服装参考时另接 `aux_1`。每个后续节点按顺序接 `node:screen1`、模特、商品。 |
| `first` | 1 张 | 只执行 `screen1`，保存所选场景。成功后可通过 `/apps/t/wig_tryon?proof=<id>` 继续。 |
| `rest` | 新增的 1–5 张 | 只执行 `screen2` 起的节点，并用 `slot:anchor_1` 代替首图节点。服装参考只保留在原始输入记录用于复用。 |

两阶段估价使用同一套 `dry_run=true` 验证。只重做某个场景时用原棚拍和该场景提交一次 `rest`，`meta.remake=true`，只计一张。续拍原图打包保留服务端审核过滤的 ZIP，浏览器再加入已确认的棚拍原图。服务端 `final` 始终只列出本次生成的节点。

推广图 `market:promo_banner` 支持 1 到 5 张。`meta.input.multiPlacement` 为 true 时，`placements` 按出图顺序保存所选用途 ID，每种用途对应一个独立的 `generate_image` 节点。画幅和构图取自 `frontend/src/schemas/apps/promo_banner.json`。估价和提交会校验用途、张数、顺序和每个节点的 `aspect_ratio`。关闭组合或复用早期任务时，按表单统一画幅出图。

从已完成组合里单独重做时，`/apps/t/promo_banner?reuse=<run>&placement=<id>` 恢复原素材和文案，只保留匹配的投放用途。用途无效、画幅不符或结果不完整时停止恢复。重新估价的请求仅有一个节点，用户提交后生成独立任务，原任务不变。

内置应用沿用 `POST /api/flow-runs`。应用标识为 `market:<workflow>`，请求的 `meta.workflow`、`meta.stage`、`meta.input` 分别保存入口、阶段和表单快照。素材角色中的标识对应 `bindings` 槽名，原图地址只从经过鉴权的输入读取。估价用同一个请求加 `dry_run: true`。列表省略快照，单条详情保留快照、图、各步实际参数和分析文本。

带 `market_app` 的应用节点需要平台生成密钥。未配置时，估价和提交返回 HTTP 422，恢复、重跑和画布执行同样检查。管理员可在 `/bm/engine` 配置密钥。历史任务的 `steps[].result.model` 为 `mock-preview` 时，结果页标为模拟预览。费用为零不能单独用于判断是否模拟。

开启文案确认时先提交 `review`，成功后公开状态为 `awaiting_confirmation`。从详情的 `items[0].steps[0].text` 恢复策划稿。提交成图时使用 `stage=image`，并以 `meta.confirmedFrom` 关联本人的同应用待确认任务。重复提交该稿会被拒绝。指定文案直接进入成图阶段。长图拼接支持 2 至 14 张，保留逐屏输出。

草图渲染、商品四视图、创意贴纸分别提交 `market:sketch_render`、`market:product_views`、`market:sticker_studio`，每张原图使用一个 `edit_image` 节点，`mode=edit`、`raw=false`、`market_refs=["primary"]`。每次支持 1–14 张。各自的 `market_fields` 包含材质和布光（`material/light`）、视角和背景（`angles/backdrop`）、风格和描边及底色（`style/outline/paper`），另可填 `notes`。前端的 `imageEdit.recompose` 用于展示提示。后端按模式与应用 ID 判断能否重新构图，保留输入和画幅检查，跳过原位编辑的像素对齐检查。跟随原图时省略 `aspect_ratio`，指定比例时使用目标比例。四视图一次输出一张拼图。

媒体工具中的去水印（`remove_watermark`）、高清增强（`batch_upscale`）、智能抠图（`batch_cutout`）使用 `imageEdit` 表单配置。分别调用 `edit_image` 的 `remove_object`、`upscale`、`remove_bg`。一次接收 1–14 张原图，按序一图一节点，`screenN` 仅接收 `slot:primary_N`。快照的 `aspectRatio` 为 `auto`，节点省略 `aspect_ratio`，由引擎按各自原图选择支持的最近画幅。抠图的可选主体独立传入 `subject`，去底失败返回错误。

这三个应用通过同一份 JSON Schema 生成表单和画布节点控件。节点库中以 `market:<id>` 选取预设，落入画布、导出或运行时保存标准 `edit_image`。节点参数 `market_fields` 记录逐项选择，`instruction` 是实际指令。修改应用选项会重建指令，单独更换模型或分辨率时保留手写指令。旧节点缺少选项快照时继续使用原来的编辑器。直接连接多张原图时，批量端口按连线顺序展开。

新建的表单任务和画布节点用 `market_app` 记录应用，用 `market_refs` 记录当前节点实际使用的有序素材角色。解析与编辑节点先计入原图 `image`，再计入 `reference_images`。生图节点只按 `reference_images` 排序。`primary` 为原图或真实商品，`model` 为模特，`reference` 为风格，`aux` 按应用用作辅助图、版式参考或已有母版，`variant` 为当前规格，`anchor` 为同组首图或生成母版。执行时若实收素材数量不匹配，节点返回错误。

产品详情保留默认 9 屏，支持 3、5、9、14 屏。服装详情的 `garmentStyle` 支持 `minimalist`、`fashion`、`nature`、`selfie`、`film` 和 `custom`。产品海报的 `posterStyle` 支持 `commercial`、`lookbook` 和 `fashion`，参考版式模式需要独立的风格参考图。新策划任务在生图前整组检查屏数、编号及文案。

`market_layout` 单独标明版式来源。产品海报参考版式取第一张 `reference`，SKU 使用上传母版 `aux` 或已生成母版 `anchor`。显式比例优先，自动比例跟随版式，未指定版式时沿用原图。SKU 每个变体只接自己的图片，缺图时才用原款。批量换品、换装和换背景的辅助素材分别标为 `product`、`clothing`、`scene`。

服装视觉和服装详情共用逐图素材绑定。策划节点按 `image`、`reference_images` 的顺序传入 `market_refs`，生图节点按 `reference_images` 的顺序传入。角色 `primary` 表示服装，`model` 表示指定模特，`reference` 表示风格参考。需要延续人物时从第 2 屏起在最后追加 `anchor`，连接第 1 屏选用的成图，保留原素材图号。首图用于延续穿搭，人物以指定模特为准。策划和生图时，服装视觉及已指定模特的服装详情会在本地服装图的临时副本上遮挡高置信度检出的人脸，原始素材保持不变。

白底主图和材质特写用 `market_shot=product_only`，只接商品。手动指定 `model=-1` 的图位用 `market_shot=no_model`，可接商品、风格、光线、排版和场景，排除模特、姿势和首图。后端对照图位和绑定验证实际来源。分段生成余图的首个屏号始终为 2。

服装视觉的 `meta.input` 中，`garmentVisualClothingRefCount` 和 `garmentVisualModelRefCount` 分别统计实际使用的服装和模特图。节点的 `market_variant` 由人物来源决定，上传模特使用 `model_reference`，AI 生成人物使用 `default` 并排除隐藏的模特素材。提交前检查各屏的素材数量、顺序和连线。生图节点以 `market_screen` 指定屏号，从 1 开始。策划的屏号缺失、重复或为空时停止该屏。逐屏文案优先于全局商品标题，已确认文案覆盖原稿。

### 系统与个人提示词

登录后使用以下接口。系统提示词按导入来源的 UUID 标识，只读。个人提示词按当前账号隔离。

| 请求 | 行为 |
| --- | --- |
| GET `/api/prompts/system?q=` | 搜索标题、分类、标签及完整多语言正文。结果仅带中文前 160 字、其他语言前 240 字和 480px WebP 封面，缺图时封面为 null。 |
| GET `/api/prompts/system/{source}` | 返回完整 `zh_text`、`en_text`、`translations`、`analysis`、`media[]`。展示用 `preview`，用户主动打开原文件时使用 `url`。 |
| POST `/api/prompts` | 兼容旧版 `content`。新建多语言提示词接受 `translations`、 `title`、`category`、`tags[]`、`zh_text`、`en_text`、`asset_ids[]`、`auto_complete`。分类必填，七种语言至少填一种正文，每种最多 20000 字。最多 12 个本人图片或视频，第一项为封面。 |
| GET `/api/prompts?q=` | 个人库在 `details` 中保留多语言正文、分类、媒体、解析及异步状态。只有显式开启自动补全才调用计费模型。状态为 `pending`、`done` 或 `incomplete`，失败保留原始输入。 |

系统库由 `backend/cmd/promptseed` 从标准输入导入同格式的 JSON 快照，迁移完成后执行。导入按源 UUID 在事务内插入或更新，不删除个人记录，不回写来源，不传用户数据。

### 画布存储和预览

展示图片时使用带 `width` 的缩略图地址。私有模特图须首先取得有效签名。旧版浏览器的无宽度图片请求会临时跳转到 480px 预览，下载和直接打开文件保留原始内容。保存画布时提交 `canvas_id` 与读取时返回的 `base_revision`。丢失确认时可重发完整相同快照，保留时间戳，取得新版本后再提交后续变更。实际版本冲突仍返回 409。

### 画布连线与模型默认值

- 普通工作流的 `inputs[].arg` 必须是节点声明的端口。图片、视频和文本输入按类型校验，循环和类型错误会在报价、扣费之前返回。允许的参数见 `backend/internal/flowrun/ports.json`。
- BM 的 `GET /api/bm/models` 增加 `defaults` 数组，并支持 `audio` 模态（语音合成、音色克隆、人设捏音色、音频配音）以及 `video` 模态下的口型同步（`lipsync`）和视频配音（`video_dubbing`）独立能力分类，不污染常规文本与文生/图生视频选择器。个人设置（`PUT /api/me/creation-defaults`）与平台默认设置（`PUT /api/admin/creation-defaults`）的 `models` 映射新增 5 个可选角色键：`speech`、`lipsync`、`voice_clone`、`voice_design`、`dubbing`。应用的显式选择优先于个人和平台的节点或类别默认值。

## 媒体工具

- 登录用户用 `GET /api/media-tools` 查看操作、可用状态、默认分辨率与可选档位。unit_prices 按 resolution 和 garments 返回每张图片或最低 3 秒视频的 credits、usd（计费上限）。
- BM 管理员用 `GET /api/bm/media-tools?refresh=1` 获取 16 项工具配置、推荐值、可用模型和当前报价选中的 `selected` 线路。上限 `limit=0` 表示不另设美元限额。用 `PUT /api/bm/media-tools` 保存单项，字段为 id、enabled、primary、fallback、resolution、limit、prompt。名称与操作类型由服务端确定。
- 使用 `POST /api/flow-runs`，app_id 为 `media:<操作>`，节点类型为 edit_image 或 generate_video，args.media_tool 为操作 ID，args.output_aspect 默认为 original。图片按单价乘张数，超过 3 秒的视频用 dry_run 自动估价，提交时以报价总额为 max_cost_usd，选区在提交时绑定。素材只通过授权 bindings 传入。详情见[配置和验收](media-tools.md)。

### BM 积分定价

仅 BM 可调用 `GET /api/bm/pricing` 读取定价版本、基础兑换率、模型成本及工具主备费用上限。用 `PUT /api/bm/pricing` 提交完整配置 `{"revision":1,"base":7,"fx":7,"overrides":{"type:image":8,"model:tool-cutout":9,"route:cutout":6}}`。删除对应条目可恢复继承。若版本过期返回 409，需读取最新配置。定价记录和 BM 操作记录在同一事务提交。

### 工作空间协作

- `GET /api/workspaces` 返回本人拥有和已加入的空间，附带 `owner_id` 及角色 owner、editor 或 viewer。目录含企业标识和名称、全员空间标记 `common`、团队空间标记 `group_space` 及成员空间标记 `member_home`。只有主组空间也可见且在同一家企业时才返回 `parent_space_id`。经理可管理本企业共享、团队及下属空间，不能访问其他经理的个人空间。`member_library` 为真时，本人或本企业经理可查看该成员资源。经理在他人空间的成员角色显示为 editor，原空间所有者保持不变。
- `collaboration` 在企业空间启用协作开关时为真。升级前的原协作空间还需至少一位已加入的非所有者成员。个人账号没有团队权限，访问团队管理接口返回 403。
- 全员空间成员和各空间的经理授权由企业统一管理。成员记录 `managed=true` 时，不可通过普通团队操作退出、移除、变更权限或汇报关系。
- `GET /api/team` 返回 `{members, owner, can_invite, inbox}`。成员的 `id` 是成员关系 ID，`user_id` 是用户 ID，`invited_by` 记录实际邀请者，`manager_id` 是可空的直属主管用户 ID。成员行的 `can_invite` 仅对本人和所有者返回。所有者可看全部邀请，其他成员只看到自己发出的待接受邀请和已加入成员。普通成员看不到其他已加入成员的邮箱。个人空间无邀请权。
- `POST /api/team` 传 `action`。仅授权成员或所有者能用 `invite`（`email, role`）向同企业的其他账号发送站内邀请，角色限 `editor`、`viewer` 且查看者只可邀请查看者。所有者或原邀请人可以 `revoke` 待接受邀请。所有者可以 `role`（`id, role`）、`remove`。本人可 `accept`、`decline`、`leave`。这些操作均使用成员关系 ID。
- 所有者用 `POST /api/team` 提交 `{"action":"organization","id":"成员关系 ID","manager_id":"主管用户 ID","can_invite":true}`。后两个字段至少传一个，省略保留原值，`manager_id: ""` 清空主管。仅允许调整已加入的非所有者成员。自指、跨空间、循环、待加入或查看者担任主管均拒绝。关闭邀请权、降为查看者、退出或移除时撤销该成员的待接受邀请。降级或离开时清空其下属的直属主管。邀请与汇报关系互不推导。
- 已加入的成员可列出该空间所有者的非回收站项目、文件夹并读取项目画布（含画布内对话）。编辑者保存必须携带 canvas_id 和 base_revision，冲突返回 409。普通成员资格不开放项目管理、私人素材库或个人积分账户。经理可管理本企业空间中的项目、文件夹和回收站。成员被移除后重新请求即失去访问权限。

### 团队工作

[操作与上线步骤](team-work.md) · [路由定义](../../backend/internal/collab/service.go) · [可执行请求示例](../../scripts/test-team-work.mjs)

以下路径以 `/api` 开头。传 `Authorization: Bearer <JWT>` 和 `X-Workspace-ID: <空间公开 ID>`。仅已加入、未停用且空间开放协作的账号可访问。资源 ID 使用公开字符串，修订号是整数。403 表示权限不足，404 表示资源不在可见范围，409 表示并发冲突，422 表示参数或工作状态不允许操作。JSON 请求体上限 4 MiB。分页 `limit` 默认 40、最大 100，`offset` 从 0 起。`client_request_id` 为 8 至 80 位字母、数字、下划线或短横线，同一操作重试沿用原值。

| 方法与路径 | 请求与响应 |
|---|---|
| `GET /team/space-summary` | 当前企业中本人可进入的其他协作空间，返回 `[{id,total,review}]`，按待审数量、最近工作更新时间排序 |
| `GET /team/work-links` | 工作关联的应用实例，`kind=canvas` 列出关联画布。支持 `campaign,q,limit,offset`，返回 `{items,total}`，每项含 `work_id` 和实例信息 |
| `GET /team/library` | 按当前成员工作空间返回 `{items,total}`，仅本人及本企业经理可访问。`kind` 取 assets、talents、prompts 或 canvas。支持 `q,limit,offset`，素材可按 `source=upload` 或 `source=ai_generated` 筛选。只返回授权范围内的资源及历史画布。真人模特不返回原照或授权文件 |
| `GET /team/history` | 返回当前空间内的 `{items,total}`。按 `user,campaign,work,app,q,state,limit,offset` 查询。state 可取 active、done、attention、unlinked、changes（仍有图片待修改）。`images=1` 按任务返回可打开的缩略图 `images[{key,url,state?}]`。共享工作仅返回签名交付副本。独立任务只向操作人或本企业经理开放，须匹配空间画布、企业记录与成员空间或明确授权的历史范围。独立任务可含 `preview,result_count`，多个结果仍计为一项任务 |
| `GET /team/history/{id}` | 返回 `status,title,user_id,outputs`。图片包含稳定的 `image_key`，仅生成者与本企业有权访问该任务的经理可读取 `feedback,image_state`。`can_review_images` 表示经理可以点评和审核他人图片。关联任务含 `work_id,version_id`，只返回当次交付物，可按结果版本批注。独立任务含 `can_import`，不返回原始输入、凭证或计费明细 |
| `POST /team/history/{id}/feedback` | 传 `{image_key,action,body,point?,after_id?,client_request_id}`。经理可发送 comment、approved、changes，生成者可用 reply 回复已有点评。仅通过可省略文字，正文最多 2000 字。坐标 `{x,y}` 是相对原图左上角的 0 到 1 比例。`after_id` 为当前图片最后一条点评的 ID，首条省略。旧记录发生变化返回 409，重试同一请求不会重复通知。不创建工作、不改正式验收或触发生成 |
| `POST /team/history/{id}/work` | 可选 `{campaign_id}`。有创建权限的任务本人或企业经理确认后，将独立任务交付物保存到当前空间。按任务加锁并去重，返回工作标识，保留原任务和扣费记录 |
| `GET /team/groups` | 返回 `{members, groups, links, owner_id, role}`。成员用 `user_id`、`manager_id` 表示汇报关系，与 `/team` 的成员关系 ID 分开 |
| `POST /team/groups`、`PUT /team/groups/{id}/members` | 仅所有者。`{name, members:[{user_id, lead, primary}]}`，PUT 全量替换。每人可在多组，最多一个主组 |
| `DELETE /team/groups/{id}` | 仅所有者。仍有工作归属时拒绝 |
| `GET /campaigns`、`POST /campaigns` | 返回本空间与可见主团队项目。`total,completed,tasks` 仅统计当前空间的工作单总数、已完成工作单数与任务数，`is_default` 表示团队默认项目。有编辑权时用 `{name,parent_id?}` 创建，指定父项目时将名称保存为「父项目 / 子项目」，统计不合并 |
| `GET /team/dashboard`、`GET /team/activity` | 统计及成员概况。动态含 `sessions`、`members`、`active_runs` 和当前会话关联的 `subjects` |
| `GET /works` | `{items, total}`。与统计、动态共用筛选 `group_id, assignee_id, campaign_id, reviewer_id, status, app_id, project_id, q` 和可置 1 的 `managed, mine, editable, due, completed_today, attention`。`reports=direct` 或 `reports=all` 仅看直属或全部下属，可与小组叠加。默认以登录者为主管，可用 `manager_id` 查看同空间另一位主管的下属。此筛选不改变权限 |
| `POST /works` | 必填 `{title, client_request_id}`，可选 `brief, priority, due_at, group_id, campaign_id, assignee_id, collaborators[], requires_review, reviewer_id, assignment, instance`。返回 `{id, revision, instance_id}` |
| `GET /works/{id}` | 工作、权限 `permissions`、`instances`、`participants`、当前 `outputs` 和最近的 `runs` |
| `PATCH /works/{id}` | 必填 `revision`。提交变更字段或 `status`。`blocked` 要求 `blocker`，`active` 可开始、解除受阻、撤审或重开 |
| `POST /works/{id}/instances` | `{app_id, app_path, label, project_id?, template_version?}`，返回 `{id}`。入口与应用须匹配。画布必须关联本团队有效项目 |
| `GET /team/templates`、`GET /works/{id}/instances/{instance}/template` | 前者列出当前作者可共享的已发布应用。后者读取此工作固定的 `{recipe, version, app_id}` |
| `GET /team/assets`、`POST /team/assets` | 查询可带 `work_id`，缺省为团队公共素材。`q` 在当前范围按名称或分类做子串匹配，支持 `limit` 与 `offset` 分页。提交 `{work_id?, url, label?, category?}` 登记可用素材。临时链接到期需重新读取 |

`priority` 取 `low / normal / urgent`。`due_at` 使用团队界面展示的 UTC+8 日期时间 `YYYY-MM-DD HH:mm:ss`。清除可空关联 ID 或截止时间请传空字符串。派给他人默认需要审核，显式传 `requires_review: false` 可关闭。复制个人成果时用 `POST /works` 追加 `import_run_id, import_draft` 和匹配的 `instance`，仅接受本人个人空间中已完成的独立应用任务。

派单和编辑工作支持各级下属。`editable=1` 按登录者的实际编辑权筛选。`reports` 对统计和列表按负责人过滤，对正在编辑或生成的活动按实际操作者过滤。`managed=1` 仍针对管理的小组。需要审核时，省略或清空 `reviewer_id` 默认选择直属主管，没有直属主管的派单用派单人。`reviewer_auto=1` 表示自动选择，主管变化时更新进行中的工作并撤回待审轮次，保留历史决定和手动指定的审核人。改派负责人时默认重新匹配主管。审核权限保留给指定审核人、原有小组主管与所有者，提交人不能自审。送审未指定审核人且默认审核人是提交人时，尝试转给所有者。若提交人即为所有者，须选择其他有效审核人。

下表以 `/api/works/{id}` 为前缀。

| 方法与相对路径 | 请求与响应 |
|---|---|
| `GET /draft?instance=…&app_id=…` | 返回 `{revision, base_head, draft, author_id, updated_at}`。可用 `proposal=1` 选择本人提案，`target_version=<结果版本 ID>` 选择该项独立草稿 |
| `PUT /draft` | 沿用 GET 查询参数，提交 `{base_revision, draft, preserve_previous?}`。首次传 0。409 返回最新草稿供合并 |
| `GET /versions`、`GET /versions/{version}` | 分页历史及指定版本的表单、结果快照。版本 ID 与单项结果版本 ID 分开 |
| `POST /versions` | `{instance_id, revision, draft_revision, proposal?, note?, target_version_id?}`。可携 `outputs:[{kind,label,text?,url?,target_output_id?}]` 或用 `remove_output_version_ids` 移出结果 |
| `POST /versions/{version}/adopt` | `{revision, draft_revision, include_draft?, all?, output_ids?}`。按逻辑结果 ID 采纳选项，`all` 采用完整结果清单，`include_draft` 控制参数 |
| `POST /canvas-snapshots`、`GET /versions/{version}/canvas` | 用 `{instance_id, canvas_id, revision, base_revision}` 记录已保存的[画布修订](canvas-schema.md#团队工作快照)，读取返回 `{canvas_json}` |
| `GET /comments`、`POST /comments` | 按根批注分页，支持 `output=<结果版本 ID>`、`open=1`。提交 `{body, anchor, version_id?, output_version_id?, parent_id?, mentions?, assignee_id?, required?}` |
| `PATCH /comments/{comment}` | `{status?, assignee_id?, required?}`。状态取 `open / working / resolved` |
| `GET /reviews`、`POST /reviews` | 分页审核轮次及条目。`{revision, reviewer_id?, note?}` 将当前未通过的结果提交审核 |
| `POST /reviews/{review}/decisions` | `{items:[{output_version_id, decision, reason?}]}`。只接受本轮待审版本。`approved` 通过，`rejected` 退回且必须填写原因。提交人不能审核本人提交 |
| `GET /delivery`、`GET /delivery/download` | 最近一次完成时固定的版本和结果清单。后者返回含 `manifest.json` 的 ZIP 文件 |
| `GET /events`、`GET /presence`、`POST /presence` | 分页工作时间线、在线会话、本人状态上报。见[实时协议](collab-protocol.md#团队工作事件) |

- `anchor.kind` 可为 `work / output / field / node / row / point / rect / stroke / time / quote`。字段、行、节点携 `instance_id, key`。图像用 0 至 1 归一化 `points:[{x,y}]`，时间段用秒数 `start, end`，摘录用 `quote`。同时批注多项时，传 `version_id`、`output_version_ids` 与 `{kind:"output"}`，最多 500 项，整体校验后写入。
- `GET /api/notifications?unread=1` 返回 `{unread,items}`，`PATCH /api/notifications/read` 传 `{id}` 或 `{all:true}`。上述读取及标为已读接口可加 `images=all`，在全量开启协作时合并本人仍可访问的其他空间的图片消息。图片消息携带 `team_id,run_id,image_key,image_number`，用前三个字段定位目标，序号仅用于展示。`GET /api/team/events?after=…` 返回 SSE。
- `POST /api/flow-runs` 估价与实际提交共用 `work_id, instance_id, draft_revision, proposal`，提交需带 `client_request_id`。重做一项时附 `parent_run_id, target_output_id, target_version_id`，分别指定来源任务、逻辑结果和当前结果版本。文案确认沿用 `meta.confirmedFrom`。团队任务通过新提交保留历史，[执行及计费规则](async-worker.md#团队应用任务)适用于每次生成。

### 模型目录

`GET /api/engine/models` 的 defaults 提供引擎各角色的默认配置，自动别名按对应模态的 is_default 解析。个人与平台覆盖优先。默认生图和编辑使用 GPT Image 2.6 Sunburst。主线路未在平台密钥的目录中上架时，按可用的 Nano Banana 3 线路报价。执行中的[图片自动回退](async-worker.md#图片自动回退)独立按张判断。目录价格已包含平台倍率，前端按账号 credits_per_usd 换算预估积分。

模型目录用 `id` 表示模型名称，用 `code` 锁定实际线路。同名的文本、识图和不同渠道应保留各自的 `code`。选择器提交该值，切换价格或排序不会改变已选线路。可选字段 `channel` 由算汐目录提供，`official` 表示已核实的原厂直连。厂商 `vendor` 只用于品牌归类。没有独立线路代码的目录用模型 ID 自动路由，不标为官方。节点仅显示符合其能力、账号授权及平台启用范围的选项。

### 账号邮件

- GET /api/auth/config 返回 account_mail、invite_required 和 signup_credits。邮件服务或 Redis 不可用时禁止公开注册，现有账号仍可登录。
- POST /api/auth/register 要求 email、password（至少 8 个字符，最多 72 字节）、6 位字符串 code、account_type（personal 或 enterprise），可选 name 和平台 invite_code。企业版必须传 enterprise_name（1 至 80 字且唯一），只可新建企业并成为首位经理。客户端传入的角色和企业 ID 不参与授权。成功返回 201 和 token、user。
- 从主管邀请链接注册时使用 personal 并传 employee_invite 原始令牌。核对指定邮箱和有效期后，创建零积分账号，仍需在 /join 主动确认加入。已有账号直接登录后确认。
- 迁移 000060 对现有邮箱的摘要登记为历史账号，不更改用户或余额。首次自助注册在同一事务内完成建号、可选企业初始化和 20 积分入账，记录 grant 流水。领取记录按小写邮箱去除 + 后缀，Gmail 另合并点号和 googlemail.com。此处理仅用于限流和去重，投递与登录使用原邮箱。换绑、删除、切换版本不重置原邮箱领取资格。
- POST /api/auth/mail-code 提交 email 和 purpose（register、reset 或 change）。启用注册邀请码时，注册发码和建号都要带 invite_code。更换邮箱时还需登录并传当前 password。注册时对已有邮箱、找回时对未注册邮箱同样返回 accepted，不会投递。
- POST /api/auth/reset-password 提交 purpose=reset、email、code、password（新密码 8 至 72 字节）。POST /api/auth/change-email 要求登录，传 purpose=change、新 email、code 和当前 password。
- 注册按来源 IP 每 10 分钟限 8 次发码请求、24 小时 30 次，验证尝试每 10 分钟 40 次，24 小时最多 5 次验证通过的自助注册。有效员工邀请不计入自助注册限额。全站每小时最多 300 次注册发信请求。仅本机代理的 X-Real-IP 生效，IPv6 按 /64 计数。经理开通下属账号每小时最多 60 次。反向代理只应从可信来源（如前置 CDN 的地址段，参见 [Cloudflare 的说明](https://developers.cloudflare.com/support/troubleshooting/restoring-visitor-ips/restoring-original-visitor-ips/)）接受真实 IP 请求头。
- 验证码按账号、用途、邮箱及会话版本隔离，10 分钟有效，60 秒后可重发，每小时最多 6 次。验证成功即销毁，连续 5 次错误作废。密码或邮箱更换后旧 JWT 失效，需重新登录。

## 电商套图与素材标签

套图沿用 `POST /api/flow-runs` 及其 dry_run 估价。服装视觉、服装详情、产品主图、产品详情、极致详情支持 `meta.stage=review` 先返回策划。确认后可一次提交整套，也可用 `meta.stage=image` 搭配以下可选阶段。

- `meta.phase=first` 保留整套 imageCount 和 confirmed，仅提交 screen1，不拼接。此阶段不关闭原策划。`meta.reviewId` 记录原策划任务，`meta.stitchAfterProof` 保存后续是否拼接。
- `meta.phase=rest` 传入已选首图作为 anchor_1，逐屏从 screen2 开始，最后一个图片输入引用该槽位。原模特、商品等槽位仍需传入。可将首图和其余屏按顺序拼接。最终列表只包含本次产出，展示整套时可从 inputs.anchor_1 补首图。
- 两阶段分别估价、确认和结算。可选图文检查与素材打标使用独立 analyze_image 任务，需用户确认费用。
- `/apps/t/{workflow}?proof={id}` 从本人已完成的同应用首图任务恢复。只有确认后续生成时才提交 `confirmedFrom`，沿用服务端对原策划的单次确认校验。普通 `?reuse=` 不继承确认状态。

执行迁移 000046 后，素材接口返回 tags 字符串。PUT /api/assets/{id} 可写入 tags，按空格、中英文逗号分隔，正规化后最长 512 字符。GET /api/assets 的 q 支持至多十个以空白分隔的关键词，每个关键词都要在文件名、分组名或标签中命中，常见中英文词汇支持别名。

### UGC 视频

工作台复用画布节点后台任务。可选的 `generate_text` 使用 `style=ugc`，`instruction` 包含目标语言、商品特征、演示动作和场景。返回的 `text` 应逐镜提供非空口播，与请求的段数一致。可选 2–12 段，默认三段。用户采用后才替换当前文案。

`generate_image` 按连接顺序接收 `reference_images`，首张固定为商品。每段 `generate_video` 传独立的 `first_frame`、`aspect_ratio`（默认 9:16）、`duration`（默认 8 秒）、`resolution`、`model` 和 `generate_audio`。首帧确认由画布客户端管理。特写不请求声音。合成复用浏览器本地的 `concat_video`，仅上传成片，详见[连线契约](canvas-schema.md#ugc-商品视频)。

### 画布节点后台任务

画布先保存节点任务编号，再向 `/api/projects/{projectId}/node-jobs/{job}` 提交请求。仅项目所有者和编辑者可用，任务按发起账号与项目隔离。

- POST 提交 `{"calls":[…]}`，包含 1 到 100 个同一工具的直接调用，每个调用使用独立的 `tool_call_id`。返回 202 后可关闭页面。同一任务编号在记录有效期内只执行一次。
- GET 携带 `?after=0` 按已读事件数获取最多 100 条 AG-UI JSON 字符串，返回 `{"events":[…]}`。遇到 `RUN_FINISHED` 结束。未找到记录返回 `{"missing":true}`，重连只读取，不自动重提。
- DELETE 记录停止意图，跳过尚未提交的调用。已取得算汐任务号时，只有仍在排队且未开始执行的任务可撤回。已经开始生成的任务继续查询，按最终结果保存和结算。关闭页面只停止页面轮询。
- 新任务在 MySQL 写入任务号、调用编号、算汐任务号和事件。终态事件保留约 7 天，按分钟分批清理。旧版 Redis 记录仍可读至自然过期。完整鉴权和参数校验前断线时，可能尚未接单。
- 节点执行上限为 2 小时。服务中断后，心跳失联超过 5 分钟的任务由下轮清理补齐未完成的调用及结束事件。已保存事件仍可读取，未完成的付费操作不会自动重提。请先查素材库和生成记录。

### 设计助手逐步确认

画布智能体在 `control_mode=confirm` 的 `CONFIRMATION_REQUIRED` 事件中可附带一次性 `continuation`。客户端确认时将它和项目编号、原工具名称及修改后的参数传回 `POST /api/agent/tool/execute`。后端执行已确认的工具，沿用原生 tool_calls、工具结果和引用标签继续规划。每个后续执行动作都会单独请求确认。拒绝时不再发起调用。

每轮最多 8 次规划。确认凭据绑定发起用户、项目和工具，单次有效 15 分钟，保存在当前后端进程中。重启或切换服务实例会导致凭据失效。没有凭据的普通工具调用保持原有行为。画布的本地 Agent 接入见 [MCP 使用说明](../../mcp/README.md)。

### TikTok 带货视频爆款复刻（C44）

#### 个人 AI 自动导演

- `POST /api/flow-runs` 仍使用 `app_id=viral-video`。单项任务的 `graph.outputs.final` 指向 `concat_video`，含 `args.viral_director=true`、`viral_durations`、`fps` 和 `viral_continuous_at`。后者按原片绝对秒递增，必须对应精确的片段分界，允许空数组。自动模式不与首段暂停、手动接续及节点重试混用。
- 有指定主播且参考位充足时，报价前通过 `POST /api/video/shot-frames` 从首镜开场抽一帧。图片绑定 `director_frame`，只用于生成共享的 2K 定妆图。报价和确认使用同一张图片。单段任务也可以含定妆图，费用随报价展示。手选模型时保留自动分段与接续，仅列出同等级且容纳所需素材的模型。
- 自动导演的生成步骤可返回 `result.director_references`。其中 `images`、`videos` 和 `roles` 反映发送前展开的参考数量与图片角色，`full_color` 表示保留视频参考色彩，`face_softened` 表示实际使用了视频人脸柔化遮罩。它们不代表供应商采纳了全部参考，也不表示人物或商品通过了验收。
- 多段自动导演按最终合成连线确定每段的序号和全片时窗。计划接续的相邻段依次分析，后一段把前段已规划的口播当作去重参考。未接续的场景仍可并行。该参考不会写入生成步骤的参数，不会增加分析次数，也不能保证模型实录时没有重复。
- 每次报价生成新 UUID v4 作为 `client_request_id`。先 `dry_run=true`，须收到 `estimate.viral_director=true`。若请求含 `viral_retake_once=true`，还须收到同名报价开关。用户确认后提交相同参数、同一标识及 `max_credits`。个人导演重复提交复用同账号、同项目的原运行，不重复预留。工作任务保持原授权和去重规则。
- 补拍授权默认关闭。勾选后总报价最多额外预留最贵的一段，仅初次运行允许按验收结果自动重拍一次。不会自动重拍需要连带重做后续接续段的片段。实际补拍按调用结算，落选也会产生费用，未使用的预留释放。手工重做用 `rerun-estimate` 重新计入所有计划接续的后段，确认 `max_credits` 后才执行。历史任务和重做不继承补拍授权。
- 个人成片若有计划接续的相邻段，工作台对比自动生成的 `script`。原生口播保留重复段落，出现多处连续短语重合时提供重排报价。本人已完成的单项任务才显示入口，逐字指定的台词除外。仅在打开确认框后请求 `rerun-estimate`，从后一段的分析节点 `from=analyzeN` 开始，沿用原模型和参考图，确认后按相同参数及 `max_credits` 提交 `rerun`。报价包含受影响的后续接续段，不会自动扣费。匹配依据是台词草稿，实际音轨需另行校验。
- 成功的生成步骤可能含 `result.continuation.{from,at}`（相对上一段的取帧秒）或 `continuation_skipped`。最终合成步骤在 `result.viral_director` 返回 `selected`、`candidates[]`、可选 `incomplete`、`retake`（`selected`、`kept`、`failed`）和从 1 开始的 `take`。`selected` 的值为 `original`、`cuts`、`motion`、`gesture`、`reframe` 或 `hybrid`。每个已测版本含 `metrics` 和 `issues`，可有 `subject_timing`、`speech`、`drifts`、`losses`、`jumps`。`subject_timing` 衡量低分辨率亮度变化时序，无法判断动作含义。`speech=disabled` 表示未启用本地转写。
- 合成结果可含 `viral_director.auto_edit`。其中 `duration` 使用累计帧时钟，`reused` 为保留原声的段数，当前 `selected` 为 `source_takes`，`visual_repaired` 表示是否采纳不同版本的画面拼接。已有镜头的素材地址从已授权的同一任务项读取，前端不能提交候选路径。
- MiniMax 自动导演只验收按目标时长合成的原生音画。各模型均不重绘口型或拼接代替口播。双人动作可含 `turn_back_left_lane`、`turn_back_right_lane`，按画面左右独立测量肩髋朝向，未获取完整轨迹时用 `pose_left_lane`、`pose_right_lane` 标记未核实。
- 以下字段兼容历史混音任务。新任务不产生 `speech_mix`、`repaired=true`、`audio[]` 或 `lip_sync`。`speech` 区分 `none`、`unavailable`、`attention`、`verified` 和 `repaired`。可选 `fault_take` 从 1 开始，成功修复后保留故障来源。仅 `repaired=true` 且选择混音时可显示已修复。`audio[]` 记录 `take`、是否使用 `backup`、原声 `in/out` 和交付时钟 `at/until`，单位为秒，不返回转写文本。混音的 `lip_sync=voiceover` 表示自动旁白，`aligned` 表示本地口型候选通过运动和画面检测。此字段无法证明每个音素都吻合。
- 可选 `actions[]` 每项记录 `action`、`start`、`end`、可选实测开始 `observed`、`evidence` 和 `status`。状态为 `match`、`drift`、`missing`、`different` 或 `unclear`，左、右相对屏幕。缺少证据不能视作合格。已测偏差写入 `viral_review.issues` 并保留可下载成片。只有初始报价单独授权补拍时，实证缺陷才可触发一次收费修复，证据不足或重复文案本身不会触发补拍。
- 导演任务恢复、继续和重跑时，如果中断前的模型异步请求仍有未匹配的回执或已结算进价高于本地记录，服务会拒绝再次提交生成。核对按每笔预留分别进行，不影响仅重新合成的任务。检查本身不修改历史账目。如果个人单项任务在重做时中断，排队中的项目仍带有上一版 `final` 视频，工作台会单独提供「下载上一版 MP4」。这一文件不作为本次重做的验收结果。
- 生成音轨启用本地转写且各段计划台词齐全时，`viral_review.issues` 与候选的 `issues` 可含 `speech_extra`。当至少 80% 的计划词可匹配，且多出的词不少于 9 个并达到计划长度的三分之一时提示实录过长。计划总词数至少 5 个，汉字按字计。仅返回信号，不保存识别稿，不自动发起付费操作。
- 自动校时生效时，`result.take_timing[]` 可附带 `fps` 和 `segments[]`，保留每段的 `source_in`、`source_out` 和平均 `rate`。细分区间的 `from_frame` 至 `to_frame` 为成片帧号，含起点不含终点。区间的源时间从对应生成素材的起点计算，音画使用相同变速。
- `result.viral_review` 描述入选文件。`blank_frames` 和 `shots[].blank_at_sec` 指向成片中原片没有的持续黑白画面，可与 `seam_jump`、`motion_loss` 等并存。`needs_review` 仍可下载，展示遗留风险，不触发付费验收。读取结果必须核对最终步骤 URL 与任务成片 URL。专业模式单独计价的逐动作核对继续使用下述接口。

- `POST /api/video/breakdown` 增加按需动作核对。`video_url` 指向成片，`shots` 传 1–24 个从零连续的全片时间窗，`action_review.source_url` 指向原片。`action_review.targets` 为 1–64 个按绝对秒递增的 `{shot, at, note, untimed?}`，镜号从 1 开始，每条说明最多 160 个字符。无动作时点的镜头取中点并设 `untimed=true`，只比较动作。两条片的时长与时间窗末端之差各自最多 0.05 秒，最长 120 秒。素材须在本人或可访问的项目内。
- 首次发送 `dry_run=true`，必须收到 `action_review=true`、`model` 和 `credits`。用户确认后传 `dry_run=false`、相同的模型与 `max_credits`。仅发送左原片、右成片的 8 fps 静音拼屏和动作目标。返回 `checks[]` 的 `index` 对应目标序号，`evidence` 为简短依据。动作相符时 `observed_sec` 是成片绝对秒，有明确目标且偏离超过 0.30 秒时状态为 `drift`，其余为 `match`。动作不同、缺失、证据不足分别为 `different`、`missing`、`unclear`，时间为空。数量、顺序、状态或时间越界均拒绝结果并释放预留。核对结果不修改人工验收或自动发起重做。
- `concat_video` 结果可能含 `take_timing[]`，其中 `take` 为从 1 开始的生成段号，`source_in`、`source_out` 为源片段秒数，`rate` 为音轨适配倍速，`check_tail` 提醒检查尾音。自动画面校剪可另调片内节拍。未调整的片段通常省略。`viral_shot_durations` 仅在显式选择 `audio_mode=generated` 时尝试保护尾音，手动删除区间、沿用原片音轨、静音及旧逐镜任务不启用这项调整。
- `POST /api/video/breakdown` 的每个镜头可返回 `events: [{at, note}]`。时间以本镜起点为零，按秒严格递增，不包含镜头结束时刻。服务端最多保留 5 条有效标注。人工编辑每镜最多 8 条，每条说明最多 120 个字符。任务在 `meta.viral_video.controls.shots` 或 `meta.viral_shot_remake.shots` 保存可选事件数组。旧任务没有事件仍可还原。
- 人工验收选择只存当前浏览器。重做报价仍走 `POST /api/flow-runs/{id}/items/{index}/rerun-estimate`。同模型从当前视频节点开始，换模型从该段分析节点开始。只有确认后才向 `rerun` 发送同样的分支参数和 `max_credits`。重做范围按计费片段计算，多个短镜头可能共用一个片段。


- 未关联工作、单项、多段的服装试穿或统一参考图直出可在最终合成节点设置 `viral_preview_first=true`。只有 `dry_run` 报价回显 `estimate.viral_preview_first=true` 才提交该模式。首次预留全片费用，完成共用图片、各段分析和首段后按实际调用结算并释放余款。首段保留在对应 `generate_video` 步骤，`final` 为空，运行状态为 `done`，任务项为 `needs_review`。列表和详情通过 `viral_review_state` 区分 `first_take`（首段待确认）和 `attention`（成片待核对）。
- 任务本人从待确认详情的 `items[0].qa.viral_preview` 读取 `ref`、`join` 和一次性 `token`。用 `from=join` 指向该合成节点，仅在其 `overrides` 中传入 `viral_approve_first=token`，先请求 `POST /api/flow-runs/{id}/items/0/rerun-estimate`。本人确认剩余报价后，在同一请求体中附上 `max_credits` 发至对应 `/rerun`。只补未执行的片段和合成。确认与新预留在同一事务内提交。普通恢复、重复提交、替换首段或缺失前置步骤均不能绕过确认。
- 可在首段确认的合成节点覆盖项里另传 `viral_continuations`。例如 `{"from":"join","overrides":{"join":{"viral_approve_first":"<token>","viral_continuations":{"video2":2.5,"video4":"tail"}}}}`。键是需要接续的目标生成节点，前驱按 `clips` 顺序推导。`"tail"` 取前一段按口播和帧率计算的保留尾部。仅第二段可指定已预览的首段原始秒数，支持 0。服务端校验先前的令牌、项目、用户、模型参考容量及实际视频。禁止初次创建或普通重试时注入、改写接续关系。未选的片段并行执行。选择的片段等待上一段成功，额外参考图仅在生成时加入，原始动作视频保留。生成步骤的 `result.continuation` 返回 `from` 和请求取帧的 `at`（秒）。参考图不保证像素级首帧锁定。
- 商品主色有明显且持续的突变时，`viral_review.issues` 还可含 `product_color_change`，`color_change.before_sec` 与 `color_change.after_sec` 是成片相邻采样时间。长片会降采样。仅用于定位，不能据此判定衣服是否正确。
- 直接参考视频、跟随原片且有人物出镜时，可显式设置 `meta.viral_video.controls.garmentLook=true`。默认关闭。应用通过 `dry_run=true` 报价，确认后带 `max_credits` 提交，计入一张 2K 试穿定妆图。各段拆解和生成共用该图。任一段无法确认服装一致性时停止提交视频，已完成的生图和分析仍按实际结算。详见[参考图顺序和核对规则](canvas-schema.md#带货视频参考来源c44)。
- 系统对符合条件的原速直接参考成片返回 `viral_review`。其中 `status` 为 `attention` 或 `unverified`，`issues` 可含 `cut_count`、`cut_drift`、`product_color_missing`、`product_color_partial`、`insufficient_evidence`。每条 `shots[]` 包含原片的 `start_sec`、`end_sec`、`sample_sec`，可附 `nearest_cut_sec`、`ordered_cut_sec`、`cut_drift` 和 `color`（`weak`、`visible` 或 `unknown`）。有明确疑点时任务项进入 `needs_review`，保留成片，运行和生成步骤仍可为 `done`。检查不改人工 `review_status`，不会自动重跑，也不作合格判定。
- 有可比原片时，`viral_review.metrics` 按证据返回 0–100 的 `structure/transition/camera/motion/rhythm/color/composition`。缺测的维度省略。`worst_shot` 是按运动与节奏差异选出的原片镜头序号，从 1 起。`shots[]` 可附 `motion_source/motion_output`（相同采样间隔的平均亮度变化百分比）、`motion_loss`、`motion_at_sec` 和 `score`。`seams[]` 的 `at_sec` 使用成片秒数，`source_delta/output_delta` 为接缝两侧的亮度变化百分比，`jump` 表示额外突跳。新增问题码 `motion_loss` 和 `seam_jump`。逐镜首帧后的 `shot_render` 仅在 R2V 区间对应同一原片和剪辑时钟时加测，不自动改剪。
- `POST /api/video/speech-check` 只处理有访问权且不超过 120 秒的成片。`lines` 提供口播台词，无脚本时设置 `lines: []` 及 `transcript_only: true`。先带 `video_url` 和 `dry_run: true` 询价，再按原参数带 `dry_run: false`、`model` 和 `max_credits` 确认，项目内传 `project_id`。无效词时码不会作为有效识别结算。无脚本结果仅显示字幕，不标台词命中。导入已有逐词文件在浏览器本地执行，不调用此接口。
- `POST /api/flow-runs/{id}/viral-review` 按需复查本人已完成、未关联协作工作、单项的原速直接参考任务。含自定义分镜时，仅当逐镜时长之和与生成段目标总时长相差不到 0.05 秒且没有删段时允许只读检测，仍禁止自动改动切点。每人每分钟最多 6 次。无需请求体，只从保存的任务中读取原片、商品和确切交付文件，不接受外部 URL。返回 `{url, viral_review}`，不写回任务，不扣积分。

- 对服装商品，应用直接沿用 `product` 插槽。用户无需在 `outfit` 重复上传同一件衣服。`analyze_video` 的结果可包含 `product_garment` 和 `garment_details`。分析阶段从商品图提取服装特征，按出镜设置写入首帧和视频指令，原片只为需要换装的部位提供运动参考。详情见[服装商品与动作参考](canvas-schema.md#带货视频参考来源c44)。
- `POST /api/import/video-link`、`POST /api/video/analyze` 默认返回单个 JSON。调用方可对同一次 POST 设置 `Accept: application/x-ndjson`。逐行读取 UTF-8 事件，以末行 `{code,message,data}` 为准。流开始后 HTTP 200 仅代表已建连，末行缺失或 code 非零均为失败。旧服务的单个 JSON 也可直接读取，禁止为协商进度格式重复提交计费解析。
- 导入事件的 `stage` 依次可能为 `parse / lookup / resolve / download / probe / store / poster / captions / register`。缓存命中走 `lookup → cached`，直链和无字幕源会跳过不适用的步骤。下载事件如 `{"stage":"download","attempt":1,"bytes":1048576,"total":10485760}`，分母未知时仅显示已写入字节数，换源后按新一轮 attempt 重新计算。100% 下载不等于已入库。分析事件按 `source / probe / decode / detect / motion / performance` 报告，`completed / total` 仅用于当前解码采样帧数或动作分析窗口内的镜头数。流中不包含源站签名地址或密钥。
- 工作台上传、导入、裁剪或复用参考视频后，自动调用一次 `POST /api/video/analyze`。传当前片段的 `asset_id` 或 `video_url`，启用 `include_motion=true`、`include_performance=true`、`max_motion_shots=10` 和 `include_palette=false`。本地测量不创建计费任务。更换视频时取消旧请求。失败、空结果或只分析了开头时可以重试或手动添加镜头。同账号、工作空间、素材与分析选项的成功报告在当前页面内存最多保留 12 条，10 分钟过期。失败和不完整报告不缓存。
- 「跟随原片」默认为支持视频参考的直出任务保留毫秒切点。自动分析只测量剪辑、运动和声音信号。口音与动作描述需单独确认听辨。原片可长 2 到 120 秒，具体受模型时长上限和最多 8 次生成的约束。按[原速分段](../../frontend/src/lib/viralTiming.ts)选择接近均衡的自然切点，单个长镜头必要时拆开。每段取模型可用的最小足够时长，按实际生成档位和计费参考秒数逐段估算，按原时长合成。模特视图只提取一次。生成段数与镜头数可不同。多段任务先传 `dry_run:true` 询价，用户确认后传 `max_credits`。服务端检查预留积分，超出该值时不创建任务。超过 120 秒的原片、对话生成使用指定时长。
- `include_performance=true` 时，`shots[].performance` 返回原片绝对秒数的 `motion_peaks`、`energy_peaks` 和 `quiet` 区间。音轨状态 `audio` 有 `mixed`、`none`、`silent` 和 `unavailable`，能可靠检测时附 `pitch_hz` 的高低值、中位数与三段轮廓。按镜头以 20 毫秒为窗，能量比该镜第 90 百分位低 20 dB、持续至少 120 毫秒时标记低音量。配乐会影响测量，音高不用于猜测口音，画面运动也包括运镜。
- 可选的 `POST /api/video/performance` 传 `video_url`、可选 `project_id`、`shots: [{start,end}]`（原片秒数）和 `language`（说明文字语种）。先用 `dry_run:true` 取得 `credits` 和 `model`。用户确认后以 `dry_run:false`、原 `model` 和 `max_credits` 提交。价格上涨或已选线路变化时返回 409。带声视频、镜头拼图和提示的完整请求不超过 4,000,000 字节。执行时校验素材权限和原片时间轴，最多 120 秒、24 镜，需从零连续覆盖原片。将缩小的带声 MP4 发给听辨模型，存在短于 2 秒的镜头时附各镜中间帧辅助定位。返回实扣 `credits` 与按顺序排列的 `shots`，每项有 `index`（从 1 起）、`start`、`end`、`language`（说话语种或 `und`）、`accent`、`tone` 和 `action`。缺镜或乱序时释放预留。前端只填空白项，口音仅用于相同语种，切点变化时丢弃旧结果。
- [听辨和手动指令](../../frontend/src/lib/viralPerformance.ts)的时间以本镜起点为零，编译时转换到渲染段时间。已指定的停顿和动作节拍优先，留空时按所选风格参考实测值。在口播框按停顿换行，非空台词行与手动停顿分隔出的说话区间一一对应时，生成指令带上每行的时间窗。行数不匹配或长镜头被切分时只传原有台词和节拍。多句长镜头在档位合适且总段数允许时独立生成，短问答尽量保留在同段。有声参考保留音轨，成片使用模型生成的声音。合成遇到有声尾部时会对该段音画同步适配时长并保持音高。通常限制在 1.12 倍。只有短片的尾部仍有连续声音、能观察到静音且声音接近素材末尾时，才会尝试利用片头空白，最高 1.20 倍。超出的声音仍可能被裁掉。静音余量直接裁掉。拼接成片可返回 `poster_url`。
- 「指定时长」下[逐镜控制](../../frontend/src/lib/viralDirection.ts)按参考范围内每个 `shots[].start` 的相对位置计算目标切点。直接参考视频从开头按原速取原片、目标时长、模型参考上限和 15 秒中的最短值，保留可用原声。生成节点的 `reference_source_seconds` 保存输入视频时长，以便修改目标秒数或模型后重新计算参考费用。历史任务缺少原片时长时按已记录的参考秒数估算。只提取风格时仍分析整片。优先保留明显的剪辑与转场，合并过近或落在同一秒的切点。每镜至少一秒，合计等于目标秒数。单镜头原片可保持一镜。改目标时长会从原始时间重新计算，不重复分析视频。已经手动改过的时间轴按比例分配，镜头数超过可用秒数时保留内容并提示用户调整。动作和口播留空时由生成阶段规划。
- `POST /api/flow-runs` 保留 `app_id=viral-video`，必填插槽为 `ref_video`、`product`。可选 `productDetail`、`scene`、`outfit`、`presenter` 和 `transcript`。多段任务按时间交集将每条字幕分配到重叠最长的一段，分别连接 `transcript1` 等插槽。模特库与上传人像互斥。直接参考视频且模型明确支持更多图片时，主角身份包最多取 3 个视角，配角使用单视角。只拍商品和仅手部时省略人物及服装。
- 只提取风格或使用只接收首帧的模型时，直出模式可先审首帧。指定模特时默认开启，可取消。首步 `meta.viral_stage=preview` 的工作流以首帧为输出，不含视频生成节点。用户确认后将首帧与已保存的 `video_prompt` 单独询价、提交视频任务，保存 `meta.viral_stage=render` 和 `meta.preview_id`。两次运行分别计费。结果页按任务实际连线展示参考素材，分开提交的任务先核对预览输出与成片首帧。
- `meta.viral_video.controls` 保存实际生效的风格、参考方式、出镜方式、场景与服装文字以及可选的逐镜设置。其中 `followSource` 控制原速，旧记录没有该项时沿用原目标时长。`delivery` 是语气与口音说明。原速任务保留每镜时间，`customShots` 标记是否手动编排，每镜可保存 `seconds`、`camera`、`action`、`speech`、`accent`、`accentLanguage`、`tone`、`pauses` 和 `actionBeats`。`meta.viral_video.source_fps` 保存原片帧率。不写入本地预览数据。素材仍从任务输入读取。执行以[画布节点参数与连接](canvas-schema.md#带货视频参考来源c44)为准，兼容旧任务。
- 「对照原片」并排播放，同步定位，单独监听原片或成片。时长差超过 0.25 秒不启动同步。模型可能改变表演与发音，切点接近不能证明复刻成功。
- 保留原片节奏（`style` 含 `pace`）且按原片分镜时，服务端对具备有效参考视频的成片自动校剪，无需额外请求或积分。最终输出节点的 `steps[].result.auto_alignment` 可选，`status` 为 `aligned`（已校剪）、`partial`（仅部分匹配或需复核）、`matched`（无需调整）、`fallback`（保留原节奏）或 `manual`（手动剪辑）。`cuts` 与 `beats` 分别计入实际调整的切点和动作、运镜节拍。可选的 `opposite` 表示运动方向可能相反，`wind_missing` 表示参考段内检测到明显发丝扫脸，成片对应段可测但未检出。这些信号仅用于复核，缺少字段不代表还原成功。
- [核对成片切点](../../frontend/src/components/video/ViralReview.tsx)按需将成片的 `video_url` 传给同一分析接口，关闭运动与调色板分析，不产生生成任务。原脚本和检测时间轴分别显示，点击时间段定位播放。带入逐镜控制时优先恢复用户保存的脚本，保留手动动作和口播。检测到的剪辑点仅供核对，不覆盖原脚本。
- `/apps/viral-video?run=<id>` 通过 `GET /api/flow-runs/<id>` 查看指定任务。打开链接不会修改当前表单。拆解完成但渲染失败时，点「保留分镜，换模型」可带回原素材、角色和分镜并选择视频模型，重新点击生成才会提交任务。原速任务也可用「重试失败项」调已有单项重跑接口，复用成功的分支，按实际调用结算。付费重跑在提交前合计各分支和下游的费用，检查原任务剩余额度。
- 单独换掉失败片段的模型时，先 `POST /api/flow-runs/{id}/items/{idx}/rerun-estimate`，与 `rerun` 共用 `from` 和 `overrides`，返回本次需预留的 `credits`。检查原任务权限、素材、模型和剩余预算。报价包含指定重跑分支、受影响的下游和其他尚未成功的步骤。读取历史失败时停止。估价不会预留积分或替换成功步骤。确认后调用 `POST /api/flow-runs/{id}/items/{idx}/rerun`，附上本次报价的 `max_credits`。重新计算的预留额度超过该值时拒绝启动。仅更新失败段的分析目标、视频模型与分辨率，重跑关联下游合成。不同模型的音色、光线或服装可能在接缝处变化。
- [模型实测](../../frontend/src/views/ModelGuideView.tsx)页面在 `/help/models`，区分生成与另计的听辨费。开发复核在 `backend` 下运行 `go run ./cmd/viral-compare source.mp4 result.mp4`，输出每条素材的 JSON 行及原片分镜窗口。整轨统计用第 90 百分位能量的 1/126，按 20 毫秒分帧，计入至少 240 毫秒的连续低音量区间，含片头片尾。逐镜提示采用更细的阈值，不能直接相加与整轨对比。
- 可用 `go run ./cmd/viral-conform review.mp4 < edit.json` 从本地素材另做校时版。例 `{"fps":24,"shots":[{"file":"take.mp4","in":0.2,"out":2.2,"frames":48,"crop_top":0}]}`。输入起止用秒，输出长度用帧，`crop_top` 为从顶部裁去的偶数像素，保留宽高比。最多 24 段、120 秒，支持 24、25、30 fps。使用合成节点相同的保音调变速，不改原任务，不将人工校时计入模型原始成绩。

- 「删减口播」在生成节点全部成功后可用。向 `POST /api/flow-runs/<id>/items/0/rerun` 提交 `{"from":"join","max_credits":0,"overrides":{"join":{"viral_omit":[null,{"start":7.37,"end":9.1},null]}}}` 可以在三段中的第二段剪去一次口误。起止点使用该生成片段内的秒数。重新合成时提交零积分上限。若仍有付费片段待完成，拒绝启动，保留已有成片和任务上限。重新合成将替换任务当前成片。传全 `null` 数组可从原始片段复原。

### 分镜工作台与曲线调色（C10–C12）

网页 `/apps/tone_curve` 和 `/apps/t/tone_curve` 在浏览器内实时预览，直接从原图导出 PNG，多张打包为 ZIP。调色和下载不请求估价、不创建任务，不写入运行历史。素材上传、读取历史和转到无限画布仍使用各自的接口。

分镜生成和显式服务端工作流使用 `POST /api/flow-runs`。先以 `dry_run=true` 估价，提交由用户发起。两种应用的 `app_id` 分别为 `market:story_frames`、`market:tone_curve`。`meta.workflow` 为去掉 `market:` 前缀的 ID，`meta.stage=image`。表单输入在 `meta.input`，每个输出对应一个独立节点，按 `screen1` 至 `screenN` 排序。两镜的 `graph.outputs.final` 例如 `node:screen1,node:screen2`。服务端校验镜头数、参数、绑定和最终顺序，拒绝额外的素材、阶段、重试或条件配置。

**分镜工作台** 的 `imageCount` 为 1–6，`story` 必填，最多 1200 字。`frames` 长度与镜头数相等，每项含 `angle`、必填的 `action`（最多 500 字）和 `model`、`aux`、`primary` 三项参考设置。景别枚举见 [表单](../../frontend/src/schemas/apps/story_frames.json)。

| 参考设置 | 角色、场景、道具的绑定键 | 行为 |
| --- | --- | --- |
| `shared` | `model_1`、`aux_1`、`primary_1` | 共用。没有该图时不占参考位置 |
| `own` | 第二镜用 `model2_1`、`aux2_1`、`primary2_1` | 逐项替换，独立图必填 |
| `off` | 无 | 仅本镜停用 |

每个使用的键只绑定一张图片，同一镜头不重复使用同一 URL。按实际传入 `reference_images` 的顺序生成 `market_refs`。每镜调用一次 `generate_image`，按所选模型及分辨率计价。网页 `/apps/t/story_frames?reuse=<runId>&frame=screen2` 只恢复第二镜的表单与参考，用户确认后作为单镜新任务提交。

**曲线调色** 输入 1–14 张图片。`imageCount` 等于图片数，第 i 个 `transform_image` 节点只读取 `slot:primary_i`（i 从 1 开始）。每个节点必须使用 `operation=curves`，五个纵坐标与 `meta.input.curve` 数组完全一致。输出原尺寸 PNG，预留和结算均为 0 积分。点位、通道和导演便签参数见[画布契约](canvas-schema.md)。

### 画布助手进度与失败恢复

`POST /api/agent/stream` 和 `POST /api/agent/tool/execute` 的 `TOOL_CALL_PROGRESS` 按 `toolCallId` 关联。上游轮询进度统一写入 `percent`，`statusText` 保留阶段和重试说明。没有可报告的模型进度时使用 0，客户端只展示阶段。旧事件的阶段内含百分比时，优先显示该值一次。多工具并行时各自显示进度。

首个工具失败且尚无成功工具的智能体对话可按原技能重新规划。使用新一轮 `/api/agent/stream`，提交原始选定的 `skill_ids`、原引用与 `control_mode=confirm`。重新规划单独计费，生成前再次确认。单节点重试沿用原有逻辑。

### 并行进度与分步成图

`GET /api/flow-runs/{id}` 在执行中的条目上返回 `items[].active_steps`。每项含 `ref`、`attempt`、`text` 与 `pct`，按图中节点顺序排列。空数组表示当前没有可报告的活动节点。实时快照保存在执行进程内，服务重启或由其他实例回答请求时可能暂缺。仅在该字段缺失时回退到兼容字段 `progress`，其值为首个活动节点。不要根据条目状态推算正在执行的节点。

```json
{
  "status": "running",
  "active_steps": [
    { "ref": "screen1", "attempt": 1, "text": "执行中", "pct": 20 },
    { "ref": "screen2", "attempt": 1, "text": "执行中", "pct": 20 }
  ]
}
```

每步完成即可从该条目的 `steps[].outputs` 读取成果。按节点 `ref` 匹配并采用最新尝试，先完成的可能是第二镜。新尝试进行时旧的失败记录仅作历史信息。整个条目结束后，`final` 按图的输出顺序返回。某个输出缺失时请继续按 `ref` 展示，避免把后一张填到前一张的位置。运行摘要的 `done_count` 是条目数，一项可能产生多张图片。

### 全景取景与分镜光学设置（C13、C15）

`POST /api/flow-runs` 的 `market:panorama` 表单使用 `meta.workflow=panorama` 和 `meta.stage=image`。唯一素材绑定为 `primary_1`，接收一张 2:1 等距柱状全景图，解码上限 67,108,864 像素。每个机位生成一个 `transform_image` 节点，`operation=panorama`，`image` 只连接 `slot:primary_1`。按 `screen1` 到 `screenN` 输出，预留与结算均为 0。以下为两机位的 `meta.input` 核心字段。

```json
{
  "aspectRatio": "16:9",
  "imageCount": 2,
  "views": [
    { "yaw": 0, "pitch": 0, "fov": 85 },
    { "yaw": 90, "pitch": 12, "fov": 60 }
  ]
}
```

`imageCount` 为 1–6，必须与 `views` 长度和节点数相同。节点 `aspect_ratio` 与表单画幅一致，角度与对应机位一致。可用画幅见[表单](../../frontend/src/schemas/apps/panorama.json)。成图转分镜只预填独立场景和比例，用户主动开始后才会提交分镜生成。

`market:story_frames` 的 `frames[i]` 与同一镜头的节点参数均支持 `focal_mm` 和 `aperture`。两者均为字符串，缺省和 `auto` 保留原指令。具体枚举和行为见[画布节点契约](canvas-schema.md)。不支持的值或表单与节点不一致会在提交前被拒绝。

### 提示词语言版本

系统提示词和个人提示词的 `translations` 使用语言代码 zh、en、ja、ko、es、fr、de。每项接受 `title`、`text`、`analysis`。示例为 `{"ja":{"title":"商品写真","text":"朝日の中の花"}}`。中文和英文正文优先读取原有 `zh_text` 和 `en_text`。前端优先使用选定语言，缺少正文时依次尝试英语、中文和其他已有版本。列表中的系统译文仅含标题和预览，复制、插入需获取详情。PUT `/api/prompts/{id}` 可以按语言更新个人版本，未提交的字段、语言和媒体保持不变。系统库按同格式导入，旧快照不会清空新增的译文。

### 长剧导出

`POST /api/flow-runs` 使用 `app_id=drama-master` 和所属项目的 `project_id`。全剧使用一个列表插槽和一个 `concat_video` 节点，`bindings.clips` 按播放顺序传入本人已保存的视频，支持自有存储路径和已登记的 CDN 视频原址。每项为 `{kind:"video",url:"/storage/…"}`。节点参数 `drama_timeline` 与片段一一对应。

```json
{
  "ratio": "9:16",
  "language": "zh",
  "shots": [
    { "seconds": 10, "subtitle": "叶澄：你还在这里吗？" },
    { "seconds": 10, "subtitle": "" }
  ]
}
```

- 支持 zh、en、ja、ko、de、es、fr。支持 9:16、16:9、1:1、3:4，分别输出 720×1280、1280×720、720×720、720×960。2–450 镜，每镜 4–15 整秒，合计不超过 3600 秒。单片上限 512 MiB，总输入上限 16 GiB。片段实测时长与镜头设置相差超过 0.6 秒时拒绝合成，错误前的编号对应整部剧的镜头顺序，从 1 开始。
- 服务器需有 FFmpeg、ffprobe、libx264 和 AAC 支持。素材按顺序转码，使用临时磁盘保存中间文件，任务结束清理。输出为 30 fps H.264、双声道 AAC 的 MP4。无声镜头补静音。有字幕时附带可关闭的 mov_text 轨，每镜最多 300 字符，起止时间为镜头边界。分场审核在画布客户端完成，服务端检查项目权限、素材归属、时长和文件格式。
- 通过 `GET /api/flow-runs/{id}` 获取进度，成功时取 `items[0].final[0].url`。后台合成不调用付费模型。未传入该参数时沿用普通拼接限制。部署时先更新 Go 服务，再发布前端。

### 全剧角色配音

需要登录。`GET /api/episode-voices` 返回 `{available,voices,sync,labels,cloud}`，`sync` 表示本机已安装声纹转换和口型模型，`cloud` 动态反映上游 SuanXi 网关与平台配置中启用的能力与可用模型列表（`gateway`、`minimax`、`elevenlabs`、`design`、`clone`、`lipsync`、`speech`、`lipsync_list`、`clone_list`、`design_list`、`dubbing_list`）。`voices` 按语言分组：本地 Kokoro 覆盖 `zh`/`en`，MiniMax（`minimax:*` / `minimax:custom:*`）与 ElevenLabs（`elevenlabs:*` / `elevenlabs:custom:*`）覆盖全部 7 种剧集语言。`POST /api/episode-voices/preview` 接受 `{"language":"zh","voice":"minimax:male-qn-jingying","seconds":5,"line":"下一站见。","delivery":"可选情绪提示","speech_model":"可选覆盖模型"}`，返回 WAV data URL（每用户每分钟最多 36 次）。`POST /api/episode-voices/design`（每用户每分钟 12 次）按人设描述调用 `minimax/voice-design`（支持设置默认 `voice_design` 角色）返回持久化的 `{voice_id,src}` 并按积分预留结算。`POST /api/episode-voices/clone`（每用户每分钟 12 次）接受本人上传的音频素材 `{"audio_url":"/storage/...","consent":true,"preview_text":"..."}`，强制校验 `ai_assets (type='audio')` 归属与 `consent=true` 后调用 `minimax/voice-clone`（支持设置默认 `voice_clone` 角色）克隆永久 `minimax:custom:*` Voice ID 并按积分预留结算。本机 Kokoro 语音包用 `backend/scripts/install-voices.sh` 安装，可用 `ARTODAY_VOICE_DIR` 为安装脚本和 Go 服务指定同一目录。

全剧导出的 `drama_timeline.shots[].audio` 为可选值。省略或空字符串保留原声，缺少音轨时补静音。`dialogue` 要求片段含音轨且转码时的峰值高于 −60 dBFS，否则整次导出失败并返回镜头序号。该检查不判断是否有人声或口型是否同步。`mute` 在导出时丢弃原声。非空模式与全局 `voices` 互斥。

需要声纹转换和口型同步时，每个 `audio="dialogue"` 的镜头都要传 `sync`。例如同一角色在第 1 镜说话，第 2 镜画外音，第三镜只有环境声：

```json
[
  {"seconds":5,"audio":"dialogue","sync":{"role":"rain","reference":1,"face":"left"}},
  {"seconds":5,"audio":"dialogue","sync":{"role":"rain","reference":1,"face":"off"}},
  {"seconds":5}
]
```

`role` 使用角色 ID，最多 12 人。`reference` 为从 1 开始的视频输入序号，或传 `0` 以引用 `drama_timeline.audio_samples[role]` 中本人上传的干净音频样音（WAV/MP3，最长取 30 秒，不占视频轨道）。引用本集视频时须指向同角色的对白镜头，样音镜头指向自己。每个角色使用同一段独立样音，不能引用外部或私有文件。`face` 必填，支持 auto（单张可见人脸）、left、right 和 off（仅处理声音）。与静音、环境镜头及固定旁白不能在同一镜头混用。未选中唯一说话人、跟踪中断或样音过短会返回镜头序号并停止导出。模型仅处理合成任务中的临时文件，不改写素材。旧请求不传 sync，继续输出原声。

跨集样音可用 `drama_timeline.voice_samples`（视频样音，4–15 秒，最多 12 条）或 `drama_timeline.audio_samples`（角色 ID → 已上传干声 WAV/MP3 地址，最多 12 条）。使用 `voice_samples` 时 `bindings.clips` 先放全部正片镜头，再按相同顺序追加有权使用的本地视频；使用 `audio_samples` 时无需追加视频绑定。样音不进入拼接、字幕或片长统计。

需要统一发音时，在 `drama_timeline` 传入 `guide_voices`，将每个说话角色 ID 映射到一个独立的中文或英文发音人 ID。此模式要求 `mix.clean=true` 和已审核的角色样音。每个对白镜头都要传 `reading`，可调整数字读法和停顿。它不覆盖 `subtitle`。试听使用换声前的声音。以下示例让第一个镜头对口型，第二个镜头只播放整集音轨。

```json
{
  "language": "zh",
  "ratio": "9:16",
  "guide_voices": { "rain": "zf_xiaobei" },
  "mix": {
    "clean": true,
    "music": { "url": "/storage/score.wav", "level": 40 },
    "effects": { "url": "/storage/foley.wav", "level": 70 }
  },
  "shots": [
    { "seconds": 5, "audio": "dialogue", "sync": { "role": "rain", "reference": 1, "face": "auto" }, "reading": "请在一零二室等我。", "subtitle": "请在102室等我。" },
    { "seconds": 4 }
  ]
}
```

`mix` 支持在全部声音模式下独立启用（不再局限于 `sync`）。`mix.clean` 丢弃原片背景声并对人声做电平校正；`mix.smooth_duck` 启用人声频段侧链 + 950ms 柔和释放防抽吸闪避；`mix.loudnorm` 将母带归一化至 `-16 LUFS`（48kHz 立体声）。除旧版单条 `music`/`effects` 外，新增多段 `music_cues`（最多 32 段）、`ambience_cues`（最多 32 段）和 `sfx_cues`（最多 64 段），每段包含 `{url,start,end,source_offset,level,loop,fade_in,fade_out}`，支持跨场 J/L-Cut 等功率曲线（`qsin`）交叉淡化与无缝循环（`acrossfade`），避免转场生硬停音。所有音轨均校验本人 `ai_assets (type='audio')` 归属，单条最大 512 MiB。运行时可读取 `items[0].progress.text` 和 `pct`，按转码、对白处理、口型同步、混音与校验阶段显示进度。

可在 `drama_timeline` 添加 `voices`、`speech_model`、`lipsync_model` 与 `dubbing_lipsync`。角色 ID 与音色一一对应，最多 12 人，支持本地 Kokoro、MiniMax Speech（`minimax:*` / `minimax:custom:*`）与 ElevenLabs（`elevenlabs:*` / `elevenlabs:custom:*`）云端音色，所有镜头复用该表；`shots[].delivery` 可向云端语音传递情绪提示，`shots[].offscreen` 标记画外音。当 `dubbing_lipsync=true` 或同期对白 `sync` 模式配置了云端口型模型（`sync/lipsync-3`、`sync/lipsync-3/avatar`、`sync/lipsync-2-pro`）时，服务端通过 SuanXi 网关为画内说话镜头执行云端口型同步（自动跳过 `offscreen=true` 镜头）；未显式传入 `speech_model` / `lipsync_model` 时依次沿用个人设置、平台默认设置与引擎默认模型。未传 `voices` 字段的旧版计划沿用素材原声。示例

```json
{
  "ratio": "16:9",
  "language": "zh",
  "voices": { "yu": "zf_xiaobei", "an": "zm_yunjian" },
  "shots": [
    { "seconds": 5, "speaker": "yu", "line": "你看。", "subtitle": "小雨：你看。" },
    { "seconds": 5, "speaker": "an", "line": "明天见。", "subtitle": "" }
  ]
}
```

开启配音时原声全部静音。每镜一人，`line` 不含说话人名称，无对白时同时省略 `speaker` 和 `line`。每镜最多 300 字符且每秒不超过 24 字符。每次导出只加载一次本地模型，相同音色及台词复用原速 WAV。对白延后 300 毫秒开始，保留至少 200 毫秒尾部余量。必要时最多提速至 1.2 倍，仍放不下则整次导出失败，标明镜头序号。音色不可用或不匹配语言时不会自动更换音色。

## 图片图层与局部编辑应用

`POST /api/agent/tool/execute` 的 `split_layers` 接收 `image`、可选的编辑模型 `model`、`subject` 和 `texts`。两个开关默认打开，至少启用一个。开启主体分离时可附带 `target`，最多 200 个字符，用位置和外观指定目标。未能定位指定对象时返回错误，避免提取其他物品。输入最多 64 Mi 像素，任一边最多 32768 像素。

识别后仅提取文字时估算一次图像编辑，提取主体时估算两次图像编辑，另计视觉解析。结果 `kind: layers`，包含 `source_id`、`source_w`、`source_h` 和 `layers`。图片项含 URL、像素宽高以及 `role: background | subject`。文字项携带原文、颜色与排版提示。坐标框 `box` 的顺序为左、上、右、下，归一化到 0–1。印刷在商品上的文字随实物保留。手动框选和套索在浏览器内完成。

`POST /api/flow-runs` 支持两个应用 ID，设 `dry_run: true` 只估价。每批 1–14 张 primary 原图，每个 `edit_image` 节点只处理对应的一张图。表单、节点和实际指令需一致。

- `label_retype` 要求 `sourceCopy`、`replacementCopy` 非空且不同，`region` 选填，`fitting` 为 `fit` 或 `size`。印刷字段按 JSON 字符串逐字传递和校验。
- `material_study` 要求 `region`，`finish` 为 `boucle`、`brass`、`leather` 或 `enamel`，`tint` 可留空或填写 `#RRGGBB`。颜色为材质参考色。
- 这两个应用默认优先 Nano Banana 3。用户可改用其他兼容的编辑模型。积分按实际模型、分辨率及张数预估，应用无固定单价。
