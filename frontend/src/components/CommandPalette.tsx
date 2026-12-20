import { editorAliasesFor, editorShortcuts } from '@/lib/marketEditor'
import { DisplayImage } from '@/components/ui/display-image'
import { allMediaShortcuts, discoverApps } from '@/lib/market'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Command as Cmd } from 'cmdk'
import { BookOpen, Flame, FolderOpen, Globe, Images, LayoutGrid, Moon, WandSparkles, Play, Plus, Search, UserRound } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { LOCALES } from '@/i18n'
import { useLocaleStore, useT } from '@/stores/locale'
import * as projectsApi from '@/api/projects'
import { listFlowRuns, type FlowRunSummary } from '@/api/flows'
import { useRecipeStore } from '@/stores/recipes'
import { useSkillsStore } from '@/stores/skills'
import { useTalentStore } from '@/stores/talents'
import { useThemeStore } from '@/stores/theme'
import type { Project } from '@/types/project'

/**
 * Open with Command-K or the header search field to find talent, projects, apps and recent runs or start
 * a project.
 */
export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const navigate = useNavigate()
  const t = useT()
  const setLocale = useLocaleStore((s) => s.setLocale)
  const talents = useTalentStore((s) => s.list)
  const skills = useSkillsStore((s) => s.items)
  const mine = useRecipeStore((s) => s.mine)
  const [projects, setProjects] = useState<Project[]>([])
  const [runs, setRuns] = useState<FlowRunSummary[]>([])

  useEffect(() => {
    if (!open) return
    void useTalentStore.getState().load(true)
    void useSkillsStore.getState().load(false, true)
    if (!useRecipeStore.getState().loaded) void useRecipeStore.getState().load()
    projectsApi.listProjects().then((p) => setProjects(p.slice(0, 30))).catch(() => {})
    listFlowRuns({ limit: 8 }).then((r) => setRuns(r.filter((x) => !x.app_id.startsWith('talent:')))).catch(() => {})
  }, [open])

  const go = (path: string) => { onOpenChange(false); navigate(path) }
  const item = 'flex h-9 cursor-pointer items-center gap-2.5 rounded-sm px-2.5 text-[13px] data-[selected=true]:bg-panel'
  const heading = '[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-[650] [&_[cmdk-group-heading]]:text-mute'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[14%] max-w-[560px] translate-y-0 gap-0 overflow-hidden p-0">
        <DialogTitle className="sr-only">搜索</DialogTitle>
        <DialogDescription className="sr-only">搜索模特、项目、应用和最近的运行</DialogDescription>
        <Cmd className="flex flex-col" loop>
          <div className="flex items-center gap-2 border-b border-line pl-4 pr-12">
            <Search className="size-[15px] text-mute" />
            <Cmd.Input autoFocus placeholder="搜索模特、项目、应用、媒体工具…" className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-faint" />
          </div>
          <Cmd.List className={`max-h-[420px] overflow-y-auto p-2 ${heading}`}>
            <Cmd.Empty className="py-10 text-center text-xs text-mute">没有匹配的结果</Cmd.Empty>
            <Cmd.Group heading="快速开始">
              <Cmd.Item className={item} value={`新建画布 ${t('新建画布')} new canvas`} onSelect={() => go('/new')}><Plus className="size-[15px]" />新建画布</Cmd.Item>
              <Cmd.Item className={item} value={`全部应用 ${t('全部应用')} apps`} onSelect={() => go('/apps')}><LayoutGrid className="size-[15px]" />全部应用</Cmd.Item>
              <Cmd.Item className={item} value={`TikTok 带货视频爆款复刻 ${t('TikTok 带货视频爆款复刻')} tiktok viral video clone`} onSelect={() => go('/apps/viral-video')}><Flame className="size-[15px] text-mark" />{t('TikTok 带货视频爆款复刻')}</Cmd.Item>
              <Cmd.Item className={item} value={`技能市场 ${t('技能市场')} skills`} onSelect={() => go('/skills')}><BookOpen className="size-[15px]" />技能市场</Cmd.Item>
              <Cmd.Item className={item} value={`爆款社区 ${t('爆款社区')} community remix`} onSelect={() => go('/community')}><Flame className="size-[15px]" />爆款社区</Cmd.Item>
              <Cmd.Item className={item} value={`新建模特 ${t('新建模特')} talent`} onSelect={() => go('/talents?new=1')}><UserRound className="size-[15px]" />新建模特</Cmd.Item>
              <Cmd.Item className={item} value={`切换浅色 深色 ${t('切换浅色 / 深色')} theme dark light`} onSelect={() => { useThemeStore.getState().toggle(); onOpenChange(false) }}><Moon className="size-[15px]" />切换浅色 / 深色</Cmd.Item>
            </Cmd.Group>
            <Cmd.Group heading="界面语言">
              {LOCALES.map((loc) => (
                <Cmd.Item
                  key={loc.code}
                  data-i18n-skip
                  value={`language 界面语言 语言 ${loc.code} ${loc.native} ${loc.bcp47}`}
                  className={item}
                  onSelect={() => { void setLocale(loc.code); onOpenChange(false) }}
                >
                  <Globe className="size-[15px]" />
                  <span>{loc.native}</span>
                  <span className="mono ml-auto text-[11px] text-mute">{loc.code.toUpperCase()}</span>
                </Cmd.Item>
              ))}
            </Cmd.Group>
            {skills.filter((sk) => sk.enabled && sk.global_enabled).length > 0 && (
              <Cmd.Group heading="Skill">
                {skills.filter((sk) => sk.enabled && sk.global_enabled).map((sk) => (
                  <Cmd.Item key={`sk${sk.id}`} value={`skill ${sk.name} ${sk.slug} ${sk.triggers.join(' ')}`} className={item} onSelect={() => go('/skills?skill=' + encodeURIComponent(sk.id))}>
                    <BookOpen className="size-[15px] text-mark" />
                    <span className="truncate">{sk.name}</span>
                    <code className="mono ml-auto text-[11px] text-mute">/{sk.slug}</code>
                  </Cmd.Item>
                ))}
              </Cmd.Group>
            )}
            <Cmd.Group heading="图片编辑">
              {editorShortcuts.map(({ key, title, to }) => <Cmd.Item key={key} className={item} value={['图片编辑', t('图片编辑'), title, t(title), editorAliasesFor(key)].join(' ')} onSelect={() => go(to)}>
                <Images size={15} />{title}
              </Cmd.Item>)}
            </Cmd.Group>
            <Cmd.Group heading="媒体工具">
              <Cmd.Item className={item} value={`媒体工具 ${t('媒体工具')} ${t('全部媒体工具')} tools`} onSelect={() => go('/apps/tools')}><WandSparkles size={15} />全部媒体工具</Cmd.Item>
              {allMediaShortcuts.map(a => <Cmd.Item key={a.tool} className={item} value={['媒体工具', t('媒体工具'), a.title, t(a.title), a.aliases].join(' ')} onSelect={() => go(a.to)}>{a.title}</Cmd.Item>)}
            </Cmd.Group>
            <Cmd.Group heading="应用中心">
              {discoverApps.map(a => <Cmd.Item key={a.id} className={item} value={[a.title, t(a.title), a.category, t(a.category), a.keywords].join(' ')} onSelect={() => go('/apps/' + a.id)}>{a.title}</Cmd.Item>)}
            </Cmd.Group>
            {mine.length > 0 && (
              <Cmd.Group heading="我的应用">
                {mine.map((r) => (
                  <Cmd.Item key={`m${r.id}`} value={`我的应用 ${r.name} ${r.desc}`} className={item} onSelect={() => go(`/apps/${encodeURIComponent(r.id)}`)}>
                    <LayoutGrid className="size-[15px]" />{r.name}
                  </Cmd.Item>
                ))}
              </Cmd.Group>
            )}
            {talents.length > 0 && (
              <Cmd.Group heading="模特">
                {talents.slice(0, 12).map((t) => (
                  <Cmd.Item key={`t${t.id}`} value={`模特 ${t.name} ${t.id}`} className={item} onSelect={() => go(`/talents/${t.id}`)}>
                    {t.cover_url ? <DisplayImage original={t.cover_url} displayUrl={t.cover_display_url} variant={128} alt="" className="size-6 rounded-sm object-cover object-top" /> : <UserRound className="size-[15px]" />}
                    {t.name}<span className="ml-auto text-[11px] text-mute">{t.source === 'real' ? '真人' : 'AI'}</span>
                  </Cmd.Item>
                ))}
              </Cmd.Group>
            )}
            {projects.length > 0 && (
              <Cmd.Group heading="项目">
                {projects.map((p) => (
                  <Cmd.Item key={`p${p.id}`} value={`项目 ${p.name} ${p.id}`} className={item} onSelect={() => go(`/projects/${p.id}`)}>
                    <FolderOpen className="size-[15px]" />{p.name}
                  </Cmd.Item>
                ))}
              </Cmd.Group>
            )}
            {runs.length > 0 && (
              <Cmd.Group heading="最近运行">
                {runs.map((r) => (
                  <Cmd.Item key={`r${r.id}`} value={`运行 ${r.title} ${r.id}`} className={item} onSelect={() => go(`/apps/runs/${r.id}`)}>
                    <Play className="size-[15px]" />{r.title}<span className="mono ml-auto text-mute">{r.done_count}/{r.total}</span>
                  </Cmd.Item>
                ))}
              </Cmd.Group>
            )}
          </Cmd.List>
        </Cmd>
      </DialogContent>
    </Dialog>
  )
}
