import type { FlowRun } from '@/api/flows'
import { compileRecipe, type ServerGraph } from '@/lib/flowGraph'
import type { Recipe, RecipeNode } from '@/lib/recipes'

/**
 * Wrap a canvas recipe in a form for batch runs. Compile a server graph per workflow, execute each image
 * and allow individual results to reopen for node edits.
 */

export type LockTarget = 'hair' | 'outfit' | 'hair_outfit'
export type SwapMode = 'faithful' | 'studio' | 'wig'
export type Backdrop = 'seamless' | 'keep' | 'custom'

export interface SetSwapForm {
  talentId: string
  lock: LockTarget
  /**
   * Lock original accessory pixels for glasses, earrings, necklaces and hair ornaments. Otherwise the new
   * person determines which accessories appear.
   */
  accessories: boolean
  mode: SwapMode
  /** Shared outfit description when locking only the hair. */
  wardrobe: string
  background: Backdrop
  backgroundText: string
  threshold: number
  screen: 'green' | 'blue'
  model?: string
}

export const DEFAULT_SET_SWAP: Omit<SetSwapForm, 'talentId'> = {
  lock: 'hair_outfit',
  accessories: true,
  mode: 'faithful',
  wardrobe: '',
  background: 'seamless',
  backgroundText: '',
  // Visual scoring was conservative in tests, with good images at 6.8–7.4. Use 6.5 for now and recalibrate against human reviews.
  threshold: 6.5,
  screen: 'green',
}

const KEPT: Record<LockTarget, { target: string; rest: string; wears: string; focus: string }> = {
  hair: { target: 'the hair (the wig)', rest: 'face, skin, neck, body, clothing and background', wears: 'this exact hair', focus: 'hair / wig' },
  outfit: { target: 'the clothing', rest: 'face, hair, skin, hands and background', wears: 'this exact clothing', focus: 'outfit' },
  hair_outfit: { target: 'the hair (the wig) and the clothing', rest: 'face, skin, neck, hands and background', wears: 'this exact hair and clothing', focus: 'hair / wig and outfit' },
}

const SCREEN = { green: { name: 'green', hex: '#00FF00' }, blue: { name: 'blue', hex: '#0000FF' } }

const BACKDROPS: Record<Backdrop, string> = {
  seamless: 'a seamless light-grey studio backdrop',
  keep: 'the original background, cleaned up and gently defocused',
  custom: '',
}

// Older runs only saved some controls in meta. The remaining values live
// on the same graph nodes that initially received the form fields.
export function setSwapFromRun(run: FlowRun): SetSwapForm {
  const meta = run.meta ?? {}
  const args = (ref: string) => ({
    ...run.graph.nodes.find(n => n.ref === ref)?.args,
    ...run.items[0]?.overrides?.[ref],
  })
  const mode = meta.mode === 'wig' || args('front').talent_id ? 'wig'
    : meta.mode === 'studio' || args('r1').instruction ? 'studio' : 'faithful'
  const bg = meta.background_text ?? args('r1').instruction?.match(/Background: ([\s\S]+?)\. Lighting:/)?.[1]
  const wardrobe = args('w1').template
  return {
    ...DEFAULT_SET_SWAP,
    mode,
    talentId: args(mode === 'wig' ? 'front' : 't1').talent_id || meta.talent_id || '',
    model: args(mode === 'wig' ? 'wig' : 'n1').model || undefined,
    lock: meta.lock === 'outfit' || meta.lock === 'hair' ? meta.lock : 'hair_outfit',
    accessories: meta.accessories ?? DEFAULT_SET_SWAP.accessories,
    screen: args('n3').color === 'blue' ? 'blue' : 'green',
    threshold: args('q1').threshold ?? DEFAULT_SET_SWAP.threshold,
    wardrobe: meta.wardrobe ?? (wardrobe && wardrobe !== 'the same clothing as in image 2' ? wardrobe : ''),
    background: meta.background ?? (bg === BACKDROPS.keep ? 'keep' : bg && bg !== BACKDROPS.seamless ? 'custom' : 'seamless'),
    backgroundText: bg && !Object.values(BACKDROPS).includes(bg) ? bg : '',
  }
}

/**
 * Batch talent replacement uses the same hair pixel-locking nodes as the canvas for faithful edits and
 * studio upgrades.
 */
export function setSwapRecipe(form: SetSwapForm): Recipe {
  // Use the front view as the try-on base and product photos only as wig references. Use each original photo as the base for person replacement.
  if (form.mode === 'wig') {
    return {
      id: 'app_set_model_swap',
      name: '假发试戴',
      desc: '将每张实拍图中的假发戴到模特的正面基准照上',
      inputs: [{ key: 'photo', label: '假发实拍图', kind: 'image' }],
      nodes: [
        {
          ref: 'front', name: '正面基准', tool: 'talent_pack', dx: 0, dy: 0,
          args: { talent_id: form.talentId, max_views: 1 }, links: [],
        },
        {
          ref: 'wig', name: '假发试戴', tool: 'reference_transfer', dx: 820, dy: 0,
          args: {
            aspect: 'hair', analyze: true, candidates: 1, ...(form.model ? { model: form.model } : {}),
            instruction: 'Fit only the reference wig to the target head, replacing all existing hair. '
              + 'Match the root color, highlights, parting, hairline, texture, curl pattern, density and length. '
              + 'Keep the target face, age, expression, pose, clothes, background and framing. '
              + 'Exclude the reference wearer, stand, mannequin and backdrop.',
          },
          links: [{ port: 'target', from: 'op:front' }, { port: 'reference', from: 'in:photo' }],
        },
        {
          ref: 'q1', name: '质检', tool: 'qa_check', dx: 1640, dy: 0,
          args: { product_focus: 'hair / wig', threshold: form.threshold, criteria: 'Check the wig color, parting, length, texture and natural hairline fit.' },
          links: [{ port: 'image', from: 'op:wig' }, { port: 'product', from: 'in:photo' }, { port: 'refs', from: 'op:front' }],
        },
      ],
    }
  }
  const base = KEPT[form.lock]
  const ACC = 'glasses, earrings, necklaces, hair accessories and any other accessories the person wears'
  const k = form.accessories
    ? { ...base, target: `${base.target} and the ${ACC}`, wears: `${base.wears} and the same accessories`, focus: `${base.focus} and accessories` }
    : base
  const sc = SCREEN[form.screen]
  const keepOnly = `Edit image 1 in place. Keep ONLY ${k.target} exactly as it is: same position, size, outline, colours and every detail. `
    + `Replace everything else (${k.rest}) with flat pure ${sc.name} ${sc.hex}. Do not move, resize, restyle or recolour what is kept. Same framing as image 1.`
  const clothing = form.lock === 'hair' ? ' Clothing: {2}.' : form.lock === 'outfit' ? ' Hair: the same hairstyle as in image 2.' : ''
  const fill = `Image 1 is image 2 with only ${k.target} kept in place and everything else replaced by flat ${sc.name}. `
    + 'Images 3 and later are reference photos of the new model. '
    + `Repaint ALL the ${sc.name} areas to complete the photo with a new model: {1}. The new model wears ${k.wears}.${clothing} `
    + 'Same head angle, pose, body and hand positions, framing, background and lighting as image 2. '
    + `Keep every non-${sc.name} pixel exactly where it is and unchanged. Photorealistic, natural skin texture, no text, no watermark.`
  const studio = form.mode === 'studio'
  const bg = form.background === 'custom' ? (form.backgroundText.trim() || BACKDROPS.seamless) : BACKDROPS[form.background]
  const relight = `Edit image 1: re-shoot it as a high-end studio fashion photograph. Background: ${bg}. `
    + 'Lighting: large soft key light with gentle fill and a subtle rim light; refined, natural skin finish. '
    + 'Keep the person, face, pose, framing, hair (every strand, colour, curl or twist pattern, length, volume, parting, hairline) and clothing exactly as they are — '
    + 'change only the lighting, background and photographic finish. Photorealistic, no text, no watermark.'

  const nodes: RecipeNode[] = [
    { ref: 't1', name: '模特身份包', tool: 'talent_pack', args: { talent_id: form.talentId, max_views: 3 }, dx: 0, dy: 0, links: [{ port: 'match', from: 'in:photo' }] },
    { ref: 'n1', name: (form.lock === 'outfit' ? '只留服装' : form.lock === 'hair' ? '只留头发' : '只留头发和服装') + (form.accessories ? '、配饰' : ''), tool: 'edit_image', args: { mode: 'edit', raw: true, instruction: keepOnly, ...(form.model ? { model: form.model } : {}) }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:photo' }] },
    { ref: 'n2', name: '商品遮罩', tool: 'key_mask', args: { output: 'mask' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'op:n1' }] },
    { ref: 'n3', name: '原图商品放到幕布', tool: 'place_on_screen', args: { color: form.screen }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:photo' }, { port: 'mask', from: 'op:n2' }] },
    {
      ref: 'n4', name: '补画新模特', tool: 'edit_image', args: { mode: 'edit', raw: true, instruction: fill, ...(form.model ? { model: form.model } : {}) }, dx: 0, dy: 0,
      links: [
        { port: 'image', from: 'op:n3' },
        { port: 'refs', from: 'in:photo' },
        { port: 'refs', from: 'op:t1' },
        { port: 'prompt_in', from: 'op:t1' },
        ...(form.lock === 'hair' ? [{ port: 'prompt_in', from: 'op:w1' }] : []),
      ],
    },
    { ref: 'n5', name: '收缩羽化遮罩', tool: 'mask_adjust', args: { grow: -10, feather: 8, threshold: 0, invert: false }, dx: 0, dy: 0, links: [{ port: 'image', from: 'op:n2' }] },
    {
      ref: 'n6', name: '贴回原图商品', tool: 'composite', args: { opacity: 100, align_min: 0.6, size: 'overlay' }, dx: 0, dy: 0,
      links: [{ port: 'base', from: 'op:n4' }, { port: 'overlay', from: 'in:photo' }, { port: 'mask', from: 'op:n5' }],
    },
  ]
  if (form.lock === 'hair') {
    nodes.push({ ref: 'w1', name: '服装', tool: 'prompt_template', args: { template: form.wardrobe.trim() || 'the same clothing as in image 2' }, dx: 0, dy: 0, links: [] })
  }
  if (studio) {
    nodes.push(
      { ref: 'r1', name: '棚拍重光', tool: 'edit_image', args: { mode: 'edit', raw: true, instruction: relight, ...(form.model ? { model: form.model } : {}) }, dx: 0, dy: 0, links: [{ port: 'image', from: 'op:n6' }] },
      {
        ref: 'a1', name: '发型对齐校验', tool: 'composite', args: { check_only: true, align_min: 0.55 }, dx: 0, dy: 0,
        links: [{ port: 'base', from: 'op:r1' }, { port: 'overlay', from: 'op:n6' }, { port: 'mask', from: 'op:n5' }],
      },
    )
  }
  nodes.push({
    ref: 'q1', name: '质量检测', tool: 'qa_check', args: { product_focus: k.focus, threshold: form.threshold }, dx: 0, dy: 0,
    links: [{ port: 'image', from: studio ? 'op:a1' : 'op:n6' }, { port: 'product', from: 'in:photo' }, { port: 'refs', from: 'op:t1' }],
  })
  return {
    id: 'app_set_model_swap',
    name: '组图换模特',
    desc: '一组实拍图换成模特库里的同一位模特',
    inputs: [{ key: 'photo', label: '实拍组图', kind: 'image' }],
    nodes,
  }
}

export function compileSetSwap(form: SetSwapForm, defaultModel?: (m: 'image' | 'video' | 'text' | 'vision') => string | undefined): ServerGraph {
  const studio = form.mode === 'studio'
  const wig = form.mode === 'wig'
  return compileRecipe(setSwapRecipe(form), {
    fanout: ['photo'],
    outputs: { final: wig ? 'node:wig' : studio ? 'node:a1' : 'node:n6', qa: 'node:q1' },
    defaultModel,
    extra: {
      q1: { picks: { refs: 'images' }, gate: { rerun_from: wig ? 'wig' : 'n4', max: 1 } },
      ...(!wig ? {
        n4: { picks: { refs: 'images' } },
        n6: { retry: { from: 'n4', max: 1 } },
      } : {}),
      ...(studio ? { a1: { retry: { from: 'r1', max: 1 } } } : {}),
    },
  })
}

/** Descriptions for the results page keyed by node ref. */
export const SET_SWAP_STEPS: Record<string, string> = {
  front: '读取模特的正面基准照',
  wig: '将实拍假发戴到模特的正面基准照上',
  t1: '按这张照片的头部角度，从模特库挑正面基准和最接近的视图',
  n1: '让模型只保留商品，其余换成纯色幕布',
  n2: '把幕布抠掉，得到商品遮罩',
  n3: '把原图的商品像素放到幕布上（确定性，像素完全对齐）',
  n4: '只补画幕布区域：新模特的脸、皮肤，以及原背景',
  n5: '遮罩向内收缩并羽化，交界处交给生成结果',
  n6: '把原图商品像素贴回，对不上就从补画重来一次',
  r1: '重做光影和背景，要求发型、服装、姿势不变',
  a1: '客观校验：重光后发型轮廓要和锁定结果对齐',
  q1: '视觉模型打分：身份一致、商品保真、真实感',
}

export interface AppDef {
  id: string
  title: string
  desc: string
  path: string
}

export const APPS: AppDef[] = [
  { id: 'set-model-swap', title: '组图换模特', desc: '一组实拍商品图，换成模特库里的同一位模特；商品像素锁定或棚拍升级，逐张质检', path: '/apps/set-model-swap/run' },
  { id: 'viral-video', title: 'TikTok 带货视频爆款复刻', desc: '按参考视频的风格拍摄，用自己的商品、模特、场景和服装，逐镜调整动作与口播。', path: '/apps/viral-video' },
]
