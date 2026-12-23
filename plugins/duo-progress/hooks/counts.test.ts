import { expect, test } from 'claude-code/testing'
import { statusSvg } from './register'

test('status: each provider mark counts its agents at work', () => {
  const mk = (id: string, type: string, status = 'running') => ({ id, type, description: id, model: 'claude-sonnet-5-5', status, startedAt: 0, lastAt: 0, contextTokens: 0, contextMax: 1, tokens: 0, costUsd: 0, steps: 0, round: 1 }) as never
  const NOW = 1_000_000_000_000
  const iso = (ms: number) => new Date(NOW + ms).toISOString()
  const lim = [{ kind: 'five_hour', percentUsed: 38, resetsAt: iso(7_440_000) }, { kind: 'seven_day', percentUsed: 41, resetsAt: iso(360_000_000) }, { kind: 'codex', percentUsed: 54, label: 'Codex 7d', resetsAt: iso(424_800_000) }]
  const list = [mk('a', 'general-purpose'), mk('b', 'duo:duo-low'), mk('c', 'x', 'done'), mk('d', 'codex:job'), mk('g', 'gemini:session')]
  const a = statusSvg(520, list, 30_000, 'Big job', 5, lim, NOW)
  expect(a.source).toContain('<title>Claude</title>')
  expect(a.source.match(/font-weight="700"[^>]*>[0-9]+</g)?.length).toBeGreaterThanOrEqual(3)
  expect(a.source).toContain('>2</text>')
  expect(a.source).toContain('<title>Gemini</title>')
  const none = statusSvg(520, [mk('g', 'gemini:session')], 30_000, 'Big job', 1, [], NOW)
  expect(none.source).toContain('<title>Gemini</title>')
  expect(none.source).toContain('≈')
  expect(statusSvg(520, [mk('c', 'x', 'done')], 30_000, 'Big job', 1, [], NOW).source).not.toContain('<title>Claude</title>')
})

test('status: an installed CLI keeps its mark, without a number while idle', () => {
  const s = statusSvg(520, [], 0, 'Big job', 0, [], 0, '', '', null, [], ['gemini', 'opencode']).source
  expect(s).toContain('<title>Gemini</title>')
  expect(s).toContain('<title>OpenCode</title>')
  expect(s).not.toMatch(/font-weight="700"[^>]*>[0-9]+</)
})
