import { expect, test } from 'claude-code/testing'

import { CODEX_TYPE, codexJobs, codexLimits, codexLog, codexRun, codexThread, isForwarded } from './codex'
import { COSTUMES, codexCostume, detailLines, statusSvg } from './register'

const job = (o: object) => ({ id: 'j1', sessionId: 's1', status: 'running', phase: 'verifying', summary: 'Gate the\n commit', kind: 'task', pid: 42, startedAt: '2026-12-16T10:00:00Z', updatedAt: '2026-12-16T10:05:00Z', ...o })
const file = (...jobs: object[]) => JSON.stringify({ version: 1, jobs })

test('codex: only this session\'s jobs; a damaged file holds none', () => {
  expect(codexJobs(file(job({}), job({ id: 'j2', sessionId: 'other' })), 's1').map(j => j.id)).toEqual(['j1'])
  for (const raw of ['', '{', 'null', '{"jobs":1}', '{"jobs":[null]}']) expect(codexJobs(raw, 's1')).toEqual([])
})

test('codex: status, phase and times become a card; a dead process or a cancel is stopped, a failure says why', () => {
  const live = codexRun(job({}), false)
  expect([live.type, live.status, live.action, live.description, live.model, live.endedAt]).toEqual([CODEX_TYPE, 'running', 'verifying', 'Gate the commit', 'Codex', undefined])
  const gone = codexRun(job({}), true) as ReturnType<typeof codexRun> & { stopped?: boolean }
  expect([gone.status, gone.stopped, gone.endedAt]).toEqual(['failed', true, Date.parse('2026-12-16T10:05:00Z')])
  expect(codexRun(job({ status: 'completed', completedAt: '2026-12-16T10:06:00Z', kind: 'review' }), false)).toMatchObject({ status: 'done', model: 'Codex review', endedAt: Date.parse('2026-12-16T10:06:00Z') })
  expect(codexRun(job({ status: 'cancelled' }), false)).toMatchObject({ status: 'failed', stopped: true })
  expect(codexRun(job({ status: 'failed', errorMessage: 'no auth' }), false)).toMatchObject({ status: 'failed', result: 'no auth' })
})

test('codex: the icon follows the job, and every icon exists', () => {
  const cases: [string, string, string][] = [
    ['Gate 4009 final commit', 'Codex', 'codex-check'],
    ['Hostile checks on 4013', 'Codex', 'codex-check'],
    ['Review PR 4165', 'Codex', 'codex-review'],
    ['anything', 'Codex review', 'codex-review'],
    ['Fix the index bug', 'Codex', 'codex-fix'],
    ['Write the docs', 'Codex', 'codex-write'],
    ['Investigate the gap', 'Codex', 'codex-search'],
    ['Deploy the site', 'Codex', 'codex-ship'],
    ['Something else', 'Codex', 'codex'],
  ]
  for (const [title, model, look] of cases) {
    expect([title, codexCostume(title, model)]).toEqual([title, look])
    expect(typeof COSTUMES[look]).toBe('function')
  }
})

test('codex: the card is named by the brief without its tags, a fresh log keeps it from looking stalled', () => {
  const running = codexRun(job({ summary: '<task> cut', request: { prompt: '<task>\nVerify the `merge`', effort: 'high' } }), false, Date.parse('2026-12-16T10:20:00Z'))
  expect([running.description, running.effort, running.lastAt]).toEqual(['Verify the merge', 'high', Date.parse('2026-12-16T10:20:00Z')])
  const done = codexRun(job({ status: 'completed', summary: '**FAIL.** See [report](/tmp/r.md)', request: { prompt: '<task>Verify the merge</task>' } }), false)
  expect([done.description, done.codex?.answer]).toEqual(['Verify the merge', 'FAIL. See report'])
  expect(codexCostume('Independent verification of two commits', 'Codex')).toBe('codex-check')
})

test('codex: a finished forwarder is hidden only when its job has a card', () => {
  const jobs = [codexRun(job({}), false)]
  const at = Date.parse('2026-12-16T10:00:00Z')
  const agent = (o: object) => ({ ...jobs[0]!, id: 'f', type: 'codex:codex-rescue', status: 'done' as const, startedAt: at - 3000, endedAt: at + 5000, ...o })
  expect(isForwarded(agent({}), jobs)).toBe(true)
  for (const o of [{ status: 'running' }, { status: 'failed' }, { type: 'duo:duo-low' }, { startedAt: at + 60_000, endedAt: at + 70_000 }]) expect([o, isForwarded(agent(o), jobs)]).toEqual([o, false])
  expect(isForwarded(agent({}), [])).toBe(false)
})

const LOG = [
  '[2026-12-16T10:00:01.000Z] Starting Codex Task.',
  "[2026-12-16T10:01:05.000Z] Running command: /bin/zsh -lc 's=/tmp/x git log -1'",
  "[2026-12-16T10:01:06.000Z] Command failed: /bin/zsh -lc 's=/tmp/x git log -1' (exit 1)",
  '[2026-12-16T10:02:00.000Z] Assistant message',
  'Checking the **merge** now.',
  '[2026-12-16T10:03:00.000Z] Calling codex_apps/github.fetch.',
].join('\n')
const ROLLOUT = [
  JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.2-sol', effort: 'high' } }),
  '{"cut line "token_count"',
  JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 1000000, cached_input_tokens: 900000, output_tokens: 4000 }, last_token_usage: { total_tokens: 95000 }, model_context_window: 475000 } } }),
].join('\n')

test('codex: Details say the model, effort, tokens, commands and the latest note', () => {
  const log = codexLog(LOG, Date.parse('2026-12-16T10:00:00Z'))
  expect(codexLog(`[2026-12-16T10:00:05.000Z] Running command: /bin/zsh -lc 's=/tmp/x w="$s/a b"; tail -3 "$w"'`, Date.parse('2026-12-16T10:00:00Z')).recent).toEqual(['+0:05 $ tail -3 "$w"'])
  expect(log).toEqual({ commands: 1, failed: 1, recent: ['+1:05 $ git log -1', '+1:06 ✗ git log -1', '+3:00 github.fetch'], note: 'Checking the merge now.' })
  const a = codexRun(job({ request: { prompt: 'Verify it', effort: 'low', write: false } }), false, 0, log, codexThread(ROLLOUT))
  expect([a.model, a.effort, a.tokens]).toEqual(['gpt-6.2-sol', 'high', 0])
  const lines = detailLines(a, Date.parse('2026-12-16T10:07:00Z')).join('\n')
  for (const part of ['gpt-6.2-sol · high', 'read-only', 'Verify it', '1.0M (90% cached)', 'ctx 20%', 'Commands: 1 · 1', '$ git log -1', 'Latest note: Checking']) expect(lines).toContain(part)
})

test('codex: the account\'s usage windows are drawn beside ours, without duo\'s cap mark', () => {
  const line = (rate_limits: object) => JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits } })
  const found = codexLimits([line({ primary: { used_percent: 10, window_minutes: 10080 } }), line({ primary: { used_percent: 90, window_minutes: 10080, resets_at: 1797940016 }, secondary: null }), '{"rate_limits" cut'].join('\n'))
  expect(found).toEqual([{ kind: 'codex_primary', label: 'Codex 7d', percentUsed: 90, resetsAt: new Date(1797940016000).toISOString() }])
  expect(codexLimits('nothing')).toEqual([])
  const src = statusSvg(800, [], 0, 'T', 0, [{ kind: 'seven_day', percentUsed: 33 }, ...found], Date.parse('2026-12-16T10:00:00Z')).source
  for (const part of ['>7d<', '>90%<']) expect(src).toContain(part)
  // Codex's window is named by the time left to its reset, in days when it is far, not by its length
  expect(src).toContain('<title>Codex</title>')
  expect(src).toContain('>6d 1h<')
  expect(src).not.toContain('>Codex 7d<')
  expect(src).not.toContain('rx="7"')
})

const pane = { title: 'Agents', isFocused: false, bodyColumns: 80, bodyRows: 40 }

test('codex: the panel reads the jobs from disk and draws them with their own icon', async ($, on) => {
  const killed: string[] = []
  on('clock.now', () => ({ value: Date.parse('2026-12-16T10:07:00Z') }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.usage', () => ({ value: { rateLimits: [] } }) as never)
  on('session.id', () => ({ value: 's1' }))
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/h' : undefined }))
  on('fs.list', (_$, e) => ({ value: (e.path.endsWith('/data') ? ['codex-openai-codex', 'duo-duo'] : ['ws-1']).map(name => ({ name, kind: 'dir', size: 0, mtimeMs: 0 })) }) as never)
  on('fs.read', (_$, e) => ({ value: e.path.startsWith('/h/.claude/plugins/data/codex-openai-codex/') ? file(job({}), job({ id: 'j2', pid: 43, summary: 'Old review' }), job({ id: 'j3', pid: 44, summary: 'Dead one' })) : '' }) as never)
  on('process.run', (_$, e) => {
    killed.push(e.argv.join(' '))
    return { value: { exitCode: e.argv[2] === '44' ? 1 : 0, stdout: '', stderr: '' } } as never
  })
  await $.command.run({ command: 'agents-info', args: 'open' } as never)
  const ui = await $.ui.mount({ plugin: 'duo-progress', surface: 'desktop', component: 'Pane', requestId: 'duo-agents', props: pane })
  const src = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.source)).find(x => x.includes('class="tile"')) ?? ''
  expect(killed).toContain('kill -0 42')
  expect(src).toContain('Gate the commit')
  expect(src).toContain('verifying · 7:00')
  expect(src).toContain('Old review')
  expect(src.split('class="c-codex').length - 1).toBe(3)
  // the job whose process is gone is drawn stopped, so it stands still
  expect(src).toContain('class="c-codex"')
  expect(src).toContain('stopped')
  // the job named "Gate…" and the one named "…review" wear different icons, and both walk
  expect(src).toContain('class="c-codex-check run"')
  expect(src).toContain('class="c-codex-review run"')
})
