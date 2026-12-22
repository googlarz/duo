import { expect, mock, test } from 'claude-code/testing'
import type { Engine, On } from 'claude-code/testing'

import type { AgentRun } from '../types'
import { planSvg, statusSvg, taskRowsOf } from './register'

const mk = (o: Partial<AgentRun>): AgentRun =>
  ({ id: 'x', type: 'general-purpose', description: 'Job', model: 'claude-sonnet-5-5', status: 'running', startedAt: 0, lastAt: 0, contextTokens: 0, contextMax: 1, tokens: 0, costUsd: 0, steps: 0, round: 1, ...o }) as AgentRun
const pane = { title: '', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} }

type Info = { id: string; type?: string; description?: string; status?: string }
const setup = (on: On, seed: Record<string, unknown> = {}) => {
  const st = { t: 1000, pct: 10, language: 'en', list: [] as Info[] | null, noId: false }
  const state = new Map<string, { value: unknown; version: number }>(Object.entries(seed).map(([k, v]) => [k, { value: v, version: 1 }]))
  on('state.get', (_$, e) => ({ value: state.get((e as unknown as { key: string }).key) ?? { value: undefined, version: 0 } }) as never)
  on('state.set', (_$, e) => {
    const x = e as unknown as { key: string; value: unknown }
    const version = (state.get(x.key)?.version ?? 0) + 1
    state.set(x.key, { value: x.value, version })
    return { value: { isSet: true, version } } as never
  })
  on('clock.now', () => ({ value: st.t }))
  on('clock.every', () => ({ value: 1 }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('agent.spawn', (_$, e) => {
    const resume = (e as unknown as { resume?: { agentId: string } }).resume
    return (st.noId ? { model: 'claude-sonnet-5-5' } : { model: 'claude-sonnet-5-5', agentId: resume?.agentId ?? e.tool_use_id }) as never
  })
  on('agent.list', () => {
    if (!st.list) throw new Error('no list')
    return { value: st.list.map(i => ({ type: 'general-purpose', description: 'Job', status: 'running', kind: 'local_agent', ...i })) } as never
  })
  on('turn.complete', () => ({ text: 'ok' }) as never)
  on('turn.step', async function* () {
    return { turnId: 'turn', index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: { model: 'claude-sonnet-5-5', input_tokens: 9000, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as never
  })
  on('classic.StopFailure', () => ({}) as never)
  on('session.usage', () => ({ value: { rateLimits: [{ kind: 'five_hour', percentUsed: st.pct }] } }) as never)
  mock.store(on)
  on('settings.read', async () => ({ value: { language: st.language } }) as never)
  on('tool.register', () => ({ value: undefined }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('session.end', async () => ({ sessionId: 's' }) as never)
  on('env.get', () => ({ value: undefined }) as never)
  const rows = () => (state.get('agents')?.value ?? []) as (AgentRun & { stopped?: boolean; limited?: boolean })[]
  return { st, state, rows }
}
const spawn = ($: Engine, id: string, description = 'Job', extra: Record<string, unknown> = {}) =>
  $.agent.spawn({ tool_use_id: id, prompt: 'p', description, subagentType: 'general-purpose', provider: 'engine', parentModel: 'claude-sonnet-5-5', background: false, fork: false, ...extra } as never)
const step = async ($: Engine, agentId: string) => {
  const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ turnId: 'turn', index: 0, model: 'claude-sonnet-5-5', messageCount: 1, agentId })
  for await (const _ of stream) void _
}
const start = ($: Engine) => $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
const end = ($: Engine, reason: string) => $.session.end({ reason, sessionId: 's', resume: { id: 's' } } as never)
const done = ($: Engine, agentId: string, reason = 'answer') => $.turn.complete({ agentId, reason, isAborted: reason === 'aborted', answer: reason === 'answer' ? 'ok' : '' } as never)
const mountPane = ($: Engine, surface: 'desktop' | 'terminal' = 'desktop', cols = 80) => $.ui.mount({ plugin: 'duo-progress', surface, component: 'Pane', requestId: 'duo-agents', props: { ...pane, bodyColumns: cols } })
const mountBand = ($: Engine, surface: 'desktop' | 'terminal' = 'desktop') =>
  $.ui.mount({ plugin: 'duo-progress', surface, component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 100 } as never })

test('fix 1: an aborted turn is a stopped run, not a fault', async ($, on) => {
  const { rows } = setup(on)
  await spawn($, 'a')
  await done($, 'a', 'aborted')
  expect(rows()[0]?.stopped).toBe(true)
})

test('fix 2: session.start closes the rows of agents that are gone and keeps the live ones', async ($, on) => {
  const { st, rows } = setup(on, { agents: [mk({ id: 'dead', agentId: 'dead', lastAt: 2000 }), mk({ id: 'live', agentId: 'live' }), mk({ id: 'wait', agentId: 'wait' })] })
  st.t = 100_000_000
  st.list = null
  await start($)
  expect(rows().map(a => a.status)).toEqual(['running', 'running', 'running']) // no list: nothing is judged
  st.list = [{ id: 'live' }, { id: 'wait', status: 'waiting' }, { id: 'dead', status: 'killed' }]
  await start($)
  expect(rows().map(a => a.status)).toEqual(['failed', 'running', 'running'])
  expect(rows()[0]).toMatchObject({ stopped: true, endedAt: 2000 })
  await end($, 'clear') // the process goes on: the live ones stay
  expect(rows().map(a => a.status)).toEqual(['failed', 'running', 'running'])
  await end($, 'prompt_input_exit')
  expect(rows().map(a => a.status)).toEqual(['failed', 'failed', 'failed'])
  expect(rows().every(a => a.stopped)).toBe(true)
})

test('fix 3: a resumed agent keeps its steps, tokens and cost', async ($, on) => {
  const { st, rows } = setup(on)
  await spawn($, 'r1', 'Long job')
  await step($, 'r1')
  await $.tool.call({ tool: 'mcp__duo-progress__step', agentId: 'r1', done: 2, total: 4, note: 'half' } as never)
  await done($, 'r1')
  const cost = rows()[0]!.costUsd
  st.t += 60_000
  await spawn($, 'toolu_other', 'Long job', { resume: { agentId: 'r1' } })
  expect(rows()).toHaveLength(1)
  expect(rows()[0]).toMatchObject({ status: 'running', startedAt: 1000, tokens: 10000, costUsd: cost, steps: 1, stepDone: 2, stepTotal: 4, round: 1 })
  expect(rows()[0]!.endedAt).toBeUndefined()
  expect(rows()[0]!.answer).toBeUndefined()
  await step($, 'r1')
  expect(rows()[0]!.tokens).toBe(20000)
})

test('fix 4: the model comes first and the main-model mark is short, in a long plan too', () => {
  const a = mk({ id: 'm', description: 'Explore', mainModel: 'claude-sonnet-5-5' })
  for (const W of [240, 900]) expect(planSvg(W, taskRowsOf(null, [a]), 5000).source).toMatch(/>Sonnet 5\.5[^<]*main/)
  const chain = { title: 'C', total: 25, done: 0, running: 0, phase: 'delegate', isFinished: false, tasks: Array.from({ length: 25 }, (_, i) => ({ title: `c${i}`, tier: 'duo-low', after: i ? [i] : [] })) }
  const roomy = planSvg(900, taskRowsOf(chain as never, [mk({ id: 'c0', description: 'c0', mainModel: 'claude-sonnet-5-5' })]), 5000).source
  expect(roomy).toMatch(/>Sonnet 5\.5 · main model<\/text>/)
  const many = Array.from({ length: 25 }, (_, i) => mk({ id: `c${i}`, description: `T${i}`, mainModel: 'claude-sonnet-5-5' }))
  // Where the words do not fit, the effort is never cut: the mark becomes "*".
  expect(planSvg(900, taskRowsOf(null, many), 5000).source).toMatch(/>Sonnet 5\.5(\*| · main model)<\/text>/)
})

test('fix 4: the Russian and Hebrew marks are short and follow the model', async ($, on) => {
  const { st } = setup(on)
  await spawn($, 'a')
  try {
    for (const [language, mark] of [['Russian', 'осн. модель'], ['Hebrew', 'מודל ראשי']] as const) {
      st.language = language
      await start($).catch(() => {})
      st.list = [{ id: 'a' }]
      const ui = await mountPane($)
      const src = (await ui.findAll({ type: 'Svg' })).map(e => String(e.props.source)).join('')
      expect(src).toMatch(new RegExp(`Sonnet 5\\.5[^<]*${mark}`))
      await ui.unmount()
    }
  } finally {
    st.language = 'en'
    await start($)
  }
})

test('fix 5: a retry that raised no spawn gets its own row and its tokens; an unknown stranger does not', async ($, on) => {
  const { st, rows } = setup(on)
  await spawn($, 'w1', 'scan:A1')
  st.list = [{ id: 'w1', description: 'scan:A1', status: 'killed' }, { id: 'retry', description: 'scan:A1' }, { id: 'other', description: 'something else' }]
  st.t += 5000
  await step($, 'retry')
  await step($, 'retry')
  await step($, 'other')
  await done($, 'retry')
  expect(rows().map(a => a.id)).toEqual(['w1', 'retry'])
  expect(rows()[1]).toMatchObject({ status: 'done', tokens: 20000, steps: 2, round: 2 })
})

test('fix 5: starts with no agentId stay separate rows', async ($, on) => {
  const { st, rows } = setup(on)
  st.noId = true
  for (let i = 1; i <= 3; i++) await spawn($, 'toolu_wf', `scan:A${i}`)
  for (let i = 4; i <= 5; i++) await spawn($, '', `scan:A${i}`)
  expect(rows().map(a => a.description)).toEqual(['scan:A1', 'scan:A2', 'scan:A3', 'scan:A4', 'scan:A5'])
  expect(new Set(rows().map(a => a.id)).size).toBe(5)
})

test('fix 6: the API error kind decides the limit stop, whichever of the two events comes first', async ($, on) => {
  const { st, rows } = setup(on)
  st.pct = 100
  for (const id of ['early', 'late', 'bad']) await spawn($, id, id)
  const apiError = (agentId: string, error: string) => $.classic.StopFailure({ hook_event_name: 'StopFailure', agent_id: agentId, error } as never)
  await apiError('early', 'rate_limit')
  await done($, 'early', 'error')
  await done($, 'late', 'error')
  await apiError('late', 'rate_limit')
  await done($, 'bad', 'error')
  expect(rows().map(a => !!a.limited)).toEqual([true, true, true]) // no kind yet: the full window explains it
  await apiError('bad', 'invalid_request')
  expect(rows().map(a => !!a.limited)).toEqual([true, true, false])
})

test('fix 7: state written by an older version renders', async ($, on) => {
  setup(on, {
    agents: [null, 'junk', { id: 'old1', type: 'savvy-medium', status: 'done', startedAt: 10, endedAt: 20 }, { id: 'old2', status: 'running', files: 'x', ticks: 5, calls: [null], stepLog: {}, description: 7 }],
    flow: { title: 'Old', phase: 'close', tasks: [null, { title: 'T' }, { tier: 'x' }] },
    panel: null,
    limits: 'bad',
    now: 'bad',
  })
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await mountPane($, surface)
    expect((await ui.findAll({ type: surface === 'desktop' ? 'Svg' : 'Text' })).length).toBeGreaterThan(0)
    await ui.unmount()
    const band = await mountBand($, surface)
    expect((await band.findAll({ type: 'Button' })).length).toBeGreaterThan(0)
    await band.unmount()
  }
  const md = String(((await $.tool.call({ tool: 'mcp__duo-progress__receipt' } as never)) as { result: string }).result)
  expect(md).not.toContain('NaN')
  await spawn($, 'n1', 'New job')
})

test('fix 7: a null agents value and a non-object flow are read as empty', async ($, on) => {
  const { rows } = setup(on, { agents: null, flow: 'junk' })
  await spawn($, 'n1', 'New job')
  expect(rows()).toHaveLength(1)
})

test('fix 8: mistyped progress input is read as left out', async ($, on) => {
  const { state } = setup(on)
  const call = (o: Record<string, unknown>) => $.tool.call({ tool: 'mcp__duo-progress__progress', ...o } as never)
  await call({ title: 'A', tasks: 'one, two' })
  await call({ title: 5 })
  await call({ title: 'B', tasks: [null, 'x', { title: { a: 1 } }, { title: 't', tier: 3, after: '1' }] })
  await call({ title: 'B', total: 'abc', done: 'two', note: 5, phase: 'nope' })
  expect(state.get('flow')?.value).toMatchObject({ title: 'B', total: 1, done: 0, tasks: [{ title: 't', tier: '', after: [] }] })
  await call({ title: 'B', total: '3', done: '2' })
  expect(state.get('flow')?.value).toMatchObject({ total: 3, done: 2 })
})

test('fix 9: the usage meters stay inside a narrow pane', () => {
  const lim = [
    { kind: 'five_hour', percentUsed: 96, resetsAt: new Date(10_000_000).toISOString() },
    { kind: 'seven_day', percentUsed: 97, resetsAt: new Date(900_000_000).toISOString() },
  ]
  for (const W of [240, 280, 320, 480, 900]) {
    const src = statusSvg(W, [mk({})], 5000, 'A long job title for the run', 1, lim, 1_000_000).source
    expect(src).not.toMatch(/ x="-/)
    expect(src).toContain('96%')
    expect(src).toContain('97%')
    const first = Number(/<text[^>]* x="([\d.]+)"[^>]*>(?:2h 30m|5h)</.exec(src)?.[1])
    expect(first).toBeGreaterThanOrEqual(6 + 60)
  }
})

test('fix 9: Russian counts running agents in the plural, and look-alike language names stay English', async ($, on) => {
  const { st } = setup(on)
  const header = async () => {
    const ui = await mountPane($)
    const src = String((await ui.findAll({ type: 'Svg' })).map(e => String(e.props.source)).join(''))
    await ui.unmount()
    return src
  }
  const crew = async () => {
    const ui = await mountBand($, 'terminal')
    const text = String((await ui.findAll({ type: 'Button' }))[0]?.props.label)
    await ui.unmount()
    return text
  }
  try {
    await spawn($, 'r1', 'T1')
    st.language = 'Russian'
    st.list = [{ id: 'r1' }]
    await start($)
    expect(await header()).toContain('1 работает')
    for (let i = 2; i <= 9; i++) await spawn($, `r${i}`, `T${i}`)
    expect(await header()).toContain('9 работают')
    st.list = null
    for (const [language, word] of [['rumantsch', 'agents'], ['Hellenic (Greek)', 'agents'], ['Herero', 'agents'], ['ru_RU.UTF-8', 'агентов'], ['rus', 'агентов'], ['русский', 'агентов'], ['he-IL', 'סוכנים'], ['heb', 'סוכנים']] as const) {
      st.language = language
      await start($)
      expect(await crew()).toBe(`9 ${word}`)
    }
  } finally {
    st.language = 'en'
    await start($)
  }
})

test('fix 10: the first step of an id-less spawn binds its row instead of adding one', async ($, on) => {
  const { st, rows } = setup(on)
  st.noId = true
  await spawn($, 'toolu_wf', 'scan:A1')
  st.list = [{ id: 'real1', description: 'scan:A1' }]
  st.t += 5000
  await step($, 'real1')
  await done($, 'real1')
  expect(rows()).toHaveLength(1)
  expect(rows()[0]).toMatchObject({ id: 'real1', agentId: 'real1', status: 'done', round: 1, steps: 1 })
})

test('fix 10: a parallel agent beside a healthy twin is not a retry; a stalled twin is closed by its retry', async ($, on) => {
  const { st, rows } = setup(on)
  await spawn($, 'w1', 'scan:A1')
  st.list = [{ id: 'w1', description: 'scan:A1' }, { id: 'w2', description: 'scan:A1' }, { id: 'w3', description: 'scan:A1' }]
  st.t += 5000
  await step($, 'w1')
  await step($, 'w2')
  expect(rows().map(a => [a.id, a.status, a.round])).toEqual([['w1', 'running', 1], ['w2', 'running', 1]])
  st.t += 4 * 60_000
  await step($, 'w2')
  await step($, 'w3')
  expect(rows().map(a => [a.id, a.status, a.round])).toEqual([['w1', 'failed', 1], ['w2', 'running', 1], ['w3', 'running', 2]])
  expect(rows()[0]?.stopped).toBe(true)
})

test('fix 11: session.start keeps a live id-less row and closes it once it is gone', async ($, on) => {
  const { st, rows } = setup(on)
  st.noId = true
  await spawn($, 'toolu_wf', 'scan:A1')
  st.list = [{ id: 'real1', description: 'scan:A1' }]
  await start($)
  expect(rows()[0]?.status).toBe('running')
  st.list = [{ id: 'real2', description: 'something else' }]
  await start($)
  expect(rows()[0]).toMatchObject({ status: 'failed', stopped: true })
})

test('fix 12: a late StopFailure of the earlier leg does not mark the resumed one as limited', async ($, on) => {
  const { st, rows } = setup(on)
  const apiError = () => $.classic.StopFailure({ hook_event_name: 'StopFailure', agent_id: 'r1', error: 'rate_limit' } as never)
  await spawn($, 'r1', 'Job')
  await done($, 'r1', 'error')
  st.t += 60_000
  await spawn($, 'tu2', 'Job', { resume: { agentId: 'r1' } })
  await apiError()
  await done($, 'r1', 'error')
  expect(rows()[0]?.limited).toBeFalsy()
  await apiError() // the resumed leg's own report still counts
  expect(rows()[0]?.limited).toBe(true)
})

test('fix 13: finished accepts the string "true"', async ($, on) => {
  const { state } = setup(on)
  const call = (o: Record<string, unknown>) => $.tool.call({ tool: 'mcp__duo-progress__progress', ...o } as never)
  await call({ title: 'A', total: 1 })
  await call({ finished: 'true' })
  expect(state.get('flow')?.value).toMatchObject({ isFinished: true })
})

test('pulse: it takes what the model leaves of the line, the newest bars, and under four it is left out with its legend', () => {
  const run = (id: string) => mk({ id, description: id, type: 'duo:duo-medium', ticks: [5000] })
  const draw = (W: number, n: number) => planSvg(W, taskRowsOf(null, Array.from({ length: n }, (_, i) => run(`c${i}`))), 5000).source
  const bars = (src: string) => src.split('h3v').length - 1
  expect(bars(draw(240, 1))).toBe(10)
  expect(bars(draw(420, 2))).toBe(12) // six on each of two cards
  const narrow = draw(350, 2) // two cards of 164: the model fills the line
  expect(narrow).toContain('Sonnet 5.5 · medium<')
  expect(bars(narrow)).toBe(0)
  expect(narrow).not.toContain('activity, last 5 min')
  expect(draw(420, 2)).toContain('activity, last 5 min')
})
