import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// Ship the same local stdio server as a single download, separate from browser code.
const root = fileURLToPath(new URL('../../mcp/', import.meta.url))
if (!existsSync(new URL('../../mcp/node_modules/@modelcontextprotocol/sdk/package.json', import.meta.url))) {
  execFileSync(process.execPath, [process.env.npm_execpath, 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: root, stdio: 'inherit',
  })
}
const outfile = fileURLToPath(new URL('../public/mcp/artoday-canvas.mjs', import.meta.url))
await build({
  absWorkingDir: root,
  entryPoints: ['server.mjs'],
  outfile,
  bundle: true, platform: 'node', target: 'node22', format: 'esm',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  define: { 'process.env.WS_NO_BUFFER_UTIL': 'true', 'process.env.WS_NO_UTF_8_VALIDATE': 'true' },
  minify: true, legalComments: 'eof',
})
writeFileSync(outfile + '.sha256', createHash('sha256').update(readFileSync(outfile)).digest('hex') + '\n')
