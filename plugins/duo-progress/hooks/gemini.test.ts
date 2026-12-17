import { expect, test } from 'claude-code/testing'

import { GEMINI_TYPE, geminiRun } from './gemini'
import { COSTUMES } from './register'

const HEAD = [
  JSON.stringify({ sessionId: 's1', startTime: '2026-12-17T10:00:00.000Z', kind: 'main' }),
  JSON.stringify({ id: 'a', type: 'info', content: 'x' }),
  JSON.stringify({ id: 'b', type: 'user', content: [{ text: '<task> Review **the** plan' }] }),
].join('\n')
const TAIL = [
  '{"cut',
  JSON.stringify({ type: 'gemini', model: 'gemini-3-flash-preview', content: '', tokens: { total: 1000, cached: 900, output: 10 }, timestamp: '2026-12-17T10:01:05.000Z', toolCalls: [{ name: 'read_file', args: { path: '/a' }, status: 'success' }, { name: 'shell', args: 'ls', status: 'error' }] }),
  JSON.stringify({ type: 'gemini', model: 'gemini-3-flash-preview', content: 'Looks **fine**.', tokens: { total: 2000, cached: 1800, output: 40 } }),
  JSON.stringify({ $set: { lastUpdated: 'x' } }),
].join('\n')

test('gemini: a session becomes a card; recent writes mean it is working', () => {
  const t = Date.parse('2026-12-17T10:02:00Z')
  const live = geminiRun(HEAD, TAIL, t - 5000, t)!
  expect([live.type, live.status, live.description, live.model, live.startedAt]).toEqual([GEMINI_TYPE, 'running', 'Review the plan', 'gemini-3-flash-preview', Date.parse('2026-12-17T10:00:00Z')])
  expect(live.codex).toMatchObject({ tool: 'gemini', isLast: true, commands: 2, failed: 1, tokens: 2000, cachedTokens: 1800, outputTokens: 40, note: 'Looks fine.' })
  expect(live.codex?.recent).toEqual(['+1:05 read_file path:/a', '+1:05 ✗ shell ls'])
  const done = geminiRun(HEAD, TAIL, t - 600_000, t)!
  expect([done.status, done.endedAt, done.codex?.answer, done.codex?.note]).toEqual(['done', t - 600_000, 'Looks fine.', undefined])
})

test('gemini: a session resumed later counts from the panel\'s start', () => {
  const since = Date.parse('2026-12-17T10:00:30Z')
  const run = geminiRun(HEAD.replace('2026-12-17T10:00:00', '2026-05-01T10:00:00'), TAIL, since + 1000, since + 2000, since)!
  expect(run.startedAt).toBe(since)
  expect(run.codex?.recent[0]).toBe('+0:35 read_file path:/a')
})

test('gemini: nothing to draw without a header, or for a sub-session', () => {
  expect(geminiRun('', TAIL, 1, 2)).toBeNull()
  expect(geminiRun(JSON.stringify({ sessionId: 's', kind: 'subagent' }), '', 1, 2)).toBeNull()
})

test('gemini: every Codex icon has a Gemini twin', () => {
  for (const look of ['codex', 'codex-review', 'codex-check', 'codex-fix', 'codex-write', 'codex-search', 'codex-ship']) expect(typeof COSTUMES[look.replace('codex', 'gemini')]).toBe('function')
})

test('gemini: the panel lists sessions written since it started and draws them', async ($, on) => {
  const NOW = Date.parse('2026-12-17T10:02:00Z')
  const asked: string[] = []
  let clock = NOW - 60_000
  on('clock.now', () => ({ value: clock }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.usage', () => ({ value: { rateLimits: [] } }) as never)
  on('session.id', () => ({ value: 's1' }))
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/h' : undefined }))
  on('fs.list', (_$, e) => ({ value: e.path === '/h/.gemini/tmp' ? [{ name: 'dev', kind: 'dir', size: 0, mtimeMs: 0 }] : e.path === '/h/.gemini/tmp/dev/chats' ? [{ name: 'new.jsonl', kind: 'file', size: 1, mtimeMs: NOW - 5000 }, { name: 'old.jsonl', kind: 'file', size: 1, mtimeMs: NOW - 86_400_000 }] : [] }) as never)
  on('process.run', (_$, e) => {
    asked.push(`${e.argv[0]} ${e.argv.at(-1)}`)
    return { value: { exitCode: 0, stdout: e.argv[0] === 'tail' ? TAIL : e.argv[0] === 'head' ? HEAD.split('\n')[0] : HEAD.split('\n')[2], stderr: '' } } as never
  })
  // the first refresh sets the panel's start; a later one lists the sessions written after it
  await $.command.run({ command: 'agents-info', args: 'open' } as never)
  clock = NOW
  await $.command.run({ command: 'agents-info', args: 'open' } as never)
  const ui = await $.ui.mount({ plugin: 'duo-progress', surface: 'desktop', component: 'Pane', requestId: 'duo-agents', props: { title: 'Agents', isFocused: false, bodyColumns: 80, bodyRows: 40 } })
  const src = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.source)).find(x => x.includes('class="tile"')) ?? ''
  expect(src).toContain('Review the plan')
  expect(src).toContain('class="c-gemini')
  expect(asked.some(a => a.includes('new.jsonl'))).toBe(true)
  expect(asked.some(a => a.includes('old.jsonl'))).toBe(false)
})
