import http from '@/lib/http'
import { readVideoImport, type ImportEvent } from '@/lib/videoImportProgress'

export async function postVideoStream<T>(path: string, payload: unknown, report: (e: ImportEvent) => void, timeout: number, signal?: AbortSignal) {
  const stream = await http.post<unknown, ReadableStream<Uint8Array>>(path, payload, {
    signal, timeout, inlineErrors: true, adapter: 'fetch', responseType: 'stream',
    headers: { Accept: 'application/x-ndjson' },
    // Keep auth expiry in the shared interceptor. Other errors have a terminal JSON envelope.
    validateStatus: status => status !== 401,
  })
  return readVideoImport<T>(stream, report)
}
