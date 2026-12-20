import { nanoid } from 'nanoid'
import type { BoardDoc, BoardViewport } from '@/types/board'

/** 每个编辑会话独立占一行。慢请求只可删除提交时那一版，不能清掉后续编辑。 */
export interface BoardDraft {
  scope: string
  id: string
  token: string
  doc: BoardDoc
}

let connection: Promise<IDBDatabase> | undefined

function openDrafts() {
  if (!connection) {
    connection = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('creator-board-drafts', 1)
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('drafts', { keyPath: ['scope', 'id'] })
        store.createIndex('scope', 'scope')
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    void connection.catch(() => { connection = undefined })
  }
  return connection
}

async function transact(run: (store: IDBObjectStore) => void, mode: IDBTransactionMode = 'readwrite') {
  const db = await openDrafts()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('drafts', mode)
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    run(tx.objectStore('drafts'))
  })
}

export async function readDrafts(scope: string) {
  let drafts: BoardDraft[] = []
  await transact((store) => {
    const request = store.index('scope').getAll(scope)
    request.onsuccess = () => {
      drafts = request.result.filter((d) => d.doc?.schema === 'creator.board' && d.doc.version === 1 && Array.isArray(d.doc.elements))
    }
  }, 'readonly')
  return drafts.sort((a, b) => b.doc.updatedAt - a.doc.updatedAt)
}

export function removeDraft(draft: BoardDraft) {
  return transact((store) => {
    const key = [draft.scope, draft.id]
    const request = store.get(key)
    request.onsuccess = () => {
      if (request.result?.token === draft.token) store.delete(key)
    }
  })
}

export function checkpoint(scope: string, id: string, doc: BoardDoc, onError: () => void) {
  const draft: BoardDraft = { scope, id, doc, token: nanoid() }
  void transact((store) => store.put(draft)).catch(onError)
  return draft
}

// 平移和缩放不单独写云端，避免只读浏览导致另一个编辑者的版本过期。
export function readViewport(scope: string | null) {
  if (!scope) return null
  try {
    const value = JSON.parse(localStorage.getItem('creator.viewport.' + scope) ?? 'null')
    if (Number.isFinite(value?.x) && Number.isFinite(value?.y) && Number.isFinite(value?.zoom)) {
      return { x: Number(value.x), y: Number(value.y), zoom: Number(value.zoom) }
    }
  } catch { /* 浏览器可能禁用持久化存储 */ }
  return null
}

export function rememberViewport(scope: string | null, viewport: BoardViewport) {
  if (!scope) return
  try {
    localStorage.setItem('creator.viewport.' + scope, JSON.stringify(viewport))
  } catch { /* 仍可随下一次编辑同步到云端 */ }
}
