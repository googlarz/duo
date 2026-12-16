import { expect, test } from 'claude-code/testing'

import { CODEX_TYPE, codexJobs, codexRun } from './codex'
import { COSTUMES, codexCostume } from './register'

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
