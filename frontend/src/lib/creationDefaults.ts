import { useAuthStore } from '@/stores/auth'
import { useEngineStore } from '@/stores/engine'
import type { StudioPrefs } from '@/stores/studio'
import http from './http'
import {
  findModel,
  isDubbingModel,
  isGenerationVideoModel,
  isLipsyncModel,
  isSpeechModel,
  isVoiceCloneModel,
  isVoiceDesignModel,
  pickDefaultAgentModel,
  type ModelOption,
  type Modality,
} from './models'
import { imageCaps, imageSizeOptions, videoCaps } from './modelCaps'
import type { OpSpec, ParamSpec } from './opNodes'
import type { ViralModesConfig } from './viralModes'

export const roles = {
  image: '图像生成',
  video: '视频生成',
  text: '文本生成',
  vision: '视觉理解',
  agent: '设计助手',
  speech: '语音合成',
  lipsync: '口型同步',
  voice_clone: '音色克隆',
  voice_design: '人设捏音色',
  dubbing: '音视频配音',
}
export type Role = keyof typeof roles
export type Value = string | number | boolean
export type Defaults = {
  models: Partial<Record<Role, string>>
  nodes: Record<string, Record<string, Value>>
  viral_modes?: ViralModesConfig
  revision: number
}
export type Settings = { personal: Defaults; platform: Defaults }
export const emptyDefaults = (): Defaults => ({ models: {}, nodes: {}, revision: 0 })

export function roleModalities(role: Role): Modality[] {
  if (role === 'agent') return ['text']
  if (role === 'vision') return ['vision', 'text']
  if (role === 'speech' || role === 'voice_clone' || role === 'voice_design') return ['audio']
  if (role === 'lipsync') return ['video']
  if (role === 'dubbing') return ['audio', 'video']
  return [role]
}

export function supports(m: ModelOption, role: Role) {
  if (role === 'agent') return m.modality === 'text' && m.tools
  if (role === 'vision') return m.modality === 'vision' || (m.modality === 'text' && m.vision)
  if (role === 'video') return isGenerationVideoModel(m)
  if (role === 'speech') return isSpeechModel(m)
  if (role === 'lipsync') return isLipsyncModel(m)
  if (role === 'voice_clone') return isVoiceCloneModel(m)
  if (role === 'voice_design') return isVoiceDesignModel(m)
  if (role === 'dubbing') return isDubbingModel(m)
  return m.modality === role
}

export function effectiveRoleModel(
  role: Role,
  models: ModelOption[],
  defaults: Record<string, string>,
  personal?: Defaults,
  platform?: Defaults,
  explicit?: string,
) {
  const list = models.filter((m) => supports(m, role))
  const configured = defaults[role]
  const engine = configured && !['auto', 'default', role + '/default'].includes(configured)
    ? findModel(list, configured)
    : role === 'agent'
      ? findModel(list, pickDefaultAgentModel(list))
      : list.find((m) => m.isDefault)
        ?? (['speech', 'lipsync', 'voice_clone', 'voice_design', 'dubbing'].includes(role) ? list[0] : undefined)
  return findModel(list, explicit)
    ?? findModel(list, personal?.models[role])
    ?? findModel(list, platform?.models[role])
    ?? engine
}

export async function saveDefaults(scope: keyof Settings, draft: Defaults) {
  const { user, token } = useAuthStore.getState()
  if (localStorage.getItem('creator.token') !== token) throw new Error('账号已切换，请刷新页面')
  if (!user?.creation_defaults) throw new Error('无法读取账号配置，请刷新页面')
  const path = scope === 'platform' ? '/admin/creation-defaults' : '/me/creation-defaults'
  const saved = await http.put<Defaults, Defaults>(path, draft).catch((e) => {
    throw new Error(
      e.message === 'defaults_changed' ? '设置已在其他窗口更改，请刷新后重新编辑' : '无法保存，请检查模型和参数范围',
    )
  })
  const current = useAuthStore.getState()
  if (token !== current.token || !current.user) throw new Error('账号已切换')
  useAuthStore.setState({ user: { ...current.user, creation_defaults: { ...user.creation_defaults, [scope]: saved } } })
  return saved
}

export function modelPreferences(settings?: Settings | null, catalog?: ModelOption[]): Partial<StudioPrefs> {
  const m = { ...settings?.platform.models, ...settings?.personal.models }
  if (catalog?.length) {
    for (const role of Object.keys(m) as Role[]) {
      const eligible = catalog.filter((model) => supports(model, role))
      m[role] = (findModel(eligible, m[role]) ?? findModel(eligible, settings?.platform.models[role]))?.code
    }
  }
  return {
    imageModels: m.image ? [m.image] : [],
    videoModels: m.video ? [m.video] : [],
    textModel: m.text || '',
    visionModel: m.vision || '',
    agentModel: m.agent || '',
  }
}

export function allowedOptions(p: ParamSpec, model?: ModelOption) {
  if (!model) return
  if (p.dyn === 'image_aspect') return imageCaps(model).aspects
  if (p.dyn === 'image_res') return imageSizeOptions(model)
  if (p.dyn === 'video_res') return videoCaps(model).resolutions
}

export function resolveNode(
  spec: OpSpec,
  settings?: Settings | null,
  models?: ModelOption[],
  session?: Partial<Record<Modality, string | undefined>>,
) {
  const { personal, platform } = settings ?? {}
  const node = personal?.nodes[spec.tool]
  const base = platform?.nodes[spec.tool]
  const args: Record<string, Value> = { ...base, ...node }
  for (const field of spec.params) {
    if (field.type !== 'model') continue
    const role = field.modality
    const candidates = [node?.[field.key], personal?.models[role], base?.[field.key], platform?.models[role]]
    const eligible = models?.filter((m) => supports(m, role))
    const resolve = (code?: Value) => {
      if (typeof code !== 'string' || !code) return
      return models?.length ? findModel(eligible ?? [], code)?.code : code
    }
    const inherited = resolve(personal?.models[role]) || resolve(platform?.models[role])
    const current = resolve(session?.[role])
    if (current && current !== inherited) candidates.unshift(current)
    const code = candidates.map(resolve).find(Boolean)
    delete args[field.key]
    if (code) args[field.key] = code
    if (field.key !== 'model') continue
    const model = models?.find((m) => m.code === code || (!code && supports(m, role) && m.isDefault))
    for (const p of spec.params) {
      const opts = allowedOptions(p, model)
      const value = args[p.key] ?? (p.dyn === 'image_res' ? spec.defaults[p.key] : undefined)
      if (opts?.length && value != null && value !== 'auto' && !opts.includes(String(value))) {
        args[p.key] = p.dyn === 'image_res' && opts.includes('2K') ? '2K' : opts[0]
      }
    }
  }
  return args
}

export function nodeDefaults(spec: OpSpec, prefs: StudioPrefs) {
  return resolveNode(spec, useAuthStore.getState().user?.creation_defaults, useEngineStore.getState().models, {
    image: prefs.imageModels[0],
    video: prefs.videoModels[0],
    text: prefs.textModel,
    vision: prefs.visionModel,
  })
}
