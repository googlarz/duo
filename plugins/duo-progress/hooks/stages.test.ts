import { expect, test } from 'claude-code/testing'
import type { Engine, On } from 'claude-code/testing'

import type { AgentRun, Flow, PlannedTask } from '../types'
import { capRows, MAX_CARDS, planSvg, stageDrawings, stagesOf, stageTasks, SVG_LIMIT, taskRowsOf } from './register'

const PROGRESS = 'mcp__duo-progress__progress'
const RECEIPT = 'mcp__duo-progress__receipt'

const mk = (o: Partial<AgentRun>): AgentRun =>
  ({ id: 'x', type: 'general-purpose', description: 'Job', model: 'claude-sonnet-5-5', status: 'running', startedAt: 0, lastAt: 0, contextTokens: 0, contextMax: 1, tokens: 0, costUsd: 0, steps: 0, round: 1, ...o }) as AgentRun
const task = (title: string, o: Partial<PlannedTask> = {}): PlannedTask => ({ title, tier: 'duo-low', after: [], ...o })
const flowOf = (tasks: PlannedTask[], o: Partial<Flow> = {}): Flow => ({ title: 'F', total: tasks.length, done: 0, running: 0, phase: 'delegate', isFinished: false, tasks, ...o })
const numbers = (r: { tasks: PlannedTask[] }) => r.tasks.map(t => t.stage)

// ---- which stage a task is in ----

test('stages: the first plan is one stage; the same titles again add none; new titles add one per call', () => {
  const first = stageTasks([], [task('A'), task('B')], [], 100)
  expect(numbers(first)).toEqual([1, 1])
  expect(first.stageAt).toEqual([100])
  const again = stageTasks(first.tasks, [task('a'), task('B')], first.stageAt, 200)
  expect(numbers(again)).toEqual([1, 1])
  expect(again.stageAt).toEqual([100])
  const more = stageTasks(again.tasks, [task('A'), task('B'), task('C'), task('D')], again.stageAt, 300)
  expect(numbers(more)).toEqual([1, 1, 2, 2])
  expect(more.stageAt).toEqual([100, 300])
})

test('stages: tasks with one label share a stage whenever they are added; a first label names the stage it is in', () => {
  const first = stageTasks([], [task('A', { stageLabel: 'Build' }), task('B', { stageLabel: 'Check' }), task('C', { stageLabel: 'build' })], [], 1)
  expect(numbers(first)).toEqual([1, 2, 1])
  const later = stageTasks(first.tasks, [...first.tasks.map(t => task(t.title)), task('D', { stageLabel: 'Build' }), task('E')], first.stageAt, 9)
  expect(numbers(later)).toEqual([1, 2, 1, 1, 3])
  expect(later.tasks[1]?.stageLabel).toBe('Check') // a label left out is kept
  const old = [task('A'), task('B')] // stored by an older version: no stage, one stage
  const named = stageTasks(old, [task('A', { stageLabel: 'Research' }), task('B', { stageLabel: 'Research' })], [], 5)
  expect(numbers(named)).toEqual([1, 1])
  expect(named.stageAt).toEqual([0])
})

test('stages: an agent with no task joins the stage that was current when it started, after the planned ones', () => {
  const f = flowOf([task('A', { stage: 1 }), task('B', { stage: 2 })], { stageAt: [100, 500] })
  const rows = taskRowsOf(f, [mk({ id: 'early', description: 'Look', startedAt: 50 }), mk({ id: 'first', description: 'Check one', startedAt: 200 }), mk({ id: 'second', description: 'Check two', startedAt: 600 })])
  const [one, two] = stagesOf(f, rows)
  expect(one?.rows.map(r => r.a?.id ?? r.title)).toEqual(['A', 'early', 'first'])
  expect(two?.rows.map(r => r.a?.id ?? r.title)).toEqual(['B', 'second'])
  // Stages declared in one call: the last one whose own tasks had begun.
  const both = flowOf([task('A', { stage: 1 }), task('B', { stage: 2 })], { stageAt: [100, 100] })
  const list = [mk({ id: 'a', description: 'A', startedAt: 110 }), mk({ id: 'v', description: 'Verify', startedAt: 150 }), mk({ id: 'b', description: 'B', startedAt: 200 })]
  expect(stagesOf(both, taskRowsOf(both, list))[0]?.rows.map(r => r.a?.id)).toEqual(['a', 'v'])
})

test('stages: a finished one closes once a later one exists; running, waiting or failed keep it open; the latest never closes; the user wins', () => {
  const f = flowOf(['A', 'B', 'C', 'D', 'E'].map((t, i) => task(t, { stage: i + 1 })), { stageAt: [1, 2, 3, 4, 5] })
  const list = [
    mk({ id: 'a', description: 'A', status: 'done', endedAt: 2 }),
    mk({ id: 'b', description: 'B' }),
    mk({ id: 'c', description: 'C', status: 'failed', endedAt: 2 }),
    mk({ id: 'e', description: 'E', status: 'done', endedAt: 2 }),
  ]
  const rows = taskRowsOf(f, list)
  expect(stagesOf(f, rows).map(g => g.isOpen)).toEqual([false, true, true, true, true])
  expect(stagesOf(f, rows).map(g => `${g.name} ${g.done}/${g.total}`)[0]).toBe('Stage 1 1/1')
  const keys = stagesOf(f, rows).map(g => g.key)
  expect(stagesOf(f, rows, { [keys[0]!]: true, [keys[4]!]: false }).map(g => g.isOpen)).toEqual([true, true, true, true, false])
})

test('stages: each stage drawing is under the Svg limit with at most 24 cards; costumes go by the whole run', () => {
  const tasks = Array.from({ length: 200 }, (_, i) => task(`Task number ${i} with a long title that needs two lines`, { stage: 1 + Math.floor(i / 30), after: i ? [i] : [] }))
  const f = flowOf(tasks)
  const rows = taskRowsOf(f, [])
  for (const W of [240, 900]) {
    const stages = stagesOf(f, rows)
    for (const [i, d] of stageDrawings(W, stages, rows, 5).entries()) {
      expect(d?.source.length).toBeLessThan(SVG_LIMIT)
      expect(d?.source.split('class="tile"').length).toBe(1 + Math.min(MAX_CARDS, stages[i]!.total))
    }
  }
  // Two stages of one card each wear costumes; ten cards in two stages do not, though each stage has only five.
  const costumed = (n: number) => {
    const g = flowOf(Array.from({ length: n }, (_, i) => task(`Map part ${i}`, { stage: 1 + (i % 2) })))
    const r = taskRowsOf(g, [])
    return stageDrawings(480, stagesOf(g, r), r, 5).map(d => d?.source ?? '').join('')
  }
  expect(costumed(2)).toContain('class="c-explore')
  expect(costumed(10)).not.toContain('class="c-explore')
})

test('stages: one legend for all the drawings, and a file shared across stages marks both cards', () => {
  const f = flowOf([task('A', { stage: 1 }), task('B', { stage: 2 })], { stageAt: [1, 1] })
  const rows = taskRowsOf(f, [mk({ id: 'a', description: 'A', files: ['/p/x.ts'] }), mk({ id: 'b', description: 'B', files: ['/p/x.ts'] })])
  const [one, two] = stageDrawings(480, stagesOf(f, rows), rows, 5)
  expect(one?.source).toContain('x.ts')
  expect(two?.source).toContain('x.ts')
  expect(one?.source).not.toContain('>working</text>')
  expect(two?.source).toContain('>working</text>')
})

test('stages: past the row cap the latest run of each planned task is kept, so a finished stage stays finished', () => {
  const f = flowOf(Array.from({ length: 70 }, (_, i) => task(`T${i}`, { stage: 1 })).concat(task('Next', { stage: 2 })), { stageAt: [1, 2] })
  const planned = Array.from({ length: 70 }, (_, i) => mk({ id: `p${i}`, description: `T${i}`, status: 'done', endedAt: 5 }))
  const others = Array.from({ length: 160 }, (_, i) => mk({ id: `o${i}`, description: `Look ${i}`, status: 'done', startedAt: 3, endedAt: 5 }))
  const kept = capRows([...planned, ...others], f)
  expect(kept).toHaveLength(200)
  expect(kept.filter(a => a.id.startsWith('p'))).toHaveLength(70)
  expect(stagesOf(f, taskRowsOf(f, kept))[0]?.isOpen).toBe(false)
})

// ---- the pane ----

const pane = { title: '', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} }
const setup = (on: On) => {
  const st = { t: 1000 }
  on('clock.now', () => ({ value: st.t }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('agent.spawn', (_$, e) => ({ model: 'claude-sonnet-5-5', agentId: e.tool_use_id }))
  on('turn.complete', () => ({ text: 'ok' }) as never)
  on('session.usage', () => ({ value: { rateLimits: [] } }) as never)
  return st
}
const report = ($: Engine, tasks: Record<string, unknown>[], title = 'Job') => $.tool.call({ tool: PROGRESS, title, phase: 'delegate', tasks } as never)
const spawn = ($: Engine, id: string, description: string) =>
  $.agent.spawn({ tool_use_id: id, prompt: 'p', description, subagentType: 'duo:duo-high', provider: 'engine', parentModel: 'claude-sonnet-5-5', background: false, fork: false } as never)
const finish = ($: Engine, agentId: string) => $.turn.complete({ agentId, reason: 'answer', answer: 'ok' } as never)
const mount = ($: Engine, surface: 'desktop' | 'terminal' = 'desktop', cols = 80) => $.ui.mount({ plugin: 'duo-progress', surface, component: 'Pane', requestId: 'duo-agents', props: { ...pane, bodyColumns: cols } })
type Ui = Awaited<ReturnType<typeof mount>>
const headers = async (ui: Ui) => (await ui.findAll({ type: 'Button' })).map(b => String(b.props.label)).filter(l => / · \d+\/\d+$|…$/.test(l) && !l.includes('Details'))
const plans = async (ui: Ui) => (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.source)).filter(src => src.includes('class="tile"'))

const twoStages = async ($: Engine, st: { t: number }) => {
  await report($, [{ title: 'Map it', tier: 'duo-low' }])
  await spawn($, 'a1', 'Map it')
  await finish($, 'a1')
  st.t = 5000
  await report($, [{ title: 'Map it', tier: 'duo-low' }, { title: 'Fix it', tier: 'duo-high', after: [1] }])
}

test('desktop: one stage has no header; a task added later makes two, the finished one closed until pressed', async ($, on) => {
  const st = setup(on)
  await report($, [{ title: 'Map it', tier: 'duo-low' }])
  await spawn($, 'a1', 'Map it')
  await finish($, 'a1')
  let ui = await mount($)
  expect(await headers(ui)).toEqual([])
  expect(await plans(ui)).toHaveLength(1)
  await ui.unmount()
  st.t = 5000
  await report($, [{ title: 'Map it', tier: 'duo-low' }, { title: 'Fix it', tier: 'duo-high', after: [1] }])
  // A patch and the same list again add no stage.
  await report($, [{ title: 'Fix it', why: 'two files' }])
  await $.tool.call({ tool: PROGRESS, tasks: [{ title: 'Map it', accepted: true }] } as never)
  ui = await mount($)
  expect(await headers(ui)).toEqual(['▸ Stage 1 · 1/1', '▾ Stage 2 · 0/1'])
  expect(await plans(ui)).toHaveLength(1)
  expect((await plans(ui))[0]).toContain('2. Fix it') // the plan's numbers stay
  expect(await ui.find({ key: 'card-a1' })).toBeUndefined() // no buttons for a closed stage
  await ui.press({ key: 'stage-1@1000' })
  expect(await headers(ui)).toEqual(['▾ Stage 1 · 1/1', '▾ Stage 2 · 0/1'])
  expect(await plans(ui)).toHaveLength(2)
  expect(await ui.find({ key: 'card-a1' })).toBeDefined()
  await ui.press({ key: 'stage-2@5000' })
  expect(await headers(ui)).toEqual(['▾ Stage 1 · 1/1', '▸ Stage 2 · 0/1'])
  expect(await plans(ui)).toHaveLength(1)
})

test('desktop: a stage label is the header; a verifier started later sits in that stage', async ($, on) => {
  const st = setup(on)
  await report($, [{ title: 'Map it', tier: 'duo-low', stage: 'Research' }])
  st.t = 5000
  await report($, [{ title: 'Map it', tier: 'duo-low' }, { title: 'Fix it', tier: 'duo-high', stage: 'Build' }])
  st.t = 6000
  await spawn($, 'v', 'Verify the fix')
  const ui = await mount($)
  expect(await headers(ui)).toEqual(['▾ Research · 0/1', '▾ Build · 0/2'])
})

test('desktop: sequential reruns are one card with one Details button; the receipt still lists every run', async ($, on) => {
  const st = setup(on)
  await report($, [{ title: 'Fix it', tier: 'duo-high' }])
  await spawn($, 'a1', 'Fix it')
  await finish($, 'a1')
  st.t = 2000
  await spawn($, 'a2', 'Fix it')
  await finish($, 'a2')
  const ui = await mount($)
  expect(await ui.find({ key: 'card-a1' })).toBeUndefined()
  expect(String((await ui.find({ key: 'card-a2' }))?.props.label)).toMatch(/1\. Fix it · round 2$/)
  const drawn = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.source)).join('')
  expect(drawn).toContain('1/1 done')
  await ui.press({ key: 'card-a2' })
  expect(await ui.find({ type: 'Text', text: /round 2/ })).toBeDefined()
  const md = String(((await $.tool.call({ tool: RECEIPT } as never)) as { result: string }).result)
  expect(md.split('Fix it').length - 1).toBeGreaterThanOrEqual(2)
})

test('terminal: a header line per stage, a closed one is that line alone, and headers are cut to the columns', async ($, on) => {
  const st = setup(on)
  await twoStages($, st)
  const ui = await mount($, 'terminal')
  expect(await headers(ui)).toEqual(['▸ Stage 1 · 1/1', '▾ Stage 2 · 0/1'])
  expect(await ui.find({ text: /Map it/ })).toBeUndefined()
  expect(await ui.find({ text: /Fix it/ })).toBeDefined()
  await ui.press({ key: 'stage-1@1000' })
  expect(await ui.find({ text: /Map it/ })).toBeDefined()
  await ui.unmount()
  st.t = 9000
  await report($, [{ title: 'Map it', tier: 'duo-low' }, { title: 'Fix it', tier: 'duo-high' }, { title: 'Ship it', tier: 'duo-low', stage: 'A very long stage name that cannot fit a narrow terminal' }])
  const narrow = await mount($, 'terminal', 30)
  for (const l of await headers(narrow)) expect(l.length).toBeLessThanOrEqual(30)
  expect((await headers(narrow)).at(-1)).toMatch(/^▾ A very long.*…$/)
})

test('terminal with stages: a row of merged reruns names its round in front', async ($, on) => {
  const st = setup(on)
  await twoStages($, st)
  await spawn($, 'f1', 'Fix it')
  await finish($, 'f1')
  st.t = 6000
  await spawn($, 'f2', 'Fix it')
  const ui = await mount($, 'terminal', 30)
  expect(await ui.find({ text: /^\s*round 2 · / })).toBeDefined()
})

test('terminal grouped view: a big fan-out is grouped under the plan stages', async ($, on) => {
  const st = setup(on)
  const first = Array.from({ length: 6 }, (_, i) => ({ title: `map:${i}`, tier: 'duo-low' }))
  await report($, first)
  for (const [i, t] of first.entries()) {
    await spawn($, `m${i}`, t.title)
    await finish($, `m${i}`)
  }
  st.t = 5000
  await report($, [...first, ...Array.from({ length: 4 }, (_, i) => ({ title: `fix:${i}`, tier: 'duo-low' }))])
  for (let i = 0; i < 3; i++) await spawn($, `f${i}`, `fix:${i}`)
  const ui = await mount($, 'terminal')
  expect(await headers(ui)).toEqual(['▸ Stage 1 · 6/6', '▾ Stage 2 · 0/4'])
  expect(await ui.find({ text: /^✓ map/ })).toBeUndefined()
  expect(await ui.find({ text: /^● fix\s/ })).toBeDefined()
  expect(await ui.find({ text: /Planned · 1/ })).toBeDefined()
})

test('Russian and Hebrew headers: the word for a stage, and a left-pointing arrow when closed in Hebrew', async ($, on) => {
  const st = setup(on)
  let language = 'Russian'
  on('settings.read', () => ({ value: { language } }) as never)
  on('session.start', async () => ({ cwd: '/p' }) as never)
  on('tool.register', () => ({ value: undefined }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('clock.every', () => ({ value: 1 }) as never)
  on('env.get', () => ({ value: undefined }) as never)
  const start = () => $.session.start({ cwd: '/p', isInteractive: true } as never)
  try {
    await start()
    await twoStages($, st)
    const ru = await mount($)
    expect(await headers(ru)).toEqual(['▸ Этап 1 · 1/1', '▾ Этап 2 · 0/1'])
    await ru.unmount()
    language = 'Hebrew'
    await start()
    const he = await mount($)
    expect(await headers(he)).toEqual(['◂ שלב 1 · 1/1', '▾ שלב 2 · 0/1'])
  } finally {
    language = 'en'
    await start()
  }
})

test('model and effort are never cut on narrow cards, main-model and ran-as lines included', () => {
  const run = (i: number, extra: object) => ({ id: `n${i}`, type: 'duo:duo-medium', description: `N${i}`, model: 'claude-sonnet-5-5', effort: 'medium', status: 'running', startedAt: 0, contextTokens: 0, contextMax: 1, tokens: 0, costUsd: 0, steps: 0, round: 1, ...extra }) as never
  for (const extra of [{ mainModel: 'claude-sonnet-5-5' }, { type: 'duo:duo-high' }])
    for (let W = 240; W <= 900; W += 8)
      for (const n of [1, 2, 5, 24]) {
        const src = planSvg(W, taskRowsOf(null, Array.from({ length: n }, (_, i) => run(i, extra))), 5000).source
        expect([extra, W, n, src.match(/>[^<>]*Sonnet[^<>]*…<\/text>/)?.[0]]).toEqual([extra, W, n, undefined])
      }
})
