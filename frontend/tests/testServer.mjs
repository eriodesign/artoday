import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'
import { createServer } from 'vite'

// Canvas connection hooks need the same ESM router exports as the browser.
export const routerSsr = {
  noExternal: ['react-router-dom', 'react-router'],
  resolve: { conditions: ['module-sync', 'node', 'import'] },
}

// A first-party CDN for tests that cover CDN links (see src/lib/cdn.ts).
process.env.VITE_CDN_HOSTS ??= 'cdn.example.com'
process.env.VITE_REFERENCES_CDN ??= 'https://cdn.example.com/assets/creator/references/'
process.env.VITE_HELP_MEDIA_BASE ??= 'https://cdn.example.com/assets/creator/help'

// Tests need Vite's real aliases and TS transform, without opening a shared
// HMR socket or keeping filesystem watchers alive between suites.
export async function createTestServer(ssr) {
  // Each test process gets its own dependency cache: parallel test files and a
  // running dev server must never rewrite node_modules/.vite at the same time.
  const cacheDir = join(tmpdir(), `artoday-vite-test-${process.pid}`)
  after(() => rmSync(cacheDir, { recursive: true, force: true }))
  const server = await createServer({
    cacheDir,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
    ssr,
  })
  after(() => server.close())
  return server
}
