import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('AppRunView declares all React hooks before any early return (prevents white-screen hook mismatch)', () => {
  const src = readFileSync('src/views/AppRunView.tsx', 'utf8')
  const start = src.indexOf('export default function AppRunView()')
  assert.ok(start >= 0, 'AppRunView component must exist')
  const end = src.indexOf('\nfunction ItemSettings(', start)
  assert.ok(end > start, 'AppRunView body boundary must exist')
  const body = src.slice(start, end)
  const lines = body.split('\n')

  const firstEarlyReturn = lines.findIndex((line) => /^  if\s*\(/.test(line) && (/\breturn\b/.test(line) || /\breturn\b/.test(lines[lines.indexOf(line) + 1] ?? '')))
  assert.ok(firstEarlyReturn > 0, 'AppRunView should have early return guards for loading/error')

  for (let i = firstEarlyReturn + 1; i < lines.length; i++) {
    assert.ok(
      !/^  (?:const\s+.*=\s*)?use(?:State|Effect|Memo|Callback|Ref|LayoutEffect|Context|Reducer)\s*[<(]/.test(lines[i]),
      `Hook found after early return in AppRunView at relative line ${i + 1}: ${lines[i].trim()}`,
    )
  }
})
