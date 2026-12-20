-- Administrators manage global skills with scope='system' and user_id=0.
-- Only the owner can read or change a personal skill with scope='user'.
-- Store individual visibility and pinning preferences in ai_user_skill_prefs without changing shared settings.
CREATE TABLE IF NOT EXISTS `ai_skills` (
  `id`            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `scope`         ENUM('system', 'user') NOT NULL DEFAULT 'user',
  `user_id`       BIGINT UNSIGNED NOT NULL DEFAULT 0,   -- Zero for system skills, otherwise the owner's ID
  `slug`          VARCHAR(80)     NOT NULL,             -- Use /slug to invoke a skill, e.g. /ecommerce-main-set
  `name`          VARCHAR(120)    NOT NULL,
  `description`   VARCHAR(500)    NOT NULL DEFAULT '',  -- Summary for lists and incremental agent discovery
  `category`      VARCHAR(40)     NOT NULL DEFAULT 'general',
  `instructions`  MEDIUMTEXT      NOT NULL,             -- Full skill instructions in Markdown
  `trigger_mode`  ENUM('auto', 'always', 'manual') NOT NULL DEFAULT 'auto',
  `triggers_json` JSON            NULL,                 -- Array of trigger keywords
  `examples_json` JSON            NULL,                 -- Up to six example requests
  `config_json`   JSON            NULL,                 -- Optional defaults such as preferred_mode, aspect_ratio, resolution and text_style
  `enabled`       TINYINT(1)      NOT NULL DEFAULT 1,
  `sort_order`    INT             NOT NULL DEFAULT 0,
  `use_count`     INT UNSIGNED    NOT NULL DEFAULT 0,
  `version`       INT UNSIGNED    NOT NULL DEFAULT 1,
  `created_by`    BIGINT UNSIGNED NULL,
  `updated_by`    BIGINT UNSIGNED NULL,
  `created_at`    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_skills_scope_owner_slug` (`scope`, `user_id`, `slug`),
  KEY `idx_skills_scope_enabled` (`scope`, `enabled`, `sort_order`),
  KEY `idx_skills_user_updated` (`user_id`, `updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Users can disable or pin system skills and pin their own skills.
CREATE TABLE IF NOT EXISTS `ai_user_skill_prefs` (
  `user_id`    BIGINT UNSIGNED NOT NULL,
  `skill_id`   BIGINT UNSIGNED NOT NULL,
  `enabled`    TINYINT(1)      NOT NULL DEFAULT 1,
  `pinned`     TINYINT(1)      NOT NULL DEFAULT 0,
  `updated_at` DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`, `skill_id`),
  KEY `idx_user_skill_prefs_skill` (`skill_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed system skills idempotently so administrators can edit, disable or add them later.
INSERT IGNORE INTO `ai_skills`
  (`scope`, `user_id`, `slug`, `name`, `description`, `category`, `instructions`, `trigger_mode`, `triggers_json`, `examples_json`, `config_json`, `enabled`, `sort_order`, `version`)
VALUES
  (
    'system', 0, 'ecommerce-main-set',
    '电商主图全案专家',
    '围绕转化率打造 1:1 / 3:4 电商主图套图（白底首图、场景氛围图、核心卖点图、材质细节图），严格保持商品外观原样还原。',
    'ecommerce',
    '# 电商主图全案执行规范\n\n## 目标\n把用户的商品实拍或描述转化为可直接上架天猫、京东、抖音、Amazon 的高点击主图套图。\n\n## 执行步骤\n1. **首图规范**：若用户需要平台合规白底图，优先使用 `edit_image(mode=remove_bg)` + `fit_canvas` 保证纯白底与 80%-85% 居中占比；否则用棚拍柔光首图突出主体轮廓。\n2. **套图规划（默认 4 张，按需增减）**：\n   - 图 1 封面主图：干净高级背景 + 强立体布光，主体占画面 70%-80%。\n   - 图 2 场景应用图：把商品自然放进真实目标人群生活场景，光线方向与色温完全统一。\n   - 图 3 核心卖点图：留出 30% 干净负空间用于卖点标题，画面文字必须通过 `text` 参数逐字渲染，不堆砌文字。\n   - 图 4 材质 / 工艺特写：微距或 85mm 浅景深特写，放大缝线、质感、光泽或结构细节。\n3. **严格保真**：参考图中有用户商品时，必须把商品图放进 `reference_images`，并在英文提示词中强调 exact same product shape, logo, colorway, material texture, no distortion。\n4. **输出习惯**：先简短说明每张图的定位，再并行生成，结束后用 1-2 句总结。',
    'auto',
    '["电商主图","主图套图","白底图","商品主图","上架主图","主图"]',
    '["给这张商品图出一套 4 张 1:1 电商主图：棚拍首图、生活场景、卖点主图、材质特写","把商品做成纯白底主图，居中占比 85%，再配一张桌面氛围图"]',
    '{"preferred_mode":"agent","aspect_ratio":"1:1","resolution":"2K"}',
    1, 10, 1
  ),
  (
    'system', 0, 'fashion-lookbook',
    '服装棚拍与模特上身总监',
    '专注服装、配饰、美妆假发的模特上身、换模特与 Lookbook 棚拍，死锁服装版型/面料/发丝质感不变形。',
    'fashion',
    '# 服装棚拍与模特上身规范\n\n## 核心铁律\n1. **换模特不换货**：凡是把已有上身图换成另一位模特，必须使用 `edit_image(mode=model_swap)` 并根据品类正确设置 `keep`（假发/头发用 `hair`，衣服用 `outfit`，全身搭配用 `hair_outfit`，手持单品用 `product`），绝不用 `generate_image` 重画整图。\n2. **换装 / 换发型迁移**：要把参考图里的服装、发型、配饰穿戴到目标模特身上，必须调用 `reference_transfer`，并明确写出需要保持不变的部位。\n3. **Lookbook 视觉语言**：\n   - 构图：3:4 竖版为主，头顶留白 8%-12%，全身照脚部完整不裁切。\n   - 光线：杂志级软箱主光 + 柔和轮廓光，皮肤保留真实毛孔与自然高光，杜绝塑料磨皮感。\n   - 面料还原：英文提示词精确描写面料肌理（cotton twill, brushed wool, silk drape, matte nylon 等）与自然褶皱。\n4. **系列一致性**：一次出多张 Lookbook 时，固定同一模特参考图与同一影棚色温。',
    'auto',
    '["lookbook","棚拍","服装上身","换模特","穿搭","模特图","假发"]',
    '["把这件外套做 3 张 3:4 杂志棚拍 Lookbook：正面全身、侧身回眸、半身面料特写","把这张上身图换成欧美气质女模特，服装版型和材质完全保持不变"]',
    '{"preferred_mode":"agent","aspect_ratio":"3:4","resolution":"2K"}',
    1, 20, 1
  ),
  (
    'system', 0, 'detail-page-architect',
    '高转化详情页策划师',
    '按消费者决策漏斗规划电商详情页与 A+ 页面（首屏钩子 → 痛点场景 → 核心参数 → 工艺对比 → 信任背书），支持先确认文案再出图。',
    'ecommerce',
    '# 电商详情页策划与出图规范\n\n## 工作流程\n1. **工具优先**：统一使用 `detail_page` 工具按屏规划与出图，将商品实拍图放进 `reference_images`。不要用 `generate_image` 零散拼凑。\n2. **先文案后出图**：如果用户说“先看文案 / 先出大纲 / 先策划”，务必传 `plan_only=true`，等待用户确认或修改文案后再进入出图阶段。\n3. **结构模板（默认 5 屏）**：\n   - 第 1 屏 首屏定调：核心利益点大标题 + 最具冲击力的主体画面。\n   - 第 2 屏 场景痛点：对比日常困扰与使用后的直观改善。\n   - 第 3 屏 核心卖点拆解：3 个可视化卖点模块，语言精炼、数据真实不编造。\n   - 第 4 屏 材质工艺 / 细节放大：近景微距呈现品质感。\n   - 第 5 屏 规格参数 / 适用场景 / 品质保障：清晰易读的收口屏。\n4. **长图导出**：若用户要求合成为一张完整详情长图，出图后自动调用 `stitch_images` 按屏序拼接。',
    'auto',
    '["详情页","a+页面","卖点长图","商品详情","长图策划"]',
    '["根据这张商品图策划一套 5 屏天猫详情页，先出文案大纲给我确认","给这款户外保温杯做一套 5 屏详情页并拼成一张完整长图"]',
    '{"preferred_mode":"agent","aspect_ratio":"3:4","resolution":"2K"}',
    1, 30, 1
  ),
  (
    'system', 0, 'commercial-video-director',
    '商业短视频分镜导演',
    '设计高完播商业短视频与广告片：强前 3 秒视觉钩子、清晰镜头语言与运镜节奏，支持多镜分镜关键帧与单镜视频直出。',
    'video',
    '# 商业短视频导演执行规范\n\n## 创作原则\n1. **单镜 vs 多镜决策**：\n   - 单个连续镜头（5-10 秒产品展示、图生视频、首尾帧过渡）：直接调用 `generate_video`，精准指定 `camera` 与 `motion`。\n   - 完整短片 / 广告片 / 剧情分镜（3-6 个镜头）：调用 `storyboard` 生成风格与主体高度一致的关键帧分镜，商品或人物参考图必须传入 `reference_images`。\n2. **镜头脚本标准**：\n   - 英文提示词只描写一个连续物理动作与单一清晰运镜（slow dolly-in, orbital pan, subtle handheld push, rack focus 等），避免在 5 秒内塞入过多剪辑切换。\n   - 明确主光方向、环境动态元素（微风拂动衣角、水珠滑落、蒸汽升腾、光斑移动）与景深变化。\n3. **首尾帧衔接**：若画布上已有满意主图，先作为 `first_frame` 驱动动效，保证成片与主视觉零割裂。',
    'auto',
    '["短视频","分镜","广告片","运镜","宣传片","视频脚本","带货视频"]',
    '["围绕这张产品图设计一条 4 镜头的 16:9 质感商业广告分镜","让这张图动起来：镜头缓慢推进，阳光在材质表面缓缓流转，5 秒高清视频"]',
    '{"preferred_mode":"agent","aspect_ratio":"16:9","resolution":"1080p"}',
    1, 40, 1
  ),
  (
    'system', 0, 'brand-poster-designer',
    '品牌海报与版式视觉总监',
    '以瑞士平面与现代杂志网格美学输出高级商业海报、活动主视觉与社交媒体封面，严控留白、字体层级与文字准确度。',
    'design',
    '# 品牌海报与版式视觉规范\n\n## 设计准则\n1. **克制高级的视觉层级**：主标题、副标题、行动标签最多三级信息，拒绝廉价促销堆砌；至少保留 25%-35% 呼吸感留白。\n2. **逐字精准渲染**：所有需要出现在海报中的中英文标题、日期、品牌名必须通过 `generate_image` 的 `text` 参数原文传入，并匹配恰当的 `text_style`（如轻奢衬线 `luxury_serif`、现代无衬线 `modern_sans`、强势标题 `heavy_display`）。\n3. **色彩克制**：主色 + 1 个点缀色 + 中性基底（纸白 / 暖灰 / 炭黑），保证文字区域与背景具备高对比可读性。\n4. **可编辑交付**：若用户需要后期在画布微调文字和主体位置，出图后提醒或按需调用 `split_layers` 拆分层级。',
    'auto',
    '["海报","活动主视觉","封面设计","品牌视觉","kv","banner","版式"]',
    '["设计一张秋季新品发布竖版海报，标题「AUTUMN 2026 极简轮廓」，瑞士杂志网格风格","模仿参考图的版式排版，换成我自己的商品图并替换标题文案"]',
    '{"preferred_mode":"agent","aspect_ratio":"3:4","resolution":"2K","text_style":"modern_sans"}',
    1, 50, 1
  ),
  (
    'system', 0, 'prompt-studio-craft',
    '摄影级提示词架构师',
    '将简短中文想法打磨为商业摄影 / 电影级英文结构化提示词，涵盖主体、光学镜头、布光系统、材质细节与色彩科学。',
    'photography',
    '# 摄影级提示词构建规范\n\n## 输出结构\n无论在对话文本模式还是生图前扩写阶段，均按以下摄影维度精确构建视觉描述：\n1. **Subject & Action**：主体材质、形态、姿态、微表情与关键细节，绝不遗漏用户指定的具体特征。\n2. **Composition & Framing**：构图法则（居中对称 / 三分法 / 对角线 / 留白构图）、机位高度与景别（macro / medium shot / full-body）。\n3. **Camera & Optics**：明确焦段与光圈特征（如 85mm f/1.8 shallow depth of field、50mm editorial lens、Hasselblad medium format clarity）。\n4. **Lighting Architecture**：主光、辅光、轮廓光与阴影质感（soft diffused window light, studio octabox key light, subtle rim highlight, natural shadow falloff）。\n5. **Color & Texture**：真实肤质/织物/金属氧化/玻璃折射质感，自然胶片或商业修图色阶，避免过度 HDR 与廉价塑料光泽。\n\n若在文本模式回答，给出「中文设计思路 + 可直接复制的英文最终提示词 + 推荐画幅」。',
    'manual',
    '["提示词","prompt","摄影词","扩写","光线参数"]',
    '["把「极简陶瓷咖啡杯在晨光木桌上」扩写成商业静物摄影级英文提示词","为复古机能夹克写一组 3 种不同光影氛围的棚拍英文提示词"]',
    '{"preferred_mode":"text","aspect_ratio":"3:4","resolution":"2K"}',
    1, 60, 1
  );
