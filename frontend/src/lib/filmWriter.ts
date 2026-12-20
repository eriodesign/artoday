import { useBoardStore } from '@/stores/board'
import { useStudioStore } from '@/stores/studio'
import type { OpInput } from '@/types/board'
import { studioActions } from './studioActions'
import { pickedOutput } from './opNodes'

const board = useBoardStore.getState
export async function runTextNode(tool: 'generate_text' | 'analyze_image', name: string, args: Record<string, string>, inputs: OpInput[] = []) {
  const state = board()
  const id = studioActions.createOp(tool, { select: false })
  const op = state.get(id)
  if (!id || op?.kind !== 'op') throw new Error()
  state.updateElement(id, { name, inputs, args: { ...op.args, ...args } }, { history: false })
  const ok = await useStudioStore.getState().runOp(id)
  if (board().session !== state.session) return
  const node = state.get(id)
  const result = node?.kind === 'op' ? state.get(pickedOutput(node, state.get)) : null
  if (!ok || result?.kind !== 'text' || !result.text.trim()) throw new Error()
  state.saveSoon()
  return result.text.trim()
}

export async function runQaSetNode(name: string, args: Record<string, unknown>, inputs: OpInput[]) {
  const state = board()
  const id = studioActions.createOp('qa_check', { select: false })
  const op = state.get(id)
  if (!id || op?.kind !== 'op') throw new Error()
  state.updateElement(id, { name, inputs, args: { ...op.args, ...args } }, { history: false })
  const ok = await useStudioStore.getState().runOp(id)
  if (board().session !== state.session) return ''
  const node = state.get(id)
  if (!ok || node?.kind !== 'op' || !node.summary) throw new Error()
  state.saveSoon()
  return node.summary
}
