import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { assistantIdentity, brandFor, brandMarks } = await server.ssrLoadModule('/src/lib/brandMarks.ts')

test('every registered brand has an unambiguous alias and a local SVG', async () => {
  assert.equal(new Set(brandMarks.map(([mark]) => mark)).size, brandMarks.length)
  for (const row of brandMarks) {
    const [mark] = row
    assert.match(mark, /^[a-z0-9]+$/)
    for (const name of row) assert.equal(brandFor(name)?.mark, mark, name)
    const svg = await readFile(new URL('../public/model-brands/' + mark + '.svg', import.meta.url), 'utf8')
    assert.match(svg, /<svg[^>]+viewBox=/)
    assert.doesNotMatch(svg, /<(script|foreignObject)|(?:href|src)="(?!#)|onload=/i)
  }
})

test('identifies variant spellings and versioned families without matching arbitrary substrings', () => {
  for (const [id, mark] of [
    ['Google.Antigravity', 'antigravity'], ['OpenAI_Codex_CLI', 'codex'], ['CLAUDE-DESKTOP', 'claude'],
    ['@anthropic-ai/claude-code', 'claudecode'], ['@google/gemini-cli', 'geminicli'],
    ['GitHub Copilot', 'githubcopilot'], ['VSCode', 'vscode'], ['ChatGPT', 'openai'],
    ['openai/gpt-4o', 'openai'], ['claude-opus-4.5', 'claude'], ['Gemini 3 Pro', 'gemini'],
    ['Grok-4', 'xai'], ['Qwen3.5-Coder', 'qwen'], ['DeepSeek-V4', 'deepseek'], ['GLM-5', 'zhipu'],
    ['Kimi K2', 'kimi'], ['MiniMax-M2', 'minimax'], ['通义千问', 'qwen'], ['豆包', 'doubao'],
    ['Nano Banana 3', 'nanobanana'], ['Meta-Llama-3', 'meta'], ['Mistral Large', 'mistral'],
    ['codexample', undefined], ['my-codex-task', undefined], ['../../codex', undefined],
  ]) assert.equal(brandFor(id)?.mark, mark, id)
})

test('assistant identity prioritizes the client and keeps the assigned role separate', () => {
  assert.deepEqual(assistantIdentity({ client: 'antigravity', name: 'Antigravity · 通用协作' }),
    { mark: 'antigravity', title: 'Antigravity', detail: '通用协作' })
  assert.deepEqual(assistantIdentity({ client: 'codex', name: 'Codex · 画布联调 C15' }),
    { mark: 'codex', title: 'Codex', detail: '画布联调 C15' })
  assert.deepEqual(assistantIdentity({ client: 'cursor', name: 'Claude · 修订' }),
    { mark: 'cursor', title: 'Cursor', detail: 'Claude · 修订' })
  assert.equal(assistantIdentity({ client: 'mcp', name: 'Claude Code · 分镜' }).mark, 'claudecode')
  assert.equal(assistantIdentity({ client: 'mcp', name: '导出助手 · GPT' }).mark, undefined)
  assert.equal(assistantIdentity({ client: 'mcp', name: 'https://example.org/logo.svg' }).mark, undefined)
})
