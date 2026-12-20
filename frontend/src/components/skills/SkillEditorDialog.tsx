import { useT } from '@/stores/locale'
import { compactRatioGrid } from '@/schemas/ratio'
import { RatioPicker } from '@/components/ui/RatioPicker'
import { useEffect, useRef, useState } from 'react'
import {
  Copy, Download, FileCode2, FileText, Play, Shield, Sparkles, Upload, User,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Switch } from '@/components/ui/switch'
import { exportSkill, type Skill, type SkillConfig, type SkillScope, type SkillTriggerMode } from '@/api/skills'
import { categoryLabel, useSkillsStore } from '@/stores/skills'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

const TRIGGER_MODES: Array<{ value: SkillTriggerMode; label: string; hint: string }> = [
  { value: 'auto', label: '自动匹配', hint: '匹配关键词自动生效，也会列在智能体目录里按需加载' },
  { value: 'always', label: '始终生效', hint: '每次对话都会自动注入该 Skill 规范（适合全局品牌或风格规则）' },
  { value: 'manual', label: '手动调用', hint: '仅在你于输入框勾选该 Skill 或输入 /指令 时生效' },
]

const PREFERRED_MODES = [
  { value: '', label: '跟随当前模式' },
  { value: 'agent', label: '智能体' },
  { value: 'image', label: '图像' },
  { value: 'video', label: '视频' },
  { value: 'text', label: '文本' },
] as const

const ASPECTS = ['', '1:1', '3:4', '4:3', '9:16', '16:9', '2:3', '3:2']
const RESOLUTIONS = ['', '1K', '2K', '4K', '720p', '1080p']
const TEXT_STYLES = [
  { value: '', label: '由模型搭配' },
  { value: 'modern_sans', label: '现代通用黑' },
  { value: 'luxury_serif', label: '轻奢衬线' },
  { value: 'heavy_display', label: '强势标题黑' },
  { value: 'humanist_kai', label: '温润人文楷' },
  { value: 'rounded', label: '圆润亲和体' },
  { value: 'logo', label: '品牌 Logo 感' },
]

const TEMPLATE_SNIPPET = `# 执行目标
说明这个 Skill 要帮用户完成什么类型的视觉或文案交付物。

## 核心规则
1. 主体与保真：有商品或人物参考图时，保持外观、色彩与材质高度一致。
2. 画面美学：明确构图比例、光线方向、色彩克制与留白标准。
3. 工具策略：指出优先使用的画布工具（如 generate_image / edit_image / reference_transfer / detail_page / storyboard）。

## 输出习惯
先简短说明执行思路，再高效产出，最后用 1-2 句中文总结。`

const IMPORT_PLACEHOLDER = `---
name: 极简静物摄影总监
slug: minimal-still-life
description: 以北欧自然光与克制构图输出高质感产品静物图
category: photography
trigger_mode: auto
triggers:
  - 静物
  - 极简摄影
  - 产品摆拍
aspect_ratio: "3:4"
resolution: "2K"
---

# 拍摄规范
1. 主体居于视觉黄金分割点，背景使用哑光石膏、原木或亚麻织物。
2. 侧逆柔光搭配自然长阴影，保留真实材质颗粒感。`

export function downloadSkillMarkdown(filename: string, markdown: string) {
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

interface Props {
  open: boolean
  onOpenChange: (v: boolean) => void
  /** View or edit an existing skill. Pass null to create one. */
  skill: Skill | null
  /** Creation scope is system for admins or user for personal skills. */
  scope: SkillScope
  /** Open the SKILL.md import tab when creating a skill. */
  initialTab?: 'form' | 'import'
  /** Read-only view of a system skill for non-admins. */
  readOnly?: boolean
  onSaved?: (skill: Skill) => void
  onForked?: (skill: Skill) => void
  onUseInStudio?: (skill: Skill, examplePrompt?: string) => void
}

export function SkillEditorDialog({
  open, onOpenChange, skill, scope, initialTab = 'form', readOnly = false, onSaved, onForked, onUseInStudio,
}: Props) {
  const categories = useSkillsStore((s) => s.categories)
  const isAdmin = useSkillsStore((s) => s.isAdmin)
  const saveSkill = useSkillsStore((s) => s.saveSkill)
  const importMarkdown = useSkillsStore((s) => s.importMarkdown)
  const fork = useSkillsStore((s) => s.fork)

  const translate = useT()
  const [tab, setTab] = useState<'form' | 'import'>(initialTab)
  const [importScope, setImportScope] = useState<SkillScope>(scope)
  const [markdown, setMarkdown] = useState('')

  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const [description, setDescription] = useState('')
  const [category, setCategory] = useState('general')
  const [triggerMode, setTriggerMode] = useState<SkillTriggerMode>('auto')
  const [triggersText, setTriggersText] = useState('')
  const [examplesText, setExamplesText] = useState('')
  const [instructions, setInstructions] = useState('')
  const [config, setConfig] = useState<SkillConfig>({})
  const [enabled, setEnabled] = useState(true)
  const [sortOrder, setSortOrder] = useState(0)
  const [saving, setSaving] = useState(false)
  const [forking, setForking] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const effectiveScope: SkillScope = skill ? skill.scope : scope
  const isEditing = !!skill

  useEffect(() => {
    if (!open) return
    setTab(skill ? 'form' : initialTab)
    setImportScope(scope)
    setMarkdown('')
    if (skill) {
      setName(skill.name)
      setSlug(skill.slug)
      setDescription(skill.description)
      setCategory(skill.category || 'general')
      setTriggerMode(skill.trigger_mode || 'auto')
      setTriggersText((skill.triggers ?? []).join('，'))
      setExamplesText((skill.examples ?? []).join('\n'))
      setInstructions(skill.instructions)
      setConfig(skill.config ?? {})
      setEnabled(skill.scope === 'system' ? skill.global_enabled : skill.enabled)
      setSortOrder(skill.sort_order ?? 0)
    } else {
      setName('')
      setSlug('')
      setDescription('')
      setCategory('general')
      setTriggerMode('auto')
      setTriggersText('')
      setExamplesText('')
      setInstructions('')
      setConfig({})
      setEnabled(true)
      setSortOrder(0)
    }
  }, [open, skill, scope, initialTab])

  const submitForm = async () => {
    if (!name.trim()) {
      toast.error('请填写 Skill 名称')
      return
    }
    if (!instructions.trim()) {
      toast.error('请填写 Skill 执行规范内容')
      return
    }
    setSaving(true)
    try {
      const triggers = triggersText.split(/[,，、\n]+/).map((s) => s.trim()).filter(Boolean)
      const examples = examplesText.split('\n').map((s) => s.trim()).filter(Boolean)
      const saved = await saveSkill(effectiveScope, skill?.id ?? null, {
        name: name.trim(),
        slug: slug.trim() || undefined,
        description: description.trim(),
        category,
        trigger_mode: triggerMode,
        triggers,
        examples,
        instructions: instructions.trim(),
        config,
        enabled,
        sort_order: effectiveScope === 'system' ? Number(sortOrder) || 0 : undefined,
      })
      toast.success(isEditing ? `已更新 Skill「${saved.name}」` : `已创建 Skill「${saved.name}」`)
      onSaved?.(saved)
      onOpenChange(false)
    } catch (err: any) {
      toast.error(cleanError(err?.response?.data?.data?.message || err?.message) || '保存 Skill 失败')
    } finally {
      setSaving(false)
    }
  }

  const submitImport = async () => {
    if (!markdown.trim()) {
      toast.error('请粘贴或上传 SKILL.md 内容')
      return
    }
    setSaving(true)
    try {
      const targetScope = importScope === 'system' && isAdmin ? 'system' : 'user'
      const created = await importMarkdown({ markdown, scope: targetScope })
      toast.success(`已导入 Skill「${created.name}」`)
      onSaved?.(created)
      onOpenChange(false)
    } catch (err: any) {
      toast.error(cleanError(err?.response?.data?.data?.message || err?.message) || '导入失败，请检查格式')
    } finally {
      setSaving(false)
    }
  }

  const handleFileUpload = (file: File) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') setMarkdown(reader.result)
    }
    reader.readAsText(file, 'utf-8')
  }

  const handleExport = async () => {
    if (!skill) return
    try {
      const res = await exportSkill(skill.id)
      downloadSkillMarkdown(res.filename, res.markdown)
      toast.success(`已导出 ${res.filename}`)
    } catch {
      toast.error('导出失败')
    }
  }

  const handleFork = async () => {
    if (!skill) return
    setForking(true)
    try {
      const created = await fork(skill.id)
      toast.success(`已复制为你的账户级 Skill「${created.name}」`)
      onForked?.(created)
    } catch (err: any) {
      toast.error(cleanError(err?.response?.data?.data?.message || err?.message) || '复制失败')
    } finally {
      setForking(false)
    }
  }

  const selectCls = 'h-[35px] w-full rounded-md border border-line bg-sheet px-2.5 text-xs text-editor-text focus:border-mark'
  const fieldLabel = 'block text-xs font-[650] text-editor-text'
  const triggerHint = TRIGGER_MODES.find((t) => t.value === triggerMode)?.hint

  if (readOnly && skill) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[86vh] max-w-[680px] flex-col gap-0 overflow-hidden p-0">
          <div className="border-b border-line px-[22px] pb-4 pt-[22px] pr-12">
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              <Chip tone="panel"><Shield />平台系统 Skill</Chip>
              <Chip>{categoryLabel(skill.category, categories)}</Chip>
              <Chip>{TRIGGER_MODES.find((m) => m.value === skill.trigger_mode)?.label ?? '自动匹配'}</Chip>
              <span className="mono text-[11px] text-mute">/{skill.slug} · v{skill.version}</span>
            </div>
            <DialogTitle>{skill.name}</DialogTitle>
            {skill.description && <DialogDescription className="mt-1.5">{skill.description}</DialogDescription>}
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-[22px] py-4">
            {skill.triggers.length > 0 && (
              <div>
                <div className="mb-1.5 text-xs font-[650] text-mute">{skill.trigger_mode === 'auto' ? '自动触发关键词' : '标签'}</div>
                <div className="flex flex-wrap gap-1.5">
                  {skill.triggers.map((t) => <Chip key={t} tone="panel">{t}</Chip>)}
                </div>
              </div>
            )}

            <div>
              <div className="mb-1.5 text-xs font-[650] text-mute">执行规范（Markdown）</div>
              <pre className="whitespace-pre-wrap break-words rounded-lg border border-line bg-panel p-3.5 font-mono text-xs leading-[1.7] text-editor-text">
                {skill.scope === 'system' ? translate(skill.instructions) : skill.instructions}
              </pre>
            </div>

            {skill.examples.length > 0 && (
              <div>
                <div className="mb-1.5 text-xs font-[650] text-mute">示例指令（点击后选择项目并编辑草稿）</div>
                <div className="grid gap-1.5">
                  {skill.examples.map((ex, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => { onOpenChange(false); onUseInStudio?.(skill, ex) }}
                      className="flex items-center justify-between gap-2 rounded-md border border-line bg-sheet px-3 py-2 text-left text-xs transition-colors hover:border-mark hover:bg-panel"
                    >
                      <span className="min-w-0 flex-1 leading-relaxed">{ex}</span>
                      <span className="shrink-0 text-[11px] font-[650] text-mark">试一试 →</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <DialogFooter className="flex-wrap items-center justify-between border-t border-line bg-canvas px-[22px] py-3.5">
            <Button variant="outline" size="sm" onClick={() => void handleExport()}>
              <Download />导出 SKILL.md
            </Button>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled={forking} onClick={() => void handleFork()}>
                <Copy />{forking ? '正在复制…' : '复制为我的 Skill'}
              </Button>
              {onUseInStudio && (
                <Button size="sm" onClick={() => { onOpenChange(false); onUseInStudio(skill) }}>
                  <Play />在画布试用
                </Button>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[88vh] max-w-[720px] flex-col gap-0 overflow-hidden p-0"
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="border-b border-line px-[22px] pb-3.5 pt-[22px] pr-12">
          <DialogHeader>
            <div className="flex flex-wrap items-center gap-2">
              <DialogTitle>
                {isEditing
                  ? (effectiveScope === 'system' ? '编辑平台系统 Skill' : '编辑我的 Skill')
                  : (tab === 'import' ? '导入 SKILL.md' : effectiveScope === 'system' ? '新建平台系统 Skill' : '新建账户级 Skill')}
              </DialogTitle>
              <Chip tone={effectiveScope === 'system' ? 'live' : 'panel'}>
                {effectiveScope === 'system' ? <><Shield />平台系统级</> : <><User />个人账户级</>}
              </Chip>
            </div>
            <DialogDescription>
              {effectiveScope === 'system'
                ? '保存后立即向全平台所有用户生效。普通用户可独立开启/停用，或复制一份为自己的定制版本。'
                : '仅对当前登录账号生效；可在任意画布通过 /指令、Skill 选择器或自动匹配激活。'}
            </DialogDescription>
          </DialogHeader>

          {!isEditing && (
            <div className="mt-3">
              <Segmented<'form' | 'import'>
                aria-label="创建方式"
                value={tab}
                onChange={setTab}
                options={[
                  { value: 'form', label: '表单编写', icon: <FileText /> },
                  { value: 'import', label: '导入 SKILL.md', icon: <FileCode2 /> },
                ]}
              />
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-[22px] py-4">
          {tab === 'import' && !isEditing ? (
            <div className="space-y-4">
              {isAdmin && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-panel px-3 py-2.5">
                  <div>
                    <div className="text-xs font-[650]">导入作用域</div>
                    <div className="text-[11px] text-mute">管理员可直接导入为全平台可见的系统级 Skill</div>
                  </div>
                  <Segmented<SkillScope>
                    aria-label="导入作用域"
                    size="sm"
                    value={importScope}
                    onChange={setImportScope}
                    options={[
                      { value: 'user', label: '我的账户 Skill' },
                      { value: 'system', label: '平台系统 Skill' },
                    ]}
                  />
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <label className={fieldLabel}>SKILL.md 内容（支持标准 YAML Frontmatter）</label>
                <div className="flex items-center gap-1.5">
                  <Button type="button" size="xs" variant="outline" onClick={() => setMarkdown(IMPORT_PLACEHOLDER)}>
                    填入示例
                  </Button>
                  <Button type="button" size="xs" variant="outline" onClick={() => fileRef.current?.click()}>
                    <Upload />选择 .md 文件
                  </Button>
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".md,.markdown,.txt"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) handleFileUpload(f)
                  }}
                />
              </div>

              <textarea
                value={markdown}
                onChange={(e) => setMarkdown(e.target.value)}
                rows={14}
                placeholder={IMPORT_PLACEHOLDER}
                className="w-full resize-y rounded-lg border border-line bg-canvas p-3 font-mono text-xs leading-[1.65] text-editor-text placeholder:text-faint focus:border-mark"
              />

              <p className="text-[11px] leading-relaxed text-mute">
                兼容 Claude / Antigravity 标准 <code className="mono">SKILL.md</code> 格式。若未填写 <code className="mono">slug</code>，系统会根据名称自动生成命令标识。
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className={fieldLabel}>名称 <span className="text-hot">*</span></label>
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="例如：小红书种草图文总监"
                    maxLength={120}
                    className="h-[35px] bg-canvas"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className={fieldLabel}>指令标识（支持 /slug 快速调用）</label>
                  <div className="relative">
                    <span className="mono pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-mute">/</span>
                    <Input
                      value={slug}
                      onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '-'))}
                      placeholder="留空自动生成，如 xhs-editorial"
                      maxLength={80}
                      className="mono h-[35px] bg-canvas pl-6"
                    />
                  </div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-[180px_1fr]">
                <div className="space-y-1.5">
                  <label className={fieldLabel}>分类</label>
                  <select value={category} onChange={(e) => setCategory(e.target.value)} className={selectCls}>
                    {categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className={fieldLabel}>触发方式</label>
                  <Segmented<SkillTriggerMode>
                    aria-label="触发方式"
                    value={triggerMode}
                    onChange={setTriggerMode}
                    options={TRIGGER_MODES.map((m) => ({ value: m.value, label: m.label }))}
                  />
                  {triggerHint && <p className="text-[11px] text-mute">{triggerHint}</p>}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className={fieldLabel}>简介（供列表与智能体目录发现）</label>
                <Input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="一句话说明这个 Skill 擅长什么场景、能保证怎样的输出标准"
                  maxLength={500}
                  className="h-[35px] bg-canvas"
                />
              </div>

              {triggerMode === 'auto' && (
                <div className="space-y-1.5">
                  <label className={fieldLabel}>自动触发关键词（逗号分隔，最多 16 个）</label>
                  <Input
                    value={triggersText}
                    onChange={(e) => setTriggersText(e.target.value)}
                    placeholder="例如：小红书, 种草图, 封面, 对比测评"
                    className="h-[35px] bg-canvas"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className={fieldLabel}>Skill 规范与执行指令（Markdown）<span className="text-hot">*</span></label>
                  <div className="flex items-center gap-2">
                    <span className="mono text-[11px] text-mute">{instructions.length} / 32000</span>
                    {!instructions.trim() && (
                      <Button type="button" size="xs" variant="outline" onClick={() => setInstructions(TEMPLATE_SNIPPET)}>
                        <Sparkles />插入标准模板
                      </Button>
                    )}
                  </div>
                </div>
                <textarea
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  rows={10}
                  placeholder="写清角色定位、工作流程、工具调用铁律、视觉与文案质量标准…"
                  className="w-full resize-y rounded-lg border border-line bg-canvas p-3 font-mono text-xs leading-[1.65] text-editor-text placeholder:text-faint focus:border-mark"
                />
              </div>

              <div className="space-y-1.5">
                <label className={fieldLabel}>示例指令（每行一条，最多 6 条，选填）</label>
                <textarea
                  value={examplesText}
                  onChange={(e) => setExamplesText(e.target.value)}
                  rows={2}
                  placeholder={'给这款新品出 4 张 3:4 小红书种草封面图\n结合这张商品图写一段高转化种草文案'}
                  className="w-full resize-y rounded-lg border border-line bg-canvas p-2.5 text-xs leading-[1.6] text-editor-text placeholder:text-faint focus:border-mark"
                />
              </div>

              <div className="rounded-lg border border-line bg-panel/60 p-3">
                <div className="mb-2.5 text-xs font-[650] text-editor-text">推荐默认规格（选填 · 仅在未手动指定时生效）</div>
                <div className={cn('grid gap-2.5', effectiveScope === 'system' ? 'sm:grid-cols-5' : 'sm:grid-cols-4')}>
                  <div className="space-y-1">
                    <span className="text-[11px] text-mute">创作方式</span>
                    <select
                      value={config.preferred_mode ?? ''}
                      onChange={(e) => setConfig((c) => ({ ...c, preferred_mode: e.target.value as SkillConfig['preferred_mode'] }))}
                      className={selectCls}
                    >
                      {PREFERRED_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] text-mute">默认画幅</span>
                    <RatioPicker label="默认画幅" className={selectCls} value={config.aspect_ratio ?? ''}
                      display={{ ...compactRatioGrid, automatic: '' }}
                      options={ASPECTS.map(value => ({ value, label: value || '不指定' }))}
                      onChange={aspect_ratio => setConfig(c => ({ ...c, aspect_ratio }))} />
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] text-mute">清晰度</span>
                    <select
                      value={config.resolution ?? ''}
                      onChange={(e) => setConfig((c) => ({ ...c, resolution: e.target.value }))}
                      className={selectCls}
                    >
                      {RESOLUTIONS.map((r) => <option key={r || 'auto'} value={r}>{r || '不指定'}</option>)}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] text-mute">画面字体</span>
                    <select
                      value={config.text_style ?? ''}
                      onChange={(e) => setConfig((c) => ({ ...c, text_style: e.target.value }))}
                      className={selectCls}
                    >
                      {TEXT_STYLES.map((ts) => <option key={ts.value || 'auto'} value={ts.value}>{ts.label}</option>)}
                    </select>
                  </div>
                  {effectiveScope === 'system' && (
                    <div className="space-y-1">
                      <span className="text-[11px] text-mute">排序权重</span>
                      <Input
                        type="number"
                        value={sortOrder}
                        onChange={(e) => setSortOrder(Number(e.target.value))}
                        className="h-[35px] bg-sheet"
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-line bg-sheet px-3.5 py-2.5">
                <Switch
                  checked={enabled}
                  onChange={setEnabled}
                  label={effectiveScope === 'system' ? '全平台发布启用' : '启用该 Skill'}
                  description={effectiveScope === 'system'
                    ? '关闭后普通用户将不可见、也不会自动触发（仅平台管理员在系统维护视图可见）'
                    : '关闭后该 Skill 暂不参与自动匹配与快捷调用，可随时重新开启'}
                />
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="items-center justify-between border-t border-line bg-canvas px-[22px] py-3.5">
          <div>
            {isEditing && skill && (
              <Button type="button" size="sm" variant="ghost" onClick={() => void handleExport()}>
                <Download />导出 SKILL.md
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
            {tab === 'import' && !isEditing ? (
              <Button type="button" disabled={saving || !markdown.trim()} onClick={() => void submitImport()}>
                {saving ? '正在导入…' : '确认导入'}
              </Button>
            ) : (
              <Button type="button" disabled={saving} onClick={() => void submitForm()}>
                {saving ? '正在保存…' : isEditing ? '保存更改' : '创建 Skill'}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
