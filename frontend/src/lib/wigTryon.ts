import type { Assets, Fields, MarketFormSpec } from './marketKit'
import type { RecipeNode } from './recipes'
import type { FlowValue } from '@/api/flows'

// A library portrait is identified by its provenance. Untagged photos
// are assigned in the same order as the three fields in the editor.
export function wigInputs(values: FlowValue[]): Assets {
  const talent = values.find(v => v.talent_id && v.view === 'front') ?? values.find(v => v.talent_id)
  const photos = values.filter(v => !v.talent_id)
  const outfit = talent ? 1 : 2
  return { primary: photos.slice(0, 1), model: talent ? [talent] : photos.slice(1, 2), aux: photos.slice(outfit, outfit + 1) }
}

export const wigDirections = ['wigSetting', 'wigPose', 'wigOutfit'] as const
export type WigDirection = typeof wigDirections[number]

// Asset keys follow the shot through reordering, copying and isolated remakes.
// A node uses role names, independent of its position in the original series.
export function wigZone(key: string, role: WigDirection) {
  return key === 'studio' && role === 'wigOutfit' ? 'aux' : role + key.replace('~', '')
}

export function wigReferenceSlots(spec: MarketFormSpec, f: Fields) {
  const scenes = Array.isArray(f.scenes) ? f.scenes.filter((k: unknown) => typeof k === 'string') : []
  return ['studio', ...scenes].flatMap((key, i) => wigDirections.flatMap(role => {
    const zone = wigZone(key, role)
    const label = spec.fields.find(field => field.n === role)!.referenceLabel!
    return zone === 'aux' ? [] : [{ zone, label, index: i + 1, max: 1, required: false }]
  }))
}

function referenceFields(key: string, zones: Record<string, unknown[]>) {
  return Object.fromEntries(wigDirections.filter(role => wigZone(key, role) !== 'aux' &&
    zones[wigZone(key, role)]?.length).map(role => [role + 'Ref', true]))
}

export const wigScene = (key: string) => key.replace(/~[2-5]$/, '')

// A suffix distinguishes independent copies without changing preset IDs on the canvas.
export function nextWigScene(scenes: string[], base: string) {
  let key = base
  for (let i = 2; scenes.includes(key); i++) key = base + '~' + i
  return key
}

function active(f: Fields, name: string, key: string) {
  return key !== 'studio' || (name !== 'sceneNotes' && (name !== 'wigOutfit' || f.wardrobe === 'custom'))
}

export function trimWigDrafts(f: Fields) {
  if (f.wardrobe !== 'reference' || !f.wigWardrobeNotes?.trim()) delete f.wigWardrobeNotes
  else f.wigWardrobeNotes = f.wigWardrobeNotes.trim()
  for (const name of [...wigDirections, 'sceneNotes']) {
    f[name] = Object.fromEntries(['studio', ...f.scenes]
      .filter(key => active(f, name, key) && f[name]?.[key]?.trim())
      .map(key => [key, f[name][key].trim()]))
  }
}

export function wigDirectionError(fields: Fields) {
  if ([...wigDirections, 'sceneNotes', 'wigWardrobeNotes'].some(name => fields[name] != null &&
    (typeof fields[name] !== 'string' || fields[name].length > 500))) return '每项描述最多 500 字'
  if (fields.wardrobe === 'custom' && !fields.wigOutfit?.trim()) return '请描述整组穿搭'
  if (fields.scenes === 'custom' && !fields.sceneNotes?.trim() && !wigDirections.some(role => fields[role]?.trim() || fields[role + 'Ref'])) return '请填写自定义场景，每个场景最多 500 字'
}

function shotFields(f: Fields, key: string): Fields {
  const fields: Fields = key === 'studio' ? { wardrobe: f.wardrobe, studioGaze: f.studioGaze }
    : { scenes: wigScene(key), sceneNotes: f.sceneNotes?.[key] ?? '' }
  for (const name of wigDirections) {
    if (active(f, name, key) && f[name]?.[key]) fields[name] = f[name][key]
  }
  if (key === 'studio' && f.wardrobe === 'reference' && f.wigWardrobeNotes) fields.wigWardrobeNotes = f.wigWardrobeNotes
  return fields
}

export function validateWig({ spec, f, assets, n }: { spec: MarketFormSpec; f: Fields; assets: Assets; n: number }) {
  const model = assets.model?.[0]
  if (assets.model?.length !== 1 || (model?.talent_id && model.view !== 'front')) {
    return { field: 'model', message: '请选择一张已确认的模特正面照' }
  }
  if (!spec.ratios.includes(f.aspectRatio)) return { field: 'aspectRatio', message: '请选择有效的画幅比例' }
  for (const field of spec.fields) {
    if (field.o && !field.o.includes(f[field.n])) return { field: field.n, message: '请检查假发与服装选项' }
  }
  const labels = spec.fields.find(x => x.n === 'scenes')!.labels!
  if (!Array.isArray(f.scenes) || !Array.isArray(spec.counts) || !spec.counts.includes(n) ||
    new Set(f.scenes).size !== n - 1 || f.scenes.some((key: string) => typeof key !== 'string' || !Object.hasOwn(labels, wigScene(key)))) {
    return { field: 'scenes', message: '最多追加 5 个镜头' }
  }
  if (typeof f.wigNotes !== 'string' || f.wigNotes.length > 500) return { field: 'wigNotes', message: '款式细节最多 500 字' }
  for (const key of ['studio', ...f.scenes]) {
    for (const role of wigDirections) {
      const zone = wigZone(key, role)
      if (zone !== 'aux' && assets[zone]?.some(v => v.kind !== 'image' || !v.url || v.talent_id)) {
        return { field: zone, message: '素材不可用，请重新选择' }
      }
    }
    const message = wigDirectionError({ ...shotFields(f, key), ...referenceFields(key, assets) })
    if (message) return { field: key === 'studio' ? 'wardrobe' : 'scenes', message }
  }
}

// Keep only the unedited part of a preset. An explicit pose must not compete
// with an old action, and a new location must not inherit the old light.
const environments: Record<string, string> = {
  cafe: 'Inside a café, cool light from the shopfront.',
  street: 'On a city pavement in open shade beside a bright shop wall.',
  home: 'At home, morning side light from a window beside a pale plaster wall.',
  work: 'At an office desk in reflected daylight.',
  park: 'Under trees on a park path with broken sunlight behind.',
  evening: 'At dinner in a dim restaurant lit by an amber table lamp.',
}
const actions: Record<string, string> = {
  cafe: 'Lean in to hear a friend beside the camera, half smiling.',
  street: 'Turn back mid-stride, the hair tips following the turn.',
  home: 'Look down at a paperback while turning a page.',
  work: 'Pause while taking notes and look up toward a colleague.',
  park: 'Smile toward a companion while walking.',
  evening: 'Catch the start of a laugh at a friend’s joke.',
}
const detailViews: Record<string, string> = {
  profile: 'Side profile showing the temple and hair outline.',
  back: 'Rear view showing the nape and complete silhouette.',
  roots: 'Close view of the part, hairline and root spacing.',
  ends: 'Close view of the tips with a body landmark for length.',
}
const expressions: Record<string, string> = {
  casual: 'A slight smile toward a friend beside the phone.',
  candid: 'About to laugh in reply to the photographer beside the lens.',
  direct: 'Meet the lens with relaxed eyes.',
}

function directedShot(f: Fields) {
  const scene = f.scenes
  const view = detailViews[scene] || 'Frame the hairstyle clearly unless a different crop is requested.'
  const setting = (f.wigSettingRef && 'Use the environment reference below.') || f.wigSetting?.trim() || environments[scene] || (scene === 'custom' ? '' : 'In a softly lit studio.')
  const moment = (f.wigPoseRef && 'Use the pose reference below.') || f.wigPose?.trim() || (scene ? actions[scene] : expressions[f.studioGaze]) ||
    'Catch a natural movement suited to this moment, with a motivated gaze if the eyes are visible.'
  return [setting, moment, view].filter(Boolean).join(' ')
}

const lifestyle = new Set(['cafe', 'street', 'home', 'work', 'park', 'evening'])

function exposure(scene?: string) {
  if (!scene) return 'Soft indirect daylight from a tall window to one side, a plain off-white studio wall behind. Keep the shadow across the far cheek. A straight camera exposure with gentle highlights and natural shifts of skin tone. No flash or extra face light.'
  if (lifestyle.has(scene)) return 'One candid photograph in available light. Rebuild the pose, gaze, shadows and reflections for this instant. Let the unlit side stay dark. No frontal fill or beauty lighting.'
  return 'One unretouched photograph. Follow the requested framing and light, showing only what falls within this view.'
}

// One stable line per rule lets the canvas change a scene without overwriting
// handwritten lines. Lead with the shot, before describing the reference photos.
export function wigRules(spec: MarketFormSpec, f: Fields): string[] {
  const entry = (name: string) => spec.fields.find(field => field.n === name)!
  const scene = f.scenes
  // Old canvas nodes need their original lines when editing handwritten prompts.
  const studio = !scene && f.studioGaze
  const casual = studio === 'casual'
  const outfit = (f.wardrobe === 'custom' || scene) ? f.wigOutfit?.trim() : ''
  const keys = wigKeys(f)
  const ref = (role: string) => keys.indexOf(role) + 1
  const clothingChange = scene ? outfit : f.wigWardrobeNotes?.trim()
  const outfitImage = scene ? ref('wigOutfit') : ref('aux_1')
  const directed = f.wigPoseRef || f.wigSettingRef || f.wigSetting?.trim() || f.wigPose?.trim() || (scene === 'custom' && (outfit || outfitImage))
  const light = casual
    ? 'Ordinary phone JPEG, standard camera, waist up with a little room above the head and below all the hair ends. One high window on the left on a cloudy day. Soft cool room light, a faint shadow on a plain off-white plaster wall. Keep the light areas below clipping. No sunlight, flash, portrait mode or extra lighting.'
    : 'Handheld at eye level, close chest-up framing with breathing room above the crown and below all the hair ends. One high window on camera left. Its light falls across the near eye and shoulder, fades over the far cheek and leaves a soft shadow on the plain warm grey wall close behind. No window pattern, flash or fill light.'
  const finish = casual
    ? 'Quiet colors. Mild phone compression, soft low-contrast detail, subdued skin reflections. No retouching, HDR, artificial grain, etched pores or lettering.'
    : 'Focus on the nearer eye. Preserve uneven skin tone and the soft transitions around the eyes and mouth. Hair casts fine shadows on skin and presses into the fabric at contact. Let distant strands and shadows lose detail. Straight out of camera, no retouching, sharpening or text.'
  return [
    directed ? directedShot(f) : scene ? entry('scenes').guidance![scene]
      : studio ? entry('studioGaze').guidance![studio]
      : 'A quiet frame of the person in image 2 between takes in a daylight studio. Handheld 50mm at eye level from a few steps back, waist up with the entire hairstyle in frame. Weight on one hip, torso turned slightly away, face almost front. An easy level gaze into the lens through relaxed lids, lips barely parted as the shoulders drop.',
    directed ? 'One candid photograph. Relight the entire wearer to match this location. Let the hair respond to gravity and motion and cast real contact shadows.'
      : studio ? light : exposure(scene),
    scene && f.sceneNotes?.trim() ? 'Shot direction takes precedence over the preset: ' + f.sceneNotes.trim() : '',
    outfitImage && (scene || clothingChange) ? (scene ? 'Retain only fitted hair and makeup from image 1. ' : '') +
      'Use image ' + outfitImage + ' exclusively for this outfit, fabric, cut and visible accessories. Ignore its person, pose, hair and setting.' +
      (clothingChange ? ' Clothing adjustments: ' + clothingChange : '')
      : outfit ? (scene ? 'Use image 1 only for the fitted hair and makeup. Discard its clothing, pose and lighting. ' : '') +
      'Use this outfit in place of all reference clothing and accessories. Match its materials and natural folds: ' + outfit
      : scene ? 'This is the same shoot as image 1. Image 1 is the sole wardrobe reference. Keep every clothing layer, sleeve length, neckline, fabric, pattern, color and neck accessory visible in this framing. Keep the fitted hairstyle and makeup. Only the drape and folds move with the body. Discard the original pose, expression, crop and lighting.'
      : casual && f.wardrobe === 'reference' ? 'Use image 3 exclusively for the clothes. Match each layer, neckline and neck accessory as worn, including any bow or scarf. No handbag or chains.'
      : entry('wardrobe').guidance![f.wardrobe],
    studio ? 'Image 2 alone identifies the wearer. Keep their proportions, complexion, age, natural asymmetry and makeup. Use the new moment for the gaze, expression, posture and light. Discard the original hair.'
      : 'Image 2 alone identifies the wearer. Preserve their natural brow shape, eyelids, eye spacing, nose, lip contour, jawline, asymmetry, complexion, age and build. Let the expression and light change.' +
        (scene ? ' Exclude the clothes from image 2.' : ' Keep the makeup exactly as subtle or pronounced as in image 2, including the natural lip finish. Replace only the hair when matching the head.'),
    casual ? 'Image 1 supplies only the wig. Match the part, hairline, density, length, color and shape of the ends. Ignore the donor’s face, makeup, clothing and background.'
      : (scene ? 'Image 3' : 'Image 1') + ' supplies only the wig. Treat everything outside the hair as cropped away, including the donor’s face, makeup, clothing and background. Match the part without mirroring, hairline, color, density and length on the body. Fit the roots to the scalp. Keep the original silhouette and tip shapes.',
    entry('texture').guidance![f.texture],
    f.wigNotes?.trim() ? 'Product specifications: ' + f.wigNotes.trim() : '',
    f.wigSettingRef ? 'Image ' + ref('wigSetting') + ' supplies only the setting, light direction and perspective. Ignore any people, clothes and hair.' +
      (f.wigSetting?.trim() ? ' Setting adjustments: ' + f.wigSetting.trim() : '') : '',
    f.wigPoseRef ? 'Image ' + ref('wigPose') + ' supplies only the body pose, head angle, hand placement and framing. Interpret mannequins and depth maps as geometry. Ignore the face, hair, clothes and background. Keep natural anatomy and a spontaneous expression.' +
      (f.wigPose?.trim() ? ' Pose adjustments: ' + f.wigPose.trim() : '') : '',
    studio ? finish
      : 'Let fine detail fall away outside the focus plane and in shadow. Leave skin unretouched, with a soft matte finish. Avoid etched textures, glossy highlights and digital sharpening. One wearer, no collage, lettering or watermark.',
  ]
}

export function wigKeys(fields: Fields, rest = false) {
  const keys = fields.scenes ? [rest ? 'anchor_1' : 'anchor', 'model_1', 'primary_1']
    : ['primary_1', 'model_1', ...(fields.wardrobe === 'reference' ? ['aux_1'] : [])]
  return [...keys, ...wigDirections.filter(role => fields[role + 'Ref'] && (fields.scenes || role !== 'wigOutfit'))]
}

export function wigFrame({ spec, f, i, rest, zones = {} }: { spec: MarketFormSpec; zones?: Record<string, string[]>; f: Fields; i: number; rest?: boolean }): Pick<RecipeNode, 'name' | 'links' | 'args'> {
  const key = i ? f.scenes[i - 1] : 'studio'
  const fields = { texture: f.texture, wigNotes: f.wigNotes, ...shotFields(f, key), ...referenceFields(key, zones) }
  const keys = wigKeys(fields, rest)
  const [base, variant] = key.split('~')
  const title = spec.fields.find(field => field.n === 'scenes')!.labels![base]
  const first = f.wigSetting?.studio || zones.wigSettingstudio?.length ? '定妆首图' : '棚拍定妆'
  return {
    name: i ? title + (variant ? ' · ' + variant : '') : first,
    links: keys.map((role, j) => {
      const extra = wigDirections.find(name => name === role)
      const slot = extra ? zones[wigZone(key, extra)][0] : role
      return { port: j ? 'refs' : 'image', from: slot === 'anchor' ? 'op:screen1' : 'in:' + slot }
    }),
    args: { mode: 'edit', raw: true, instruction: wigRules(spec, fields).filter(Boolean).join('\n'), count: 1,
      model: f.modelId, aspect_ratio: f.aspectRatio, resolution: f.resolution, market_app: spec.id,
      market_fields: fields, market_refs: keys },
  }
}
