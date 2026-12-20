// From backend, run `go run ./cmd/viral-compare source.mp4 result.mp4`.
// The report and player share the full_track.quiet intervals and settled credits.
import { scenes } from './modelReviewData'

function stats(scene: keyof typeof scenes, key: string) {
  const clip = scenes[scene].takes.find(v => v.key === key)!
  const { model, resolution, charged, quiet } = clip
  return { model, resolution, charged, quiet }
}

type Gap = [start: number, end: number]
export interface ModelTrial {
  model: string
  version: '首轮成片' | '逐镜控制' | '调整脚本'
  paidRetry?: boolean
  resolution: string
  charged: number
  quiet: Gap[]
  takeaway: string
  speech: string
  action: string
}

interface TrialGroup {
  id: 'solo' | 'duo'
  title: string
  duration: number
  fps: number
  reference: Gap[]
  goal: string
  guidance: string
  prompt: string
  analysisNote?: string
  renderPlan: string
  tip: string
  trials: ModelTrial[]
}

export const trialDate = '2026-12-16'

export const modelTrials: TrialGroup[] = [
  {
    id: 'solo',
    title: '单人试戴',
    duration: 34.8,
    fps: 30,
    reference: scenes.solo.reference.quiet,
    goal: '一边说话一边拨发，转头展示辫子长度，最后指向商品链接。',
    guidance: '长台词可以先试 Wan 3.0。本轮逐镜控制中，MiniMax H3 少花了 246 积分，但中途重复了台词。',
    prompt: '第一镜用自然连读的美式英语，重读 cute 时语调上扬。1.4 秒伸掌靠近镜头，5.2–5.54 秒换气，5.6 秒转头，7.6 秒指向发尾。',
    renderPlan: '单人逐镜控制时，两个模型都分 10、12、15 秒三段生成。调整脚本后，MiniMax H3 分 10、12、6、10 秒四段生成。两轮均按原片保留 34.8 秒。',
    tip: '试做单人口播时，先听一句长台词。留意句中有没有多余的停顿，再看重音能否对上手势。',
    trials: [
      {
        ...stats('solo', 'wearH'),
        version: '逐镜控制',
        takeaway: '甩发更明显，口播仍有重复',
        speech: '开场连读流畅。16.06 秒处停了 1.14 秒，接着重复 go。约 30 秒处又重复了一句。',
        action: '20.5 秒能看到后仰和甩发。24.9 秒切回近景，比原片早约 1.57 秒。',
      },
      {
        ...stats('solo', 'wearWan'),
        version: '逐镜控制',
        takeaway: '台词完整，有两处长停顿',
        speech: '长句说得清楚，没有明显重复。8.20–9.74 秒和 29.48–31 秒两次停顿都超过 1.5 秒。',
        action: '伸掌和指发尾都跟上了节奏，绞辫长度稳定。14.367 秒多切了一次近景。',
      },
      {
        ...stats('solo', 'wearFix'),
        version: '调整脚本',
        takeaway: '切镜全部对齐，口播仍需重做',
        speech: '16–20 秒重复了把头发别到耳后的台词，24–26 秒和最后两秒有听不清的词。',
        action: '四镜分别生成，手指向发尾的动作清楚。9.4、20.5、26.467 秒的切点全部吻合。',
      },
      {
        ...stats('solo', 'solo'),
        version: '首轮成片',
        paidRetry: true,
        takeaway: '口播停顿多，甩发幅度偏小',
        speech: '删掉了重复台词，句间仍有朗读感。约 17 秒处停顿近一秒。',
        action: '保留了拨发动作。20.5 秒处后仰和甩发幅度偏小，结尾切镜晚约 0.37 秒。',
      },
    ],
  },
  {
    id: 'duo',
    title: '双人对话',
    duration: 362 / 24,
    fps: 24,
    reference: scenes.duo.reference.quiet,
    goal: '两人快速问答，接发际线特写。主角转身时，配角在画外接话。',
    guidance: '展示发长可以先试 Wan 3.0。本轮逐镜控制中，它比 MiniMax H3 多花了 106 积分，转身后发长没变，但要核对开场白。',
    prompt: '从发际线特写开始计时。主角边说边摸鬓角，3.4 秒转身，配角用较高的声音从画外接话。5.1 秒主角转回镜头，笑着回应。',
    analysisNote: '4.083–5.125 秒是配角的反应镜头。第一次分析把它当成了下一镜的发际线特写，补入这一镜的中间帧后才正确区分。',
    renderPlan: '双人逐镜控制时，两个模型都分 6、10 秒两段生成。调整脚本后，Wan 3.0 Prime 和 Seedance 2.5 使用同一份新台词，分 6、8、4 秒三段生成。两轮均按原片保留 15.083 秒。',
    tip: '试做对话时，优先检查换人说话的瞬间。写明谁开口、谁入镜，以及画外的人何时接话。',
    trials: [
      {
        ...stats('duo', 'chatH'),
        version: '逐镜控制',
        takeaway: '转身到位，结尾换了发型',
        speech: '开场问句有惊讶感。3.64–4.30 秒停了 0.66 秒才追问，接话比原片慢。',
        action: '展示背面时配角留在画外。约 11.6 秒，齐肩绞辫变成及腰长卷发，这段不能直接用来展示商品。',
      },
      {
        ...stats('duo', 'chatWan'),
        version: '逐镜控制',
        takeaway: '发型稳定，开场沿用了原片台词',
        speech: '开场问句沿用了原片，没用新台词。4.26–5.08 秒停了 0.82 秒，下一句起音偏短。',
        action: '第一次切镜比原片早约 0.33 秒。转身时保留了齐肩绞辫，配角在画外接话。',
      },
      {
        ...stats('duo', 'chatPrime'),
        version: '调整脚本',
        takeaway: '开场问答自然，字幕写错了商品',
        speech: '第一句带着惊喜，接话快。11.10–12.02 秒停了 0.92 秒，最后一句说得偏急。',
        action: '5.125 秒切到发际线，转身后辫子长度一致。开头字幕误把绞辫写成了 DEEP WAVE WIG。',
      },
      {
        ...stats('duo', 'chatSeed'),
        version: '调整脚本',
        takeaway: '手势和转身接近原片，台词偏离改稿',
        speech: '追问语气偏夸张，开场和画外接话沿用了原片台词。12 秒处配乐变了，最后一个词没听全。',
        action: '5.125 秒切入特写，指向发际线和转身的时机都接近原片。前 3.45 秒保留了错误字幕 DEEP WAVE WIG。',
      },
      {
        ...stats('duo', 'clinic'),
        version: '首轮成片',
        takeaway: '接话紧凑，配角意外入镜',
        speech: '两人接话紧凑，追问时语调上扬。口音和原片有差异。',
        action: '5.125 秒切到发际线特写，时间与原片吻合。8–10 秒应在画外的配角出现在左侧。',
      },
    ],
  },
]
