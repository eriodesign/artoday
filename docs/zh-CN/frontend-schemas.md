# 表单展示配置

> [English](../../frontend/src/schemas/README.md) · **简体中文**

应用使用 `apps/*.json` 的 `controls` 和 `fields`。媒体工具使用 `mediaControls.ts`，画布与模板使用 `lib/opNodes.ts` 中的参数定义。展示配置只影响前端渲染，提交值和模型能力仍由业务层提供。

- `display: { "widget": "ratio-grid", "columns": 4, "density": "compact", "automatic": "auto" }` 与画布共用紧凑比例卡片。只有指定的 automatic 值使用虚线，其余选项用宽高比绘制轮廓。
- 比例网格可指定 `density: "compact"` 使用紧凑卡片，`columns` 独立控制列数。
- 应用 control 的 `primary` 按顺序指定首屏选项，其他值通过「更多」访问。媒体与画布在 display 里指定 primary。省略时展示全部选项。
- `display: { "widget": "segmented" }` 显示分段选择，保留选项原本的数字或字符串类型。画布的 `type: "segment"` 也显式指定分段选择。
- `span: "half"` 在应用和画布属性中占半行，连续两个半行字段并排。省略时占整行。
- `labels` 映射应用选项的可见文字。普通字段用 `widget: "toggle"`、`"select"` 或 `"choice"` 指定开关、下拉或平铺选择，平铺通过 `columns` 指定列数。
- 图片编辑的 `editPreset` 保存预设 ID，自定义编辑使用 `custom`。封面和样例只对应 `presetArt` 的真实编辑效果。旧任务缺少 ID 时按原始提示词匹配。
- 推广图的 `placements` 按用途声明 ID、名称、比例与构图要求。`widget: "placements"` 记录按点击顺序排列的 ID 数组，开启 `multiPlacement` 后按数组长度计张。服务端清单从这里读取用途与比例。

## 应用能力与校验

- 在 `apps/<id>.json` 声明能力。`renderer` 指定文本生图、图片编辑、分镜、曲线或全景等[执行策略](../../frontend/src/lib/marketRenderers.ts)。逐图工具只需配置 `imageEdit`，每张原图对应一个独立编辑节点。两者均省略时使用默认的商品创作流程。
- `planning` 取 `true` 表示始终策划，也可以通过 `{ "field": "...", "equals": "..." }` 指定按选项开启的条件。`styleReferences` 控制风格参考图。`shotEditor` 开启逐屏编辑。`screenPrefix` 决定字段前缀，`screenTypes` 顺序与历史数据里的屏型数组对应，只能在末尾追加。单项可声明 `max` 与 `limitMessage` 限制张数，用 `kind` 指定特殊屏型的素材规则。
- 素材槽的 `label` 可覆盖默认名称。`autoLanguageFrom` 指向决定自动输出语言的字段，亚马逊使用英文，其他选项使用中文。`copyModeField` 指向支持 `specified` 的文案模式字段，`stageField` 指向包含 `image` 和允许的分析阶段的枚举。校验只读取当前应用声明的字段。
- 逐图工具的枚举字段自动参与服务端校验。其他应用用 `validateOption: true` 校验同名选项，用字符串指定实际提交的字段名。逐图文本支持 `required`、`differentFrom`、`format: "hex"`、`literal` 及 `verifyInstruction`，分别用于必填、区别于另一字段、十六进制颜色、逐字印刷和指令核对。
- 从仓库根目录运行 `node frontend/scripts/sync-market-catalog.mjs`，把执行约束同步到 [Go 校验清单](../../backend/internal/flowrun/market_catalog.json)。清单随服务编译，不能由客户端提交或修改。改动后一起提交 JSON，用 `--check` 检查漂移。新增专属执行能力时同步补充 Go 校验和正反例。
