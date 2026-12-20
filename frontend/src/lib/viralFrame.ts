import type { CreateFlowRun, FlowRun } from '@/api/flows'
import type { ViralDirection } from './viralDirection'

// A library model or uploaded portrait can drift while creating the still.
// An explicit choice applies to this draft, never to a different restored run.
export function reviewViralFrame(presenter: ViralDirection['presenter'], choice?: boolean) {
  return choice ?? (presenter === 'talent' || presenter === 'image')
}

// Remove the render from the graph itself. A refresh, an automatic retry or
// opening the finished preview can never start the video job.
export function previewViralFrame(request: CreateFlowRun): CreateFlowRun {
  const { graph } = request
  if (graph.outputs?.keyframe !== 'node:keyframe' || graph.outputs.final !== 'node:video') {
    throw new Error('请先生成首帧')
  }
  return {
    ...request,
    graph: {
      ...graph, nodes: graph.nodes.filter(n => n.tool !== 'generate_video'),
      outputs: { final: 'node:keyframe', blueprint: 'node:analyze' },
    },
    meta: { ...request.meta, viral_stage: 'preview' },
  }
}

// Continue from the reviewed asset and the *saved* motion plan. Never take a
// model, prompt, reference or duration from today's unrelated editor state.
export function renderViralFrame(run: FlowRun): CreateFlowRun | undefined {
  const item = run.items?.[0]
  const frame = item?.final?.find(v => v.kind === 'image' && v.url)
  const plan = item?.steps?.find(s => s.ref === 'analyze' && s.status === 'done')
  const prompt = plan?.result?.video_prompt
  const saved = run.meta?.viral_video
  if (run.own_run === false || run.app_id !== 'viral-video' || run.status !== 'done' || run.meta?.viral_stage !== 'preview' ||
      run.graph?.outputs?.final !== 'node:keyframe' || !frame?.url || !saved?.model || saved.supports_r2v ||
      typeof prompt !== 'string' || !prompt.trim() || !Number.isInteger(saved.duration) ||
      saved.duration < 4 || saved.duration > 15) return
  return {
    app_id: run.app_id, title: run.title,
    graph: {
      version: 1,
      slots: [{ key: 'keyframe', kind: 'image', label: '原创开场首帧' }],
      nodes: [{
        ref: 'video', tool: 'generate_video', name: '复刻同款视频',
        args: {
          model: saved.model, duration: saved.duration, aspect_ratio: saved.aspect_ratio,
          resolution: saved.resolution, language: saved.language, generate_audio: true, prompt,
        },
        inputs: [{ arg: 'first_frame', from: 'slot:keyframe' }],
      }],
      outputs: { final: 'node:video' },
    },
    bindings: { keyframe: [{ kind: 'image', url: frame.url, width: frame.width, height: frame.height }] },
    meta: { viral_stage: 'render', preview_id: run.id },
  }
}
