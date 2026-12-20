// Only the download has a measurable denominator. Do not infer completion or
// model-analysis progress from the elapsed time of a third-party lookup.
export const importStages = {
  source: '读取参考视频',
  decode: '逐帧读取画面',
  detect: '识别切点与转场',
  motion: '逐镜分析动作',
  performance: '分析动作节奏与声音停顿',
  parse: '解析视频链接',
  lookup: '检查素材库缓存',
  resolve: '获取视频信息与下载地址',
  download: '下载视频',
  probe: '分析视频时长与分辨率',
  store: '保存视频文件',
  poster: '提取视频封面',
  captions: '获取公开字幕',
  register: '写入素材库',
  cached: '复用已导入的视频',
} as const

export type ImportEvent = {
  stage: keyof typeof importStages
  completed?: number
  attempt?: number
  bytes?: number
  total?: number
}

export function downloadPercent(event: ImportEvent) {
  if (event.stage !== 'download' || !event.total || event.total <= 0) return undefined
  return Math.min(100, Math.floor(100 * (event.bytes || 0) / event.total))
}

export async function readVideoImport<T>(stream: ReadableStream<Uint8Array>, report: (e: ImportEvent) => void): Promise<T> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      pending += decoder.decode(value, { stream: !done })
      const lines = pending.split('\n')
      pending = done ? '' : lines.pop()!
      for (const line of lines) {
        if (!line.trim()) continue
        const event = JSON.parse(line)
        if (event.code === 0 && (event.data?.url || Array.isArray(event.data?.shots))) return event.data
        if ('code' in event) throw new Error(event.data?.message || event.message)
        if (Object.hasOwn(importStages, event.stage)) report(event)
      }
      if (done) throw new Error('视频链接解析失败，请检查链接或改用本地上传')
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
