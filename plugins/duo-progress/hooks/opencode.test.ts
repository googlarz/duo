import { expect, test } from 'claude-code/testing'
import { opencodeQuery, opencodeRuns } from './opencode'
import { statusSvg } from './register'

const NOW = 1_800_000_000_000
const row = (o: object) => ({ id: 's', title: 'Fix the build', model: '{"providerID":"x","modelID":"qwen"}', tokens_input: 10, tokens_output: 5, tokens_reasoning: 0, tokens_cache_read: 0, time_created: NOW - 60_000, time_updated: NOW - 1000, time_busy: null, time_idle: null, ...o })
const runs = (o: object) => opencodeRuns(JSON.stringify([row(o)]), NOW)

test('opencode: busy, idle and quiet sessions', () => {
  expect(runs({})[0].status).toBe('running')
  expect(runs({ time_busy: NOW - 5000, time_updated: NOW - 200_000 })[0].status).toBe('running')
  expect(runs({ time_busy: NOW - 9000, time_idle: NOW - 1000 })[0].status).toBe('done')
  expect(runs({ time_busy: NOW - 900_000, time_updated: NOW - 700_000 })[0].status).toBe('done')
  expect(runs({})[0].model).toBe('qwen')
  expect(opencodeRuns('', NOW)).toEqual([])
  expect(opencodeRuns('Error: no such table', NOW)).toEqual([])
})

test('opencode: the query reads only the session table, with a numeric start', () => {
  expect(opencodeQuery(Number('1; drop table credential'))).toContain('time_updated >= 0 ')
  expect(opencodeQuery(5)).not.toContain('credential')
})

test('opencode: the header shows its mark and count', () => {
  const { source } = statusSvg(520, runs({}), NOW, 'Job', 1, [], NOW)
  expect(source).toContain('<title>OpenCode</title>')
  expect(source).toContain('>1</text>')
})

test('opencode: the panel reads the database read-only and draws the session card', async ($, on) => {
  let clock = NOW - 120_000
  const asked: (readonly string[])[] = []
  on('clock.now', () => ({ value: clock }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.usage', () => ({ value: { rateLimits: [] } }) as never)
  on('session.id', () => ({ value: 's1' }))
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/h' : undefined }))
  on('fs.list', (_$, e) => ({ value: e.path === '/h/.local/share/opencode' ? [{ name: 'opencode.db', kind: 'file', size: 1, mtimeMs: NOW }] : [] }) as never)
  on('process.run', (_$, e) => {
    asked.push(e.argv)
    return { value: { exitCode: 0, stdout: e.argv[0] === 'sqlite3' ? JSON.stringify([row({ model: '{"id":"big-pickle","providerID":"opencode"}' })]) : '', stderr: '' } } as never
  })
  await $.command.run({ command: 'agents-info', args: 'open' } as never)
  clock = NOW
  await $.command.run({ command: 'agents-info', args: 'open' } as never)
  const ui = await $.ui.mount({ plugin: 'duo-progress', surface: 'desktop', component: 'Pane', requestId: 'duo-agents', props: { title: 'Agents', isFocused: false, bodyColumns: 80, bodyRows: 40 } })
  const all = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.source)).join('')
  expect(all).toContain('Fix the build')
  expect(all).toContain('<title>OpenCode</title>')
  expect(asked.filter(a => a[0] === 'sqlite3').every(a => a[1] === '-readonly')).toBe(true)
})
