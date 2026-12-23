import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRun, Flow, Panel, Phase, PlannedTask } from '../types'
import { CODEX_TYPE, codexJobs, codexLimits, codexLog, codexRun, codexThread, isForwarded } from './codex'
import type { CodexJob, CodexThread } from './codex'
import { GEMINI_LIVE_MS, GEMINI_TYPE, geminiRun } from './gemini'
import { OPENCODE_TYPE, opencodeQuery, opencodeRuns } from './opencode'
import { LOGOS } from './logos'
import { vibeRun } from './vibe'
import { copilotRun, lmsRuns, lumoRun, qwenRun } from './others'

const flow = atom({ plugin: 'duo-progress', key: 'flow' } as const, null)
const agents = atom({ plugin: 'duo-progress', key: 'agents' } as const, [])
const panel = atom({ plugin: 'duo-progress', key: 'panel' } as const, {
  isDoneCollapsed: false,
  autoOpenedFor: '',
  openIds: [] as string[],
})
const now = atom({ plugin: 'duo-progress', key: 'now' } as const, 0)
// This session's Codex jobs, kept apart from `agents`: they are read from disk, not followed by hooks.
const codex = atom({ plugin: 'duo-progress', key: 'codex' } as const, [] as AgentRun[])
// Gemini CLI sessions seen since the panel started (the CLI names no Claude session), and when that was.
const gemini = atom({ plugin: 'duo-progress', key: 'gemini' } as const, [] as AgentRun[])
const panelStart = atom({ plugin: 'duo-progress', key: 'panelStart' } as const, 0)
// Jobs and sessions of other agents, drawn as cards of their own.
const opencode = atom({ plugin: 'duo-progress', key: 'opencode' } as const, [] as AgentRun[])
// The other CLIs found on this machine: their marks stay in the header while idle.
const installed = atom({ plugin: 'duo-progress', key: 'installed' } as const, [] as string[])
// Writes only the first time: the ticker calls this every round, and a write redraws.
const found = async ($: EngineInterface, name: string) => {
  if (!(await read($, installed)).includes(name)) await update($, installed, v => [...v, name])
}
const clis = atom({ plugin: 'duo-progress', key: 'clis' } as const, [] as AgentRun[])
const isOther = (a: AgentRun): boolean => providerOf(a.type) !== 'claude'
const otherRows = async ($: EngineInterface): Promise<AgentRun[]> => [...(await read($, codex)), ...(await read($, gemini)), ...(await read($, opencode)), ...(await read($, clis))]
// The subscription windows the host reports (`$.session.usage()`, `session.measure`).
// `label`: a window of another account (Codex), drawn beside ours under this name.
type Limit = { kind: string; percentUsed: number; resetsAt?: string; label?: string }
const codexUsage = atom({ plugin: 'duo-progress', key: 'codexUsage' } as const, [] as Limit[])
const CODEX_USAGE_MS = 60_000
const limits = atom({ plugin: 'duo-progress', key: 'limits' } as const, [] as Limit[])
// The usage when the current flow began: what a run cost is the move since.
type RunBase = Partial<Record<'five_hour' | 'seven_day', number>> | null
const runBase = atom({ plugin: 'duo-progress', key: 'runBase' } as const, null as RunBase)
// When the main session's prompt cache runs out: an hour after its last answer.
const cacheUntil = atom({ plugin: 'duo-progress', key: 'cacheUntil' } as const, null as number | null)
const CACHE_TTL_MS = 60 * 60 * 1000
// When the last planned flow was closed: the agents that started before it belong to that job, never to the next one.
const closedAt = atom({ plugin: 'duo-progress', key: 'closedAt' } as const, null as number | null)

const TOOL = 'mcp__duo-progress__progress'
const STEP_TOOL = 'mcp__duo-progress__step'
const USAGE_TOOL = 'mcp__duo-progress__usage'
const RECEIPT_TOOL = 'mcp__duo-progress__receipt'
// Added to the end of each duo-flow or duo worker's brief. Their system prompt words step
// reporting as a condition ("if the step tool appears among your tools") and they
// skip it even with the tool listed; the same request in the brief is followed.
const STEP_BRIEF = `

Progress reporting: before any other work, call \`${STEP_TOOL}\` with \`total\` (your plan in 3-8 steps), optionally \`plan\` (an array of their titles, one short sentence each: what and where) and \`done: 0\`; call it again with \`done\` and a \`note\` as each step finishes: one sentence on what you did or found (file, result), up to about 150 characters. It only draws a progress bar.`
const PANE = 'duo-agents'
const PHASES: readonly Phase[] = ['plan', 'design', 'delegate', 'review', 'close']
const DUO_TIERS = ['duo-haiku', 'duo-low', 'duo-medium', 'duo-high', 'duo-xhigh', 'duo-max', 'duo-opus', 'duo-fable', 'duo-advisor', 'duo-reviewer', 'duo-verifier'] as const
const TIERS: readonly string[] = ['fable', 'heavy', 'careful', 'medium', 'light', ...DUO_TIERS]
// The tools' schemas are advice to the model, not a check: what a call may ask
// the band and the panel to draw is bounded here.
const MAX_TASKS = 200
const MAX_AFTER = 20
const MAX_TITLE = 120
const MAX_STEPLOG = 40
const MAX_PLAN = 30
const MAX_NOTE = 160
const MAX_WHY = 140
const MAX_RESULT = 160
const MAX_BRIEF = 600
const MAX_ANSWER = 2000
// The receipt goes into the orchestrator's context: it carries less of a brief and an answer than the card's details do.
const RECEIPT_BRIEF = 300
const RECEIPT_ANSWER = 800
const RECEIPT_ALL = 3
const MAX_FILES = 20
// An agent with no sign of life for this long is called stalled in the panel; a running tool call (a build, a test run) gets longer.
const STALL_MS = 3 * 60 * 1000
const STALL_BUSY_MS = 10 * 60 * 1000
// The read-only gates (advisor, reviewer, verifier) and the slow tiers (xhigh, max, Opus, Fable) think long between calls.
const STALL_GATE_MS = 10 * 60 * 1000
// The usage meters change colour where duo's guard acts: amber from 80%, red from 95%.
const LIMIT_WARN_PCT = 80
const LIMIT_HIGH_PCT = 95
// A model request this long after an agent ended is the agent resumed; sooner, it is a late report of the run that ended.
const RESUME_GRACE_MS = 1000
// Agents started this soon after the last one ended belong to the same run.
const SAME_JOB_MS = 5 * 60 * 1000
const MAX_OPEN = 200
const ACCENT = '#8f8cf4'
const DONE = '#5fbf8f'

type ProgressInput = {
  title?: string
  total?: number
  done?: number
  phase?: Phase
  finished?: boolean
  note?: string
  tasks?: { title?: string; tier?: string; after?: number[]; why?: string; accepted?: boolean; stage?: string }[]
}

// ---------------------------------------------------------------------------
// State is the host's, and an older version of this plugin may have written it (it survives a reload): every read goes
// through these, so a missing or mistyped field never breaks a render.

type Bag = Record<string, unknown>
const isBag = (v: unknown): v is Bag => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isText = (v: unknown): v is string => typeof v === 'string'
const safeNum = (v: unknown, fallback = 0): number => (isNum(v) ? v : fallback)
const safeText = (v: unknown, fallback = ''): string => (isText(v) ? v : fallback)
// An optional field of the wrong type is dropped, not defaulted.
const keepIf = (o: Bag, ok: (v: unknown) => boolean, keys: readonly string[]): void => {
  for (const k of keys) if (k in o && o[k] !== undefined && !ok(o[k])) delete o[k]
}
const listOf = <T,>(v: unknown, ok: (x: unknown) => boolean): T[] => (Array.isArray(v) ? (v.filter(ok) as T[]) : [])

const safeTask = (v: Bag): PlannedTask => {
  const t: Bag = { ...v, title: v.title, tier: safeText(v.tier), after: listOf<number>(v.after, isNum) }
  keepIf(t, isText, ['why', 'stageLabel'])
  keepIf(t, x => typeof x === 'boolean', ['accepted'])
  keepIf(t, x => isNum(x) && Number.isInteger(x) && x > 0, ['stage'])
  return t as unknown as PlannedTask
}

const safeFlow = (v: unknown): Flow | null => {
  if (!isBag(v)) return null
  const f: Bag = {
    ...v,
    title: safeText(v.title, DEFAULT_TITLE),
    total: safeNum(v.total),
    done: safeNum(v.done),
    running: safeNum(v.running),
    phase: PHASES.includes(v.phase as Phase) ? v.phase : 'plan',
    isFinished: v.isFinished === true,
    tasks: listOf<Bag>(v.tasks, t => isBag(t) && isText(t.title)).map(safeTask),
  }
  keepIf(f, isText, ['note'])
  keepIf(f, isNum, ['since'])
  if (f.stageAt !== undefined) f.stageAt = Array.isArray(f.stageAt) ? f.stageAt.map(x => safeNum(x)) : []
  return f as unknown as Flow
}

const safeRow = (v: Bag): AgentRun => {
  const a: Bag = {
    ...v,
    type: safeText(v.type),
    description: safeText(v.description),
    model: safeText(v.model),
    status: v.status === 'running' || v.status === 'done' ? v.status : 'failed',
    startedAt: safeNum(v.startedAt),
    contextTokens: safeNum(v.contextTokens),
    contextMax: safeNum(v.contextMax, 1),
    tokens: safeNum(v.tokens),
    costUsd: safeNum(v.costUsd),
    steps: safeNum(v.steps),
    round: safeNum(v.round, 1),
  }
  keepIf(a, isText, ['agentId', 'mainModel', 'effort', 'stepNote', 'action', 'result', 'prompt', 'answer', 'why', 'apiError'])
  keepIf(a, isNum, ['endedAt', 'lastAt', 'stepDone', 'stepTotal', 'inFlight'])
  keepIf(a, x => x === 'pass' || x === 'fail', ['verdict'])
  if (a.stepPlan !== undefined) a.stepPlan = listOf(a.stepPlan, isText)
  if (a.files !== undefined) a.files = listOf(a.files, isText)
  if (a.ticks !== undefined) a.ticks = listOf(a.ticks, isNum)
  if (a.stepLog !== undefined) a.stepLog = listOf(a.stepLog, x => isBag(x) && isNum(x.n) && isText(x.note) && isNum(x.at))
  if (a.calls !== undefined) a.calls = listOf(a.calls, x => isBag(x) && isText(x.s))
  return a as unknown as AgentRun
}

const safeRows = (v: unknown): AgentRun[] => listOf<Bag>(v, a => isBag(a) && isText(a.id)).map(safeRow)

const safePanel = (v: unknown): Panel => {
  const o: Bag = isBag(v) ? v : {}
  const p: Bag = { ...o, isDoneCollapsed: o.isDoneCollapsed === true, autoOpenedFor: safeText(o.autoOpenedFor), openIds: listOf(o.openIds, isText) }
  keepIf(p, x => x === 'detail' || x === 'grouped', ['view'])
  keepIf(p, isNum, ['cleanedAt'])
  if (p.stageOpen !== undefined) p.stageOpen = Object.fromEntries(Object.entries(isBag(p.stageOpen) ? p.stageOpen : {}).filter(([, v]) => typeof v === 'boolean'))
  return p as unknown as Panel
}

const safeLimits = (v: unknown): Limit[] => listOf<Limit>(v, l => isBag(l) && isText(l.kind) && isNum(l.percentUsed))

const readFlow = async ($: EngineInterface): Promise<Flow | null> => safeFlow(await read($, flow))
const readRows = async ($: EngineInterface): Promise<AgentRun[]> => safeRows(await read($, agents))
const readPanel = async ($: EngineInterface): Promise<Panel> => safePanel(await read($, panel))
const readLimits = async ($: EngineInterface): Promise<Limit[]> => safeLimits(await read($, limits))
const updateFlow = ($: EngineInterface, fn: (f: Flow | null) => Flow | null) => update($, flow, v => fn(safeFlow(v)))
const updateRows = ($: EngineInterface, fn: (list: AgentRun[]) => AgentRun[]) => update($, agents, v => fn(safeRows(v)))
const updatePanel = ($: EngineInterface, fn: (p: Panel) => Panel) => update($, panel, v => fn(safePanel(v)))

// ---------------------------------------------------------------------------
// Language: the `language` option, else Claude Code's `language` setting, else the
// process locale; English when nothing says Hebrew or Russian.

type Lang = 'en' | 'ru' | 'he'

const STRINGS = {
  en: {
    pane: 'Agents',
    cost: 'Cost',
    limit: 'Usage',
    stepWord: 'step',
    stageWord: 'Stage',
    legendWorking: 'working',
    legendWaiting: 'waiting',
    legendClash: 'two agents, same file',
    legendLoop: 'repeating?',
    legendPulse: 'activity, last 5 min',
    pulse: 'Calls in the last 5 minutes, a bar per half minute',
    looping: 'looping?',
    sameFailed: 'same call failed',
    sameFile: 'same file written',
    loopHint: 'The same call keeps failing or the same file keeps being rewritten: worth a look, not proof of a loop',
    collision: 'Two agents touched the same file',
    tokens: 'Tokens',
    time: 'Time',
    running: 'Running',
    finished: 'Finished',
    cleanDone: 'Clean done',
    planned: 'Planned',
    empty: 'No subagents yet.',
    round: 'round',
    failed: 'error',
    after: 'after',
    tokensWord: 'tokens',
    agentOne: 'agent',
    agentFew: 'agents',
    agentsCount: 'agents',
    isRunning: 'running',
    isFinished: 'finished',
    isPlanned: 'planned',
    opened: 'Agents panel opened.',
    closed: 'Agents panel closed.',
    done: 'Done',
    plan: 'Plan',
    design: 'Design',
    tasks: 'Tasks',
    review: 'Review',
    busy: 'running',
    ctx: 'ctx',
    details: 'Details',
    lastSeen: 'last sign', canWrite: 'can write', readOnly: 'read-only', cachedWord: 'cached', outputWord: 'output', commandsWord: 'Commands', noteWord: 'Latest note', answerWord: 'Answer', logWord: 'Log',
    lastRequest: 'Last request',
    model: 'Model',
    agentType: 'Agent',
    task: 'Task',
    status: 'Status',
    timeWord: 'Time',
    stepsWord: 'Steps',
    nowWord: 'Now',
    thisRun: 'this run',
    resetsIn: 'resets in',
    whyWord: 'Why this tier',
    resultWord: 'Result',
    verdictWord: 'Verdict',
    filesWord: 'Files',
    stalled: 'stalled',
    noReport: 'no report',
    thinking: 'thinking',
    limitWord: 'limit',
    stoppedWord: 'stopped',
    returnedWord: 'returned',
    ranAs: 'ran as',
    plannedAs: 'planned',
    mainModel: 'main model',
    briefWord: 'Brief',
    answerWord: 'Answer',
    capWord: 'cap',
    capHint: 'Usage at the cap: duo runs one agent at a time and stops escalating at medium',
    role: { 'duo-advisor': 'advisor', 'duo-reviewer': 'reviewer', 'duo-verifier': 'verifier' },
    attention: 'Needs attention',
    groupModels: 'Models',
    groupStages: 'Stages',
    runningNow: 'Running now',
    moreRunning: 'more running',
    startedSoFar: 'started so far',
    nFinished: 'finished',
    totalWord: 'total',
    doneN: 'done',
    failedN: 'failed',
    shareOn: 'of tokens on',
    apiEq: 'API-equivalent',
    tier: { light: 'light', medium: 'medium', careful: 'careful', heavy: 'heavy', fable: 'fable', 'duo-haiku': 'duo-haiku', 'duo-low': 'duo-low', 'duo-medium': 'duo-medium', 'duo-high': 'duo-high', 'duo-xhigh': 'duo-xhigh', 'duo-max': 'duo-max', 'duo-opus': 'duo-opus', 'duo-fable': 'duo-fable', 'duo-advisor': 'duo-advisor', 'duo-reviewer': 'duo-reviewer', 'duo-verifier': 'duo-verifier', other: 'other' },
    effort: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  },
  ru: {
    pane: 'Агенты',
    cost: 'Стоимость',
    limit: 'Расход',
    stepWord: 'шаг',
    stageWord: 'Этап',
    legendWorking: 'работает',
    legendWaiting: 'ждёт',
    legendClash: 'два агента, один файл',
    legendLoop: 'повторяет?',
    legendPulse: 'активность, 5 мин',
    pulse: 'Вызовы за последние 5 минут, столбик на полминуты',
    looping: 'зацикливание?',
    sameFailed: 'один вызов не удался',
    sameFile: 'один файл переписан',
    loopHint: 'Один и тот же вызов снова падает или один файл переписывают снова и снова: стоит проверить, но это не доказательство цикла',
    collision: 'Два агента трогали один файл',
    tokens: 'Токены',
    time: 'Время',
    running: 'Работают',
    finished: 'Завершены',
    cleanDone: 'Убрать готовые',
    planned: 'Запланированы',
    empty: 'Субагентов пока нет.',
    round: 'раунд',
    failed: 'ошибка',
    after: 'после',
    tokensWord: 'токенов',
    agentOne: 'агент',
    agentFew: 'агента',
    agentsCount: 'агентов',
    isRunning: 'работает',
    isFinished: 'завершён',
    isPlanned: 'запланирована',
    opened: 'Панель агентов открыта.',
    closed: 'Панель агентов закрыта.',
    done: 'Готово',
    plan: 'План',
    design: 'Дизайн',
    tasks: 'Задачи',
    review: 'Ревью',
    busy: 'в работе',
    ctx: 'ctx',
    details: 'Детали',
    lastSeen: 'сигнал', canWrite: 'может писать', readOnly: 'только чтение', cachedWord: 'из кэша', outputWord: 'вывод', commandsWord: 'Команды', noteWord: 'Последняя заметка', answerWord: 'Ответ', logWord: 'Журнал',
    lastRequest: 'Последний запрос',
    model: 'Модель',
    agentType: 'Агент',
    task: 'Задача',
    status: 'Статус',
    timeWord: 'Время',
    stepsWord: 'Шаги',
    nowWord: 'Сейчас',
    thisRun: 'этот запуск',
    resetsIn: 'сброс через',
    whyWord: 'Почему этот уровень',
    resultWord: 'Результат',
    verdictWord: 'Вердикт',
    filesWord: 'Файлы',
    stalled: 'завис',
    noReport: 'нет отчёта',
    thinking: 'думает',
    limitWord: 'лимит',
    stoppedWord: 'остановлен',
    returnedWord: 'возвращена',
    ranAs: 'запущен как',
    plannedAs: 'план',
    mainModel: 'осн. модель',
    briefWord: 'Задание',
    answerWord: 'Ответ',
    capWord: 'порог',
    capHint: 'Расход у порога: duo запускает по одному агенту и не повышает уровень выше medium',
    role: { 'duo-advisor': 'советник', 'duo-reviewer': 'ревьюер', 'duo-verifier': 'проверяющий' },
    attention: 'Требуют внимания',
    groupModels: 'Модели',
    groupStages: 'Этапы',
    runningNow: 'Сейчас работают',
    moreRunning: 'ещё работают',
    startedSoFar: 'запущено',
    nFinished: 'завершено',
    totalWord: 'всего',
    doneN: 'готово',
    failedN: 'с ошибкой',
    shareOn: 'токенов на',
    apiEq: 'по ценам API',
    tier: { light: 'light', medium: 'medium', careful: 'careful', heavy: 'heavy', fable: 'fable', 'duo-haiku': 'duo-haiku', 'duo-low': 'duo-low', 'duo-medium': 'duo-medium', 'duo-high': 'duo-high', 'duo-xhigh': 'duo-xhigh', 'duo-max': 'duo-max', 'duo-opus': 'duo-opus', 'duo-fable': 'duo-fable', 'duo-advisor': 'duo-advisor', 'duo-reviewer': 'duo-reviewer', 'duo-verifier': 'duo-verifier', other: 'other' },
    effort: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  },
  he: {
    pane: 'סוכנים',
    cost: 'עלות',
    limit: 'שימוש',
    stepWord: 'שלב',
    stageWord: 'שלב',
    legendWorking: 'עובד',
    legendWaiting: 'ממתין',
    legendClash: 'שני סוכנים, אותו קובץ',
    legendLoop: 'חוזר?',
    legendPulse: 'פעילות, 5 דקות',
    pulse: 'קריאות ב-5 הדקות האחרונות, עמודה לכל חצי דקה',
    looping: 'לולאה?',
    sameFailed: 'אותה קריאה נכשלה',
    sameFile: 'אותו קובץ נכתב',
    loopHint: 'אותה קריאה נכשלת שוב או אותו קובץ נכתב מחדש: שווה לבדוק, לא הוכחה ללולאה',
    collision: 'שני סוכנים נגעו באותו קובץ',
    tokens: 'טוקנים',
    time: 'זמן',
    running: 'פועלים',
    finished: 'הסתיימו',
    cleanDone: 'נקה שהסתיימו',
    planned: 'מתוכננים',
    empty: 'עדיין אין סוכנים.',
    round: 'סבב',
    failed: 'שגיאה',
    after: 'אחרי',
    tokensWord: 'טוקנים',
    agentOne: 'סוכן',
    agentFew: 'סוכנים',
    agentsCount: 'סוכנים',
    isRunning: 'פועל',
    isFinished: 'הסתיים',
    isPlanned: 'מתוכנן',
    opened: 'חלונית הסוכנים נפתחה.',
    closed: 'חלונית הסוכנים נסגרה.',
    done: 'הושלם',
    plan: 'תכנון',
    design: 'עיצוב',
    tasks: 'משימות',
    review: 'בדיקה',
    busy: 'בעבודה',
    ctx: 'הקשר',
    details: 'פרטים',
    lastSeen: 'אות אחרון', canWrite: 'יכול לכתוב', readOnly: 'קריאה בלבד', cachedWord: 'מהמטמון', outputWord: 'פלט', commandsWord: 'פקודות', noteWord: 'הערה אחרונה', answerWord: 'תשובה', logWord: 'יומן',
    lastRequest: 'בקשה אחרונה',
    model: 'מודל',
    agentType: 'סוכן',
    task: 'משימה',
    status: 'סטטוס',
    timeWord: 'זמן',
    stepsWord: 'שלבים',
    nowWord: 'כעת',
    thisRun: 'ההרצה',
    resetsIn: 'איפוס בעוד',
    whyWord: 'למה הרמה הזו',
    resultWord: 'תוצאה',
    verdictWord: 'מסקנה',
    filesWord: 'קבצים',
    stalled: 'תקוע',
    noReport: 'אין דוח',
    thinking: 'חושב',
    limitWord: 'מגבלה',
    stoppedWord: 'נעצר',
    returnedWord: 'הוחזרה',
    ranAs: 'רץ כ־',
    plannedAs: 'תוכנן',
    mainModel: 'מודל ראשי',
    briefWord: 'משימה',
    answerWord: 'תשובה',
    capWord: 'תקרה',
    capHint: 'השימוש בתקרה: duo מריץ סוכן אחד בכל פעם ולא מעלה מעל medium',
    role: { 'duo-advisor': 'יועץ', 'duo-reviewer': 'סוקר', 'duo-verifier': 'מאמת' },
    attention: 'דורשים תשומת לב',
    groupModels: 'מודלים',
    groupStages: 'שלבי עבודה',
    runningNow: 'פועלים עכשיו',
    moreRunning: 'פועלים נוספים',
    startedSoFar: 'הופעלו עד כה',
    nFinished: 'הסתיימו',
    totalWord: 'סך הכול',
    doneN: 'הושלמו',
    failedN: 'נכשלו',
    shareOn: 'מהטוקנים ב־',
    apiEq: 'לפי מחירי API',
    tier: { light: 'קל', medium: 'בינוני', careful: 'זהיר', heavy: 'כבד', fable: 'פייבל', 'duo-haiku': 'duo-haiku', 'duo-low': 'duo-low', 'duo-medium': 'duo-medium', 'duo-high': 'duo-high', 'duo-xhigh': 'duo-xhigh', 'duo-max': 'duo-max', 'duo-opus': 'duo-opus', 'duo-fable': 'duo-fable', 'duo-advisor': 'duo-advisor', 'duo-reviewer': 'duo-reviewer', 'duo-verifier': 'duo-verifier', other: 'אחר' },
    effort: { low: 'נמוך', medium: 'בינוני', high: 'גבוה', xhigh: 'גבוה מאוד', max: 'מקסימלי' },
  },
} as const

// Module scope is fine here: session.start sets it again on every (re)load.
let lang: Lang = 'en'
const tr = () => STRINGS[lang]

// Hebrew draws every row mirrored: crab and title on the right, numbers on the left.
const isRtl = () => lang === 'he'

// Tier and effort words as shown; anything unknown shows as it came.
const tierWord = (tier: string): string => (tr().tier as Record<string, string>)[tier] ?? tier
const effortWord = (effort: string): string => (tr().effort as Record<string, string>)[effort] ?? effort

// "1 agent", "2 агента", "5 агентов": Russian has a third form for 2-4.
export const agentsWord = (n: number): string => {
  const s = tr()
  if (lang === 'ru') {
    const a = n % 10
    const b = n % 100
    return a === 1 && b !== 11 ? s.agentOne : a >= 2 && a <= 4 && (b < 10 || b >= 20) ? s.agentFew : s.agentsCount
  }
  return n === 1 ? s.agentOne : s.agentsCount
}

const isRussian = (v: unknown): boolean => typeof v === 'string' && /^(?:(?:ru|rus)(?![a-z])|russian|рус)/i.test(v.trim())
const isHebrew = (v: unknown): boolean => typeof v === 'string' && /^(?:(?:he|heb|iw)(?![a-z])|hebrew|עברית)/i.test(v.trim())
const langOf = (v: unknown): Lang => (isHebrew(v) ? 'he' : isRussian(v) ? 'ru' : 'en')

async function detectLang($: EngineInterface, option: unknown): Promise<Lang> {
  if (option === 'en' || option === 'ru' || option === 'he') return option
  try {
    const settings = (await $.settings.read()) as Record<string, unknown>
    if (typeof settings.language === 'string' && settings.language.trim()) return langOf(settings.language)
  } catch {
    // No settings: fall through to the locale.
  }
  const locale = (await $.env.get('LC_ALL')) || (await $.env.get('LC_MESSAGES')) || (await $.env.get('LANG'))
  return langOf(locale)
}

// "1 running", "9 running": Russian's verb is plural for every count but 1, 21, 31...
const runningWord = (n: number): string => (lang === 'ru' && !(n % 10 === 1 && n % 100 !== 11) ? 'работают' : tr().isRunning)

// The name a flow has until the orchestrator names the job; it is never shown.
const DEFAULT_TITLE = 'duo-flow'

// What the panel and the bar call the job: the orchestrator's name for it, or else the project folder.
export const shownTitle = (title: string, project: string): string => (title && title !== DEFAULT_TITLE ? title : project)

// What the panel and the bar call the job: a named flow, its name; a flow the panel made itself (no plan was announced),
// the first agent's task; else the project folder.
export const jobTitle = (f: Flow, list: readonly AgentRun[], project: string): string =>
  f.isImplicit ? clip(list[0]?.description?.trim() ?? '', 80) || project : shownTitle(f.title, project)

const blank = (): Flow => ({
  title: DEFAULT_TITLE,
  total: 0,
  done: 0,
  running: 0,
  phase: 'plan',
  isFinished: false,
  tasks: [],
})

const isNewFlow = (prev: Flow | null, input: ProgressInput): boolean =>
  !prev || prev.isFinished || (input.title !== undefined && clip(input.title.trim(), MAX_TITLE) !== prev.title)

// The tool's schema is advice: a field of the wrong type is read as left out.
const cleanInput = (raw: Bag): ProgressInput => {
  const num = (v: unknown): number | undefined => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : Number.NaN
    return Number.isFinite(n) ? n : undefined
  }
  const tasks = Array.isArray(raw.tasks)
    ? raw.tasks
        .filter((t): t is Bag => isBag(t) && isText(t.title))
        .map(t => ({
          title: t.title as string,
          ...(isText(t.tier) ? { tier: t.tier } : {}),
          ...(Array.isArray(t.after) ? { after: t.after as number[] } : {}),
          ...(isText(t.why) ? { why: t.why } : {}),
          ...(typeof t.accepted === 'boolean' ? { accepted: t.accepted } : {}),
          ...(isText(t.stage) ? { stage: t.stage } : {}),
        }))
    : undefined
  return {
    title: isText(raw.title) ? raw.title : undefined,
    total: num(raw.total),
    done: num(raw.done),
    phase: raw.phase as Phase | undefined,
    finished: raw.finished === true || raw.finished === 'true',
    note: isText(raw.note) ? raw.note : undefined,
    tasks,
  }
}

// Only a known tier is kept: the name is later a key into the tier tables.
const tierName = (v: string): string => {
  const t = v.trim().toLowerCase().replace(/^[^:]*:/, '').replace(/^(?:savvy|duo-flow)-(?!duo-)/, '')
  return TIERS.includes(t) ? t : ''
}

// The schema's `plan` is advice: keep only non-empty strings, clipped and capped.
const cleanPlan = (v: unknown): string[] | undefined => {
  if (!Array.isArray(v)) return undefined
  const out = v
    .filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    .slice(0, MAX_PLAN)
    .map(x => clip(x.trim(), MAX_NOTE))
  return out.length ? out : undefined
}

const cleanTasks = (tasks: ProgressInput['tasks']): PlannedTask[] | undefined =>
  tasks
    ?.filter(t => t.title?.trim())
    .slice(0, MAX_TASKS)
    .map(t => ({
      title: (t.title ?? '').trim(),
      tier: tierName(t.tier ?? ''),
      after: (t.after ?? []).filter(n => Number.isInteger(n) && n > 0).slice(0, MAX_AFTER),
      ...(typeof t.why === 'string' && t.why.trim() ? { why: clip(t.why.trim(), MAX_WHY) } : {}),
      ...(typeof t.accepted === 'boolean' ? { accepted: t.accepted } : {}),
      ...stageName(t.stage),
    }))

const stageName = (v: unknown): { stageLabel?: string } => (isText(v) && v.trim() ? { stageLabel: clip(v.trim(), MAX_TITLE) } : {})

// `tasks` replace the list, but a call that only names tasks already in it and sets `accepted` or `why` (never a tier or
// an order) is a patch: the model meant "mark this one accepted", not "the plan is now this one task".
const patchTasks = (current: PlannedTask[], input: ProgressInput['tasks']): PlannedTask[] | undefined => {
  if (!input?.length || !current.length) return undefined
  const byTitle = new Map<string, NonNullable<ProgressInput['tasks']>[number]>()
  for (const t of input) {
    const key = norm(t.title ?? '')
    if (!key || t.tier !== undefined || t.after !== undefined || !current.some(c => norm(c.title) === key)) return undefined
    byTitle.set(key, t)
  }
  return current.map(c => {
    const t = byTitle.get(norm(c.title))
    if (!t) return c
    return {
      ...c,
      ...(typeof t.why === 'string' && t.why.trim() ? { why: clip(t.why.trim(), MAX_WHY) } : {}),
      ...(typeof t.accepted === 'boolean' ? { accepted: t.accepted } : {}),
      ...stageName(t.stage),
    }
  })
}

// A task keeps its stage by title. Titles new to a call open one new stage per call; tasks that share a `stage` label
// share a stage whenever they were added; a first label on a stage that has none names it.
const labelKey = (s: string): string => norm(s) || s.toLowerCase()
export const stageTasks = (prev: readonly PlannedTask[], tasks: readonly PlannedTask[], stageAt: readonly number[], at: number): { tasks: PlannedTask[]; stageAt: number[] } => {
  const old = new Map(prev.map(t => [norm(t.title), t]))
  const byLabel = new Map<string, number>()
  const named = new Set<number>()
  for (const t of prev) {
    if (!t.stageLabel) continue
    if (!byLabel.has(labelKey(t.stageLabel))) byLabel.set(labelKey(t.stageLabel), t.stage ?? 1)
    named.add(t.stage ?? 1)
  }
  let last = Math.max(0, stageAt.length, ...prev.map(t => t.stage ?? 1))
  const times = Array.from({ length: last }, (_, i) => stageAt[i] ?? 0)
  const open = (): number => {
    times.push(at)
    return ++last
  }
  let unnamed: number | undefined
  const out = tasks.map(t => {
    const seen = old.get(norm(t.title))
    const kept = seen ? (seen.stage ?? 1) : undefined
    const given = t.stageLabel
    let stage = given ? byLabel.get(labelKey(given)) : undefined
    if (stage === undefined && kept !== undefined && (!given || given === seen?.stageLabel || !named.has(kept))) stage = kept
    if (stage === undefined) stage = given ? open() : (unnamed ??= open())
    if (given) {
      byLabel.set(labelKey(given), stage)
      named.add(stage)
    }
    const name = given ?? seen?.stageLabel
    return { ...t, stage, ...(name ? { stageLabel: name } : {}) }
  })
  return { tasks: out, stageAt: times }
}

const merge = (prev: Flow | null, input: ProgressInput, at = 0): Flow => {
  // A new title means a new flow: never carry counters over from an earlier one.
  const isNew = isNewFlow(prev, input) || !prev
  const base = isNew ? blank() : { ...blank(), ...prev }
  const sent = (isNew ? undefined : patchTasks(base.tasks, input.tasks)) ?? cleanTasks(input.tasks)
  const staged = sent ? stageTasks(base.tasks, sent, base.stageAt ?? [], at) : undefined
  const tasks = staged?.tasks ?? base.tasks
  const total = Math.min(MAX_TASKS, Math.max(0, Math.round(input.total ?? (input.tasks ? tasks.length : base.total))))
  const done = Math.min(total || Infinity, Math.max(0, Math.round(input.done ?? base.done)))
  const phase = input.phase && PHASES.includes(input.phase) ? input.phase : base.phase
  // Left out keeps the last note; an empty one clears it.
  const note = typeof input.note === 'string' ? clip(input.note.trim(), MAX_NOTE) : base.note
  const { note: _old, ...kept } = base
  return {
    ...kept,
    ...(note ? { note } : {}),
    title: clip(input.title?.trim() || base.title, MAX_TITLE),
    total,
    done,
    phase: input.finished ? 'close' : phase,
    isFinished: input.finished === true,
    tasks,
    ...(staged ? { stageAt: staged.stageAt } : {}),
  }
}

const label = (f: Flow): string => {
  const s = tr()
  if (f.isFinished) return s.done
  if (f.phase === 'plan') return s.plan
  if (f.phase === 'design') return s.design
  const count = f.total ? `${f.done}/${f.total}` : `${f.running} ${s.busy}`
  return `${f.phase === 'review' ? s.review : s.tasks} ${count}`
}

const ratio = (f: Flow): number => (f.isFinished ? 1 : f.total ? f.done / f.total : 0)

// Deterministic noise so the dither does not shimmer between redraws.
const noise = (x: number, y: number): number => {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453
  return s - Math.floor(s)
}

// The whole row is one SVG: the desktop wraps sibling elements onto new lines,
// so title, bar, percent and the crab live in one drawing; only the count and
// the dismiss are Buttons beside it.
const H = 22
const BAR_H = 16
const CRAB_W = 26
// The crab's drawing grid is 30 units wide, props included.
const CRAB_BOX = 30
const CELL = 3
const FONT = "-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',sans-serif"

const xml = (s: string): string =>
  s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)

const clip = (s: string, max: number): string => (s.length > max ? s.slice(0, Math.max(1, max - 1)) + '…' : s)

// CJK, fullwidth forms and emoji advance about 1em; at 0.56em a Chinese title was sized at half its width and the bar drew over it.
// 中日韩文字、全角标点和 emoji 约占 1em；按 0.56em 算时中文标题宽度被低估近一半，进度条会压到标题上。
const WIDE =
  /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF01-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u

// Rough advance of system UI text, in em; good enough to size the title's slot.
const charEm = (ch: string): number =>
  WIDE.test(ch) ? 1 : /[\s.,:;'|!il1()[\]]/.test(ch) ? 0.3 : /[A-ZА-ЯЁmwшщжюМШЩЖЮ@%]/.test(ch) ? 0.72 : 0.56

const textWidth = (s: string, size: number): number => [...s].reduce((w, ch) => w + charEm(ch) * size, 0)

// Cuts `s` to fit `maxW` pixels, with an ellipsis when it had to cut.
const fitText = (s: string, size: number, maxW: number): string => {
  if (textWidth(s, size) <= maxW) return s
  let out = ''
  for (const ch of s) {
    if (textWidth(out + ch + '…', size) > maxW) break
    out += ch
  }
  return out + '…'
}

export const baseOf = (list: readonly Limit[]): RunBase => {
  const out: Partial<Record<'five_hour' | 'seven_day', number>> = {}
  for (const [kind] of WINDOWS) {
    const l = list.find(x => x.kind === kind)
    if (l && Number.isFinite(l.percentUsed)) out[kind as 'five_hour' | 'seven_day'] = l.percentUsed
  }
  return Object.keys(out).length ? out : null
}

// What the run used per window, in points; a window that reset mid-run (now below the base) is left out.
export const runDelta = (base: RunBase, list: readonly Limit[]): { short: string; pct: number }[] =>
  WINDOWS.flatMap(([kind, short]) => {
    const b = base?.[kind as 'five_hour' | 'seven_day']
    const l = list.find(x => x.kind === kind)
    if (b === undefined || !l || !Number.isFinite(l.percentUsed) || l.percentUsed < b) return []
    return [{ short, pct: Math.round((l.percentUsed - b) * 10) / 10 }]
  })

const fmtPct = (n: number): string => `${Number.isInteger(n) ? n : n.toFixed(1)}%`

// The sentence the progress tool hands the orchestrator when the flow closes.
export const runSentence = (d: readonly { short: string; pct: number }[]): string =>
  d.length ? ` This run used ${d.map(x => `${fmtPct(x.pct)} of the ${x.short === '5h' ? '5-hour window' : 'weekly window'}`).join(' and ')}.` : ''

// The 5-hour usage for the band, else the weekly one; with a base, what the run added.
export const usageShort = (list: readonly Limit[], base: RunBase = null): string => {
  for (const [kind, short] of WINDOWS) {
    const l = list.find(x => x.kind === kind)
    if (!l || !Number.isFinite(l.percentUsed)) continue
    const used = runDelta(base, list).find(d => d.short === short)
    return `${short} ${Math.round(l.percentUsed)}%${used && used.pct > 0 ? ` (+${fmtPct(used.pct)})` : ''}`
  }
  return ''
}

export const rowSvg = (f: Flow, W: number, isWorking: boolean, usage = '', alert = ''): string => {
  // The title takes what it needs, up to 40% of the row; the bar takes the rest.
  const title = fitText(f.title, 13, Math.max(60, W * 0.4))
  const BAR_X = Math.round(16 + textWidth(title, 13) + 12)
  const percent = `${Math.round(ratio(f) * 100)}%`
  // The pill already says where the flow stands, so with a usage reading the right side is only usage, named: a bare "100%" next to it reads as usage.
  const tail = [alert, usage ? `${tr().limit} ${usage}` : percent].filter(Boolean).join(' · ')
  const BAR_W = Math.max(60, W - BAR_X - Math.max(56, Math.ceil(textWidth(tail, 12.5)) + 26) - CRAB_W)
  const color = f.isFinished ? DONE : ACCENT
  const y0 = (H - BAR_H) / 2
  const fillW = Math.round(BAR_W * ratio(f))
  const runW = f.total ? Math.round((BAR_W * Math.min(f.total, f.done + f.running)) / f.total) : 0
  // Positions are worked out left to right; right to left mirrors each box
  // inside the bar (`bx`) and across the row (`rx`). Text is never mirrored.
  const rtl = isRtl()
  const bx = (x: number, w: number): number => (rtl ? BAR_W - x - w : x)
  const rx = (x: number, w: number): number => (rtl ? W - x - w : x)

  // Dithered fill: sparse at the start, dense toward the head.
  const dots: string[] = []
  const cols = Math.floor(fillW / CELL)
  const rows = Math.floor(BAR_H / CELL)
  for (let c = 0; c < cols; c++) {
    const density = 0.35 + 0.6 * Math.pow(c / Math.max(1, cols), 1.2)
    for (let r = 0; r < rows; r++) {
      if (noise(c, r) < density) dots.push(`<rect class="t${Math.floor(noise(r, c) * 4)}" x="${bx(c * CELL + 1, 2)}" y="${r * CELL + 1}" width="2" height="2"/>`)
    }
  }
  // Handed to workers, not yet accepted: a faint second layer.
  const faint: string[] = []
  for (let c = cols; c < Math.floor(runW / CELL); c++) {
    for (let r = 0; r < rows; r++) {
      if (noise(c + 7, r + 3) < 0.2) faint.push(`<rect class="t${Math.floor(noise(r + 5, c) * 4)}" x="${bx(c * CELL + 1, 1.7)}" y="${r * CELL + 1}" width="1.7" height="1.7"/>`)
    }
  }

  const ticks: string[] = []
  for (let i = 1; i < f.total; i++) {
    const x = Math.round((BAR_W * i) / f.total)
    if (x > fillW + 4) ticks.push(`<rect x="${bx(x, 1.5)}" y="${BAR_H / 2 - 4}" width="1.5" height="8" rx="0.75"/>`)
  }

  const text = label(f)
  const pillW = Math.round(18 + text.length * 6.6)
  const pillX = bx(Math.max(0, Math.min(BAR_W - pillW, fillW - pillW)), pillW)
  // `direction="rtl"` puts Hebrew words and numbers in reading order; `start` is then the right edge.
  const titleAt = rtl ? `x="${W - 16}" direction="rtl" text-anchor="start"` : 'x="16"'
  const percentAt = rtl ? `x="${CRAB_W + 6}" y="${H / 2 + 4.5}"` : `x="${W - CRAB_W - 6}" y="${H / 2 + 4.5}" text-anchor="end"`
  const crabW = CRAB_BOX * 0.8

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>
.t{fill:#1f1f1f}.m{fill:#666666}.k{fill:#e4e4e2}.tk{fill:#7a7a76}
@media (prefers-color-scheme: dark){.t{fill:#ececec}.m{fill:#a6a6a6}.k{fill:#2c2c2c}.tk{fill:#8a8a8a}}
/* Pixels twinkle in four out-of-phase groups; a finished bar settles to a slow glow. */
.t0,.t1,.t2,.t3{animation:tw ${f.isFinished ? 3.2 : 2.2}s ease-in-out infinite}
.t1{animation-duration:${f.isFinished ? 3.8 : 2.8}s;animation-delay:-.7s}.t2{animation-duration:${f.isFinished ? 4.4 : 1.9}s;animation-delay:-1.3s}.t3{animation-duration:${f.isFinished ? 3.5 : 3.3}s;animation-delay:-.4s}
@keyframes tw{0%,100%{opacity:1}50%{opacity:${f.isFinished ? 0.8 : 0.3}}}
@media (prefers-reduced-motion: reduce){.t0,.t1,.t2,.t3{animation:none}}
</style>
<defs><clipPath id="c"><rect x="0" y="0" width="${BAR_W}" height="${BAR_H}" rx="${BAR_H / 2}"/></clipPath></defs>
<circle cx="${rtl ? W - 5 : 5}" cy="${H / 2}" r="4" fill="${color}"/>
<text class="t" ${titleAt} y="${H / 2 + 4.5}" font-family="${FONT}" font-size="13" font-weight="500">${xml(title)}</text>
<g transform="translate(${rx(BAR_X, BAR_W)},${y0})">
<rect class="k" width="${BAR_W}" height="${BAR_H}" rx="${BAR_H / 2}"/>
<g clip-path="url(#c)">
<g fill="${color}">${dots.join('')}</g>
<g fill="${color}" opacity="0.45">${faint.join('')}</g>
<g class="tk">${ticks.join('')}</g>
</g>
<rect x="${pillX}" width="${pillW}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${color}"/>
<text x="${pillX + pillW / 2}" y="${BAR_H / 2 + 4}" text-anchor="middle"${rtl ? ' direction="rtl"' : ''} font-family="${FONT}" font-size="11" font-weight="600" fill="${inkOn(color)}">${xml(text)}</text>
</g>
<text class="m" ${percentAt} font-family="${FONT}" font-size="12.5" font-variant-numeric="tabular-nums">${xml(tail)}</text>
${CRAB_CSS}${crab(rx(W - CRAB_W + 1, crabW), 0, 'other', false, isWorking, 0.8, rtl)}
</svg>`
}

const barText = (f: Flow, width: number): string => {
  const filled = Math.round(width * ratio(f))
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

// ---------------------------------------------------------------------------
// Agents panel: every subagent of the session, plus the tasks the flow planned.

const TIER_COLOR: Record<string, string> = {
  fable: '#7F77DD',
  heavy: '#D85A30',
  careful: '#BA7517',
  medium: '#378ADD',
  light: '#1D9E75',
  'duo-haiku': '#8AD9B8',
  'duo-low': '#5DCAA5',
  'duo-medium': '#6AAAE8',
  'duo-high': '#D4A24C',
  'duo-xhigh': '#E8825A',
  'duo-max': '#9D96E8',
  'duo-opus': '#B54FD6',
  'duo-fable': '#4B3FD1',
  'duo-advisor': '#E05297',
  'duo-reviewer': '#C9444A',
  'duo-verifier': '#3FA6A0',
  other: '#888780',
}

// What each duo-flow tier runs on, for planned tasks that have no run yet.
const colorOf = (tier: string): string => TIER_COLOR[tier] ?? '#888780'

const TIER_MODEL: Record<string, [model: string, effort: string]> = {
  fable: ['Fable', 'high'],
  heavy: ['Opus', 'xhigh'],
  careful: ['Opus', 'high'],
  medium: ['Opus', 'medium'],
  light: ['Opus', 'low'],
  'duo-haiku': ['Haiku', 'low'],
  'duo-low': ['Sonnet', 'low'],
  'duo-medium': ['Sonnet', 'medium'],
  'duo-high': ['Sonnet', 'high'],
  'duo-xhigh': ['Sonnet', 'xhigh'],
  'duo-max': ['Sonnet', 'max'],
  'duo-opus': ['Opus', 'xhigh'],
  'duo-fable': ['Fable', 'high'],
  'duo-advisor': ['Fable', 'high'],
  'duo-reviewer': ['Fable', 'high'],
  'duo-verifier': ['Sonnet', 'medium'],
}

// "Opus · xhigh", with the effort word in the panel's language; '' for an unknown tier.
const tierModel = (tier: string): string => {
  const m = TIER_MODEL[tier]
  return m ? `${m[0]} · ${effortWord(m[1])}` : ''
}

// The effort a run is known to use: the one the host reported, or until its first turn step the tier's own.
const effortOf = (a: AgentRun): string | undefined => a.effort ?? TIER_MODEL[tierOf(a.type)]?.[1]

// What a card says: "Sonnet 5.5 · low", with the tier's effort before the host has reported one.
const cardModel = (a: AgentRun): string => {
  const e = effortOf(a)
  return e ? `${modelName(a.model)} · ${effortWord(e)}` : modelName(a.model)
}

// What the tier is meant to run on ("Sonnet · medium"), when the host says the run got another model or effort; '' when it matches or is not known.
const plannedModel = (a: AgentRun): string => {
  const tier = tierOf(a.type)
  const plan = TIER_MODEL[tier]
  if (!plan || !a.model) return ''
  const family = (modelName(a.model).split(' ')[0] ?? '').toLowerCase()
  const want = plan[0].toLowerCase()
  const sameModel = family === want || (want === 'fable' && family === 'mythos')
  return sameModel && (!a.effort || a.effort === plan[1]) ? '' : tierModel(tier)
}

// " · main model" after the model of a run that was given no model and runs on the main session's; else ''. The model
// comes first, so a line cut short loses the mark before the name.
const mainMark = (a: AgentRun): string => (a.mainModel ? ` · ${tr().mainModel}` : '')
// Dropped for good once the run reports another model: it does not come back if the run returns to the main one.
const keptMain = (main: string | undefined, model: string): string | undefined => (main && modelName(model) === modelName(main) ? main : undefined)

// "Opus 5.5 · low" for a run, or just the model when no effort was seen.
const runModel = (a: AgentRun): string => (a.effort ? `${modelName(a.model)} · ${effortWord(a.effort)}` : modelName(a.model))

// USD per million tokens: input, output, cache read, cache write. The first row that
// matches a model id wins, so a release sits above its family.
// The engine reports tokens, not money, so the panel's cost is an estimate. It reports
// one cache-write count with no split by lifetime; writes are priced at the 1-hour
// rate (2x input), which is what Claude Code writes on a subscription.
type Price = [input: number, output: number, cacheRead: number, cacheWrite: number]

const PRICES: [RegExp, Price][] = [
  [/(fable|mythos)-5-2(?!\d)/, [8, 40, 0.2, 16]],
  [/(fable|mythos)-5-1/, [10, 50, 0.25, 20]],
  [/fable|mythos/, [10, 50, 1, 20]],
  [/opus-5-5/, [4, 20, 0.2, 8]],
  [/opus/, [5, 25, 0.5, 10]],
  [/sonnet-5-5/, [2, 10, 0.1, 4]],
  [/sonnet-5/, [2, 10, 0.2, 4]],
  [/sonnet/, [3, 15, 0.3, 6]],
  [/haiku-5-5/, [0.1, 0.5, 0.01, 0.2]],
  [/haiku/, [1, 5, 0.1, 2]],
]

// Haiku 5.5 is priced by prompt length: a request whose prompt (input, cache reads and
// cache writes together) is over 100,000 tokens pays these prices instead.
const HAIKU_LONG_PROMPT = 100_000
const HAIKU_LONG: Price = [0.5, 2.5, 0.05, 1]

type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

const priceOf = (model: string, prompt: number): Price => {
  const id = model.toLowerCase()
  if (prompt > HAIKU_LONG_PROMPT && /haiku-5-5/.test(id)) return HAIKU_LONG
  return PRICES.find(([re]) => re.test(id))?.[1] ?? [4, 20, 0.2, 8]
}

// `isRequest` says the usage is one model request, which is what a prompt-length price
// is set by; a turn's sum is priced at the model's ordinary prices.
const costOf = (model: string, u: Usage, isRequest: boolean): number => {
  const prompt = isRequest ? (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) : 0
  const [i, o, r, w] = priceOf(model, prompt)
  return (
    ((u.input_tokens || 0) * i +
      (u.output_tokens || 0) * o +
      (u.cache_read_input_tokens || 0) * r +
      (u.cache_creation_input_tokens || 0) * w) /
    1e6
  )
}

// Haiku 4.5 and the Claude 3 models have a 200K window; the rest, Haiku 5.5 included, 1M.
const windowOf = (model: string): number => (/haiku-4|claude-3/i.test(model) ? 200_000 : 1_000_000)

// `duo-flow-careful`, `duo-flow:duo-flow-careful` (or the legacy `savvy-careful`), `duo-high` or `duo:duo-high` (plugin-prefixed when the agents ship in a plugin).
const bareType = (type: string): string => type.replace(/^[^:]*:/, '')
const isPipelineAgent = (type: string): boolean => /^(?:savvy|duo)-/.test(bareType(type))
// The checkers (advisor, reviewer, verifier): read-only agents that think long between calls and whose answers carry a verdict.
const isGateType = (type: string): boolean => typeof type === 'string' && /^duo-(?:advisor|reviewer|verifier)$/.test(bareType(type))
// The advisor and the reviewer have a restricted tool list without `step`; the verifier's has it.
const hasNoStepTool = (type: string): boolean => typeof type === 'string' && /^duo-(?:advisor|reviewer)$/.test(bareType(type))
// The host names a run by `agentId`; when it gave none at spawn the row's own id (the tool_use_id) stands in for it.
const isRun = (a: AgentRun, agentId: string): boolean => a.agentId === agentId || a.id === agentId
// A worker that ended with reason 'answer' but an empty answer: done, yet it reported nothing. Kept beside AgentRun, not in its type.
type RunFlags = AgentRun & { noReport?: boolean; limited?: boolean; stopped?: boolean; apiError?: string; adopted?: boolean; staleStop?: boolean }
export const hasNoReport = (a: AgentRun): boolean => a.status === 'done' && (a as RunFlags).noReport === true
// A run that stopped because the subscription limit was reached: it is `failed` for the engine, but not a fault of the agent.
export const isLimited = (a: AgentRun): boolean => a.status === 'failed' && (a as RunFlags).limited === true
// A run the user interrupted: `failed` for the engine, but not a fault of the agent, and nothing to retry on its own.
export const isStopped = (a: AgentRun): boolean => a.status === 'failed' && (a as RunFlags).stopped === true
// Windows named for one model family ("seven_day_opus", an assumed name: nothing in this repo or its types lists the host's kinds) only
// explain the errors of that family's agents. Any other kind, and a run whose model is not known, takes any full window. The scale is
// 0-100, as the usage tool and every reading here has it.
const MODEL_KIND = /^(?:five_hour|seven_day)_(opus|sonnet|haiku|fable|mythos)$/
const isFull = (l: Limit, nowMs: number, model: string): boolean => {
  if (!Number.isFinite(l.percentUsed) || l.percentUsed < 100) return false
  // A window whose reset time has passed is empty again, whatever the last reading said.
  const resets = l.resetsAt ? Date.parse(l.resetsAt) : Number.NaN
  if (Number.isFinite(resets) && resets <= nowMs) return false
  const only = MODEL_KIND.exec(l.kind)?.[1]
  return !only || !model || new RegExp(only === 'fable' || only === 'mythos' ? 'fable|mythos' : only).test(model.toLowerCase())
}
// Whether a run stopped at a usage limit. `turn.complete` says only that an API error ended the turn (`reason: 'error'`);
// the kind of error is the one `classic.StopFailure` named (`apiError`). When none was named, or it is 'unknown', a full
// window explains the error. `nowMs` (0: not known, so no window counts as reset) and the agent's `model` are for that check.
export const endedByLimit = (e: { reason?: string; isAborted?: boolean }, lim: readonly Limit[], nowMs = 0, model = '', apiError?: string): boolean => {
  if (e.reason !== 'error' || e.isAborted) return false
  if (apiError && apiError !== 'unknown') return apiError === 'rate_limit'
  return lim.some(l => isFull(l, nowMs, model))
}
// A leg that failed before its API error was named may still get that report after the agent went on: the next one
// to reach the running row is then the old one's.
const awaitsStop = (a: RunFlags): true | undefined => (a.status === 'failed' && !a.stopped && !a.apiError) || undefined
// The original flow's workers are `duo-flow-<tier>` (formerly `savvy-<tier>`); duo's own are `duo-<tier>`.
const flowTier = (bare: string): string | null => (bare.startsWith('duo-flow-') ? bare.slice(9) : bare.startsWith('savvy-') ? bare.slice(6) : null)
const tierOf = (type: string): string => {
  const bare = bareType(type)
  const flow = flowTier(bare.toLowerCase())
  const t = flow ?? bare.toLowerCase()
  return Object.hasOwn(TIER_COLOR, t) && isPipelineAgent(bare) && (flow !== null ? !t.startsWith('duo-') : t.startsWith('duo-')) ? t : 'other'
}

const modelName = (id: string): string => {
  const m = /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(id)
  const [, family = '', major = '', minor] = m ?? []
  if (!family) return id.replace(/^claude-/, '').replace(/\[.*\]$/, '') || '—'
  return `${family.charAt(0).toUpperCase()}${family.slice(1).toLowerCase()} ${major}${minor ? '.' + minor : ''}`
}

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

const fmtTokens = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${Math.round(n)}`

const fmtCost = (usd: number): string => `$${usd < 10 ? usd.toFixed(2) : usd.toFixed(1)}`

const fmtTime = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

const elapsed = (a: AgentRun, at: number): number => (a.endedAt ?? Math.max(at, a.startedAt)) - a.startedAt

type Planned = PlannedTask & { n: number }

const plannedOf = (f: Flow | null, list: AgentRun[]): Planned[] => {
  if (!f || f.isFinished) return []
  const started = new Set(list.map(a => norm(a.description)))
  return (f.tasks ?? []).map((t, i) => ({ ...t, n: i + 1 })).filter(t => !started.has(norm(t.title)))
}

const totals = (list: AgentRun[], at: number) => {
  const cost = list.reduce((s, a) => s + a.costUsd, 0)
  const tokens = list.reduce((s, a) => s + a.tokens, 0)
  const start = Math.min(...list.map(a => a.startedAt))
  const end = Math.max(...list.map(a => a.endedAt ?? Math.max(at, a.startedAt)))
  return { cost, tokens, time: list.length ? end - start : 0 }
}

// --- grouped view: a big fan-out (many workers sharing a `stage:name` label) is
// shown per stage, not per agent. The engine reports no workflow phase, so the
// label prefix is the only grouping signal there is.

export const GROUP_THRESHOLD = 8
export const isGrouped = (count: number): boolean => count > GROUP_THRESHOLD

// The view changes at more than GROUP_THRESHOLD agents and changes back only at GROUP_LEAVE or fewer, so a count
// hovering around the edge does not make the panel jump back and forth.
export const GROUP_LEAVE = 5
export const nextView = (current: 'detail' | 'grouped' | undefined, count: number): 'detail' | 'grouped' => {
  if ((current ?? 'detail') === 'detail') return count > GROUP_THRESHOLD ? 'grouped' : 'detail'
  return count <= GROUP_LEAVE ? 'detail' : 'grouped'
}

// A failed run that a later run of the same task (same title) followed has been retried: the cards fade it and
// leave it out of the legend, so the counts and the warning band leave it out too. A run that started while the
// failed one was still going is a parallel one, not its retry.
export const isSuperseded = (a: AgentRun, list: readonly AgentRun[]): boolean => {
  const key = norm(a.description)
  const end = a.endedAt ?? a.startedAt
  return a.status === 'failed' && key !== '' && list.some(q => q.id !== a.id && norm(q.description) === key && q.startedAt > a.startedAt && q.startedAt >= end)
}

// The agents that need a look: failed ones first, then running ones with no sign of life, the longest quiet first.
export const MAX_NEEDS = 3
export type Need = { a: AgentRun; kind: 'failed' | 'limited' | 'noreport' | 'stalled' }
export const needsOf = (list: readonly AgentRun[], at: number): Need[] => {
  const quiet = (a: AgentRun): number => at - (a.lastAt ?? a.startedAt)
  const failed = list.filter(a => a.status === 'failed' && !isStopped(a) && !isSuperseded(a, list)).map((a): Need => ({ a, kind: isLimited(a) ? 'limited' : 'failed' }))
  const silent = list.filter(hasNoReport).map((a): Need => ({ a, kind: 'noreport' }))
  const stalled = list.filter(a => isStalled(a, at)).sort((x, y) => quiet(y) - quiet(x)).map((a): Need => ({ a, kind: 'stalled' }))
  return [...failed, ...silent, ...stalled]
}

// 'truth:A10' -> 'truth'. No usable prefix -> 'other'.
export const groupKey = (description: string): string => {
  const i = (description ?? '').indexOf(':')
  if (i <= 0) return 'other'
  const key = description.slice(0, i).trim().toLowerCase()
  return key.length >= 1 && key.length <= 24 ? key : 'other'
}

export type Group = { key: string; agents: AgentRun[]; done: number; running: number; failed: number; limited: number; stopped: number; fails: number; model: string }

const mostCommon = (xs: string[]): string => {
  const n = new Map<string, number>()
  for (const x of xs) n.set(x, (n.get(x) ?? 0) + 1)
  let best = ''
  let max = 0
  for (const [x, c] of n) if (c > max) [best, max] = [x, c]
  return best
}

// Groups in order of their earliest start; ties keep the order the agents came in.
export const groupAgents = (list: AgentRun[]): Group[] => {
  const by = new Map<string, AgentRun[]>()
  for (const a of list) {
    const k = groupKey(a.description)
    const group = by.get(k)
    if (group) group.push(a)
    else by.set(k, [a])
  }
  return [...by.entries()]
    .map(([key, agents]) => ({
      key,
      agents,
      done: agents.filter(a => a.status === 'done').length,
      running: agents.filter(a => a.status === 'running').length,
      failed: agents.filter(a => a.status === 'failed' && !isLimited(a) && !isStopped(a) && !isSuperseded(a, list)).length,
      limited: agents.filter(a => isLimited(a) && !isSuperseded(a, list)).length,
      stopped: agents.filter(a => isStopped(a) && !isSuperseded(a, list)).length,
      // Finished, but the checker said FAIL: the stage is not green.
      fails: agents.filter(a => a.verdict === 'fail').length,
      model: mostCommon(agents.map(runModel)),
      first: Math.min(...agents.map(a => a.startedAt)),
    }))
    .sort((a, b) => a.first - b.first)
    .map(({ first: _first, ...g }) => g)
}

// `limited` (stopped by a usage limit) and `stopped` (interrupted by the user) are counted apart from `failed`, and only shown when there is one.
export const tally = (
  list: AgentRun[],
): { total: number; running: number; failed: number; done: number; finished: number; limited?: number; stopped?: number } => {
  const running = list.filter(a => a.status === 'running').length
  // A retried run is faded on its card: it is not counted as a fault or a limit stop any more.
  const ended = list.filter(a => a.status === 'failed' && !isSuperseded(a, list))
  const limited = ended.filter(isLimited).length
  const stopped = ended.filter(isStopped).length
  const failed = ended.length - limited - stopped
  return { total: list.length, running, failed, done: list.filter(a => a.status === 'done').length, finished: list.length - running, ...(limited ? { limited } : {}), ...(stopped ? { stopped } : {}) }
}

// Unknown models get a warm taupe, not the grey of secondary text.
const MODEL_COLORS: Record<string, string> = { opus: '#8E78FF', sonnet: '#F07A3E', haiku: '#2FA67A', fable: '#7F77DD', mythos: '#7F77DD' }
export const modelColor = (name: string): string => MODEL_COLORS[name.split(' ')[0]?.toLowerCase() ?? ''] ?? '#9C8F7E'
const MODEL_NAME_MAX = 22

export type ModelRow = { name: string; agents: number; tokens: number; pct: number; color: string }

// Per model: agents, tokens and share of tokens (share of agents while no tokens are counted yet).
export const modelMix = (list: AgentRun[]): { rows: ModelRow[]; isMixed: boolean; top: ModelRow | undefined } => {
  const by = new Map<string, { agents: number; tokens: number }>()
  for (const a of list) {
    const name = modelName(a.model)
    const m = by.get(name) ?? { agents: 0, tokens: 0 }
    by.set(name, { agents: m.agents + 1, tokens: m.tokens + a.tokens })
  }
  const sumTokens = [...by.values()].reduce((s, m) => s + m.tokens, 0)
  const sumAgents = list.length
  const rows = [...by.entries()]
    .map(([name, m]) => ({
      name,
      ...m,
      pct: Math.round(100 * (sumTokens ? m.tokens / sumTokens : sumAgents ? m.agents / sumAgents : 0)),
      color: modelColor(name),
    }))
    .sort((a, b) => b.tokens - a.tokens || b.agents - a.agents)
  return { rows, isMixed: rows.length > 1, top: rows[0] }
}

// Stage keyword -> costume; a key matches a keyword or starts with it ("reviewer", "truth2").
const STAGE_COSTUMES: [costume: string, words: string[]][] = [
  ['wizard', ['plan', 'advisor']],
  ['monocle', ['review', 'reviewer']],
  ['detective', ['truth', 'verify', 'verifier', 'check', 'test']],
  ['judge', ['value', 'judge', 'rank']],
  ['hardhat', ['risk', 'security', 'audit']],
  ['explorer', ['map', 'explore', 'scout', 'find', 'search', 'scan']],
  ['bulb', ['ideate', 'brainstorm', 'design']],
  ['quill', ['synthesize', 'write', 'summary', 'translat', 'draft', 'copy']],
  ['rocket', ['deploy', 'release', 'ship', 'launch']],
  ['robot', ['build', 'compile', 'generate', 'codegen']],
  ['scientist', ['research', 'analy', 'investigate', 'study']],
  ['artist', ['ui', 'visual', 'style', 'render', 'css', 'image', 'photo', 'icon', 'alt']],
  ['ninja', ['perf', 'optimi', 'speed', 'fast', 'bench']],
  ['doctor', ['fix', 'debug', 'repair', 'patch', 'bug']],
  ['librarian', ['docs', 'readme', 'document']],
  ['viking', ['migrat', 'refactor', 'move']],
  ['cleaner', ['lint', 'clean', 'prune', 'tidy', 'format']],
  ['cyborg', ['guard', 'enforce', 'policy', 'compliance', 'protect', 'auth']],
  ['thunder', ['lightning', 'storm', 'async', 'parallel', 'concurren']],
  ['fireninja', ['hotfix', 'urgent', 'incident', 'burn']],
  ['iceninja', ['freeze', 'cache', 'cold', 'archive', 'snapshot']],
]
export const stageCostume = (key: string): string => {
  const k = key.toLowerCase()
  return STAGE_COSTUMES.find(([, words]) => words.some(w => k === w || k.startsWith(w)))?.[0] ?? 'other'
}
// A card's crab: the roles keep theirs (reviewer, verifier, advisor, opus); otherwise the label prefix, then the first
// word of the title that names a costume, then the agent type's own.
const ROLE_AGENT = /^(?:[^:]*:)?duo-(?:advisor|reviewer|verifier|opus)$/
export const cardCostume = (title: string, type: string, fallback: string): string => {
  if (ROLE_AGENT.test(type)) return costumeOf(type) !== 'other' ? costumeOf(type) : fallback
  const byPrefix = stageCostume(groupKey(title))
  if (byPrefix !== 'other') return byPrefix
  for (const w of title.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    const c = w ? stageCostume(w) : 'other'
    if (c !== 'other') return c
  }
  return fallback
}
// Which Codex icon a job wears: from the same title words as the crabs' costumes, grouped; a review job is a review.
const CODEX_LOOKS: [look: string, costumes: string[]][] = [
  ['codex-review', ['monocle', 'judge']],
  ['codex-check', ['detective', 'cyborg', 'hardhat']],
  ['codex-fix', ['doctor', 'fireninja', 'viking', 'cleaner']],
  ['codex-write', ['robot', 'quill', 'librarian', 'bulb', 'artist']],
  ['codex-search', ['explorer', 'scientist', 'wizard']],
  ['codex-ship', ['rocket']],
]
export const codexCostume = (title: string, model: string): string => {
  if (model === 'Codex review') return 'codex-review'
  if (/\b(?:gates?|verif\w*)\b/i.test(title)) return 'codex-check'
  const c = cardCostume(title, CODEX_TYPE, 'other')
  return CODEX_LOOKS.find(([, costumes]) => costumes.includes(c))?.[0] ?? 'codex'
}
// Cards that wear the same costume still tell apart by the colour of the crab.
const CRAB_TINTS = ['#D97757', '#4F9BD9', '#3FA796', '#9B7BDB', '#E0679A', '#D9A82B']

export const STAGE_COSTUME_NAMES: string[] = STAGE_COSTUMES.map(([c]) => c)

// --- desktop drawings: each row is one SVG, as the band above the prompt is.

// The pane's backdrop: a dotted grid as tall as the content laid over it; the
// row SVGs are transparent, so it shows through between their marks.
const GRID_STEP = 16
// A Text or Button row on the desktop is about 20px; the grid errs taller.
const LINE_H = 24
// The engine refuses an Svg taller than 4096px, so a long grid is stacked from
// tiles of at most this height; a multiple of GRID_STEP keeps the dots aligned.
const GRID_TILE = 4096
const gridTiles = (H: number) => Array.from({ length: Math.ceil(H / GRID_TILE) }, (_, i) => Math.min(GRID_TILE, H - i * GRID_TILE))
const gridSvg = (W: number, H: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>.d{fill:#d9d8d4}@media (prefers-color-scheme: dark){.d{fill:#3a3a38}}</style>
<defs><pattern id="g" width="${GRID_STEP}" height="${GRID_STEP}" patternUnits="userSpaceOnUse"><circle class="d" cx="${GRID_STEP / 2}" cy="${GRID_STEP / 2}" r="1"/></pattern></defs>
<rect width="${W}" height="${H}" fill="url(#g)"/>
</svg>`

const PANE_CSS = `<style>
.t{fill:#1f1f1f}.s{fill:#6b6b68}.m{fill:#75756f}.k{fill:#ecebe8}.ln{stroke:#e4e4e1}.tile{fill:#f4f3f0}
@media (prefers-color-scheme: dark){.t{fill:#ececec}.s{fill:#a8a8a4}.m{fill:#9a9a96}.k{fill:#2c2c2b}.ln{stroke:#333331}.tile{fill:#262625}}
.live{animation:p 1.6s ease-in-out infinite}@keyframes p{50%{opacity:.3}}
@media (prefers-reduced-motion: reduce){.live{animation:none}}
</style>`

// Pixel Clawd from DockCrab (Clawdy): a 24×18 crab on a 30×28 grid, one costume per tier.
// The body keeps the brand clay; the tier's color lives in the costume's accent.
const CLAY = '#D97757'
const INK = '#1F1E1D'

// `cls` puts a pixel in a named group: `bd` (the default) is the body and its
// costume, `la`/`lb` the leg pairs, anything else a prop with its own motion.
type Fill = (x: number, y: number, w: number, h: number, c: string, cls?: string) => void

const stamp = (f: Fill, x: number, y: number, rows: string[], map: Record<string, string>, cls?: string): void =>
  rows.forEach((row, dy) => [...row].forEach((ch, dx) => map[ch] && f(x + dx, y + dy, 1, 1, map[ch] ?? '', cls)))

// `armCls` lets a raised claw travel with the prop it holds.
const crabBody = (f: Fill, armFront = 0, armCls?: string): void => {
  f(7, 10, 16, 12, CLAY)
  f(3, 14, 4, 4, CLAY)
  f(23, 14 + armFront, 4, 4, CLAY, armCls)
  f(9, 12, 2, 2, INK)
  f(19, 12, 2, 2, INK)
  f(7, 22, 2, 4, CLAY, 'la')
  f(17, 22, 2, 4, CLAY, 'la')
  f(11, 22, 2, 4, CLAY, 'lb')
  f(21, 22, 2, 4, CLAY, 'lb')
}

// Pure CSS, run by the compositor: no redraws. Periods divide one second, so the
// once-a-second redraw of a running row restarts them in phase. Every crab walks;
// each costume adds its prop's own motion on top.
const CRAB_CSS = `<style>
.run .la{animation:st .5s steps(1) infinite}.run .lb{animation:st .5s steps(1) infinite -.25s}
.run .bd{animation:bob .5s steps(1) infinite -.125s}
.run g{transform-box:fill-box}
@keyframes st{50%{transform:translateY(-1px)}}@keyframes bob{50%{transform:translateY(1px)}}
.c-fable.run{animation:float 1s ease-in-out infinite}
.c-fable.run .la,.c-fable.run .lb,.c-fable.run .bd{animation:none}
.c-fable.run .ant{animation:blink 1s steps(1) infinite}
.c-fable.run .star{animation:blink .5s steps(1) infinite -.25s}
@keyframes float{50%{transform:translateY(-2px)}}@keyframes blink{50%{opacity:.15}}
.c-heavy.run .it{animation:scan 1s steps(1) infinite}
.c-heavy.run .gl{animation:blink 1s steps(1) infinite -.5s}
@keyframes scan{25%{transform:translate(-1px,1px)}50%{transform:translate(-2px,2px)}75%{transform:translate(-1px,1px)}}
.c-careful.run .it{transform-origin:100% 100%;animation:twist .5s ease-in-out infinite}
@keyframes twist{50%{transform:rotate(-35deg)}}
.c-medium.run .pan{transform-origin:0 50%;animation:tilt 1s ease-in-out infinite}
.c-medium.run .egg{animation:flip 1s ease-in-out infinite}
@keyframes tilt{20%,40%{transform:rotate(-12deg)}}@keyframes flip{30%{transform:translateY(-5px) scaleY(-1)}60%{transform:translateY(0)}}
.c-light.run .la{animation-duration:.25s}.c-light.run .lb{animation-duration:.25s;animation-delay:-.125s}
.c-light.run .flag{transform-origin:0 50%;animation:wave .25s steps(1) infinite}
@keyframes wave{50%{transform:skewY(-12deg) scaleX(.85)}}
.c-detective.run .it,.c-explorer.run .it,.c-quill.run .it{animation:scan 1s steps(1) infinite}
.c-detective.run .gl,.c-hardhat.run .gl,.c-bulb.run .gl{animation:blink 1s steps(1) infinite -.5s}
.c-wizard.run .star{animation:blink .5s steps(1) infinite -.25s}
.c-judge.run .it{transform-origin:100% 100%;animation:twist .5s ease-in-out infinite}
.c-explore.run .it{transform-origin:50% 100%;animation:fence .5s ease-in-out infinite}
@keyframes fence{50%{transform:rotate(25deg)}}
[class*=c-codex].run .ant,.c-codex.run .star{animation:blink 1s steps(1) infinite}
.c-codex-review.run .it{animation:sweep 1s ease-in-out infinite}
@keyframes sweep{50%{transform:translateX(-6px)}}
.c-codex-check.run .c1,.c-codex-write.run .c1,.c-codex-search.run .c1{animation:in1 1.5s steps(1) infinite}
.c-codex-check.run .c2,.c-codex-write.run .c2{animation:in2 1.5s steps(1) infinite}
.c-codex-check.run .c3,.c-codex-write.run .c3,.c-codex-search.run .c3{animation:in3 1.5s steps(1) infinite}
@keyframes in1{0%{opacity:0}20%{opacity:1}}@keyframes in2{0%{opacity:0}45%{opacity:1}}@keyframes in3{0%{opacity:0}70%{opacity:1}}
.c-codex-fix.run .it{transform-origin:50% 100%;animation:fence .5s ease-in-out infinite}
.c-codex-search.run .sweep{animation:radar 1s linear infinite alternate}
@keyframes radar{0%{transform:translateX(-7px)}100%{transform:translateX(8px)}}
.c-codex-ship.run .up{animation:lift 1s ease-in infinite}
@keyframes lift{80%{transform:translateY(-4px);opacity:1}90%{opacity:0}}
@media (prefers-reduced-motion: reduce){.run,.run g{animation:none!important}}
.c-gemini.run .star{animation:blink .5s steps(1) infinite -.25s}
.c-gemini-write.run .it{animation:scan 1s steps(1) infinite}
</style>`.replace(/(\.c-codex-(\w+)\.run)( [^,{]+)?/g, '$1$3,.c-gemini-$2.run$3').replace('[class*=c-codex].run .ant,.c-codex.run .star', '[class*=c-codex].run .ant,[class*=c-gemini].run .ant,.c-codex.run .star,.c-gemini.run .star,[class*=c-gemini].run .star')

// The Codex terminal: antenna, screen and legs that walk like the crabs'. The body colour and the big symbol on the
// screen say what the job is: at card size a small prop alone does not read.
const codexBody = (f: Fill, body: string): void => {
  f(14, 4, 2, 3, body); f(13, 2, 4, 2, body, 'ant')
  f(3, 7, 24, 16, body)
  f(5, 9, 20, 12, '#0D1F1A')
  f(7, 23, 4, 3, body, 'la'); f(19, 23, 4, 3, body, 'lb')
}

export const COSTUMES: Record<string, (f: Fill, t: string) => void> = {
  // Fable: astronaut in a glass dome; floats instead of walking, the antenna and the star blink.
  fable: (f, t) => {
    crabBody(f)
    f(6, 7, 18, 1, '#E6E8EE'); f(5, 8, 1, 14, '#E6E8EE'); f(24, 8, 1, 14, '#E6E8EE'); f(6, 22, 18, 1, '#C9CCD2')
    f(6, 8, 18, 14, 'rgba(169,214,245,.32)'); f(8, 9, 2, 1, '#fff'); f(8, 10, 1, 2, '#fff')
    f(14, 4, 2, 3, '#C9CCD2'); f(14, 2, 2, 2, t, 'ant'); f(13, 18, 4, 2, t)
    f(27, 3, 1, 3, '#F5C542', 'star'); f(26, 4, 3, 1, '#F5C542', 'star')
  },
  // Heavy: detective with a deerstalker; the magnifier sweeps and glints.
  heavy: (f, t) => {
    crabBody(f, -4, 'it')
    stamp(f, 6, 3, ['......bbbbbb......', '....bbcbbcbbbb....', '...bbbbbbbbbbbb...', '..bcbbcbbcbbcbbb..', '.bbbbbbbbbbbbbbbb.', 'dddddddddddddddddd'], { b: '#7A4A26', c: '#A0703F', d: '#5A3519' })
    f(6, 9, 18, 1, t)
    stamp(f, 23, 1, ['.kkk.', 'k...k', 'k...k', 'k...k', '.kkk.'], { k: '#3A3A3C' }, 'it')
    f(24, 2, 3, 3, 'rgba(169,214,245,.7)', 'it'); f(25, 6, 1, 4, '#7A4A26', 'it'); f(24, 2, 1, 1, '#fff', 'gl')
  },
  // Careful: engineer in a hard hat; the wrench turns a bolt.
  careful: (f, t) => {
    crabBody(f)
    stamp(f, 6, 4, ['.....yyyyyyyy.....', '...yyyyyhhyyyyy...', '..yyyyyyhhyyyyyy..', '..yyyyyyhhyyyyyy..', '.yyyyyyyhhyyyyyyy.', 'dddddddddddddddddd'], { y: '#F5C542', h: '#FBE08A', d: '#C99A1E' })
    f(13, 5, 4, 2, t)
    stamp(f, 0, 10, ['.s.s', 'sss.', '.s..', '.s..'], { s: '#8E929A' }, 'it')
  },
  // Medium: chef, the toque traced from DockCrab's Sprites.chefHat; tosses the omelette.
  medium: (f, t) => {
    crabBody(f, -4, 'pan')
    stamp(f, 6, 0, ['........lll.......', '.......lllll......', '.wwwwgwwwwwwgwwwww', 'wwwwwwwwwwwwwwwwww', 'wwwwwwwwwwwwwwwwww', 'wwwwwgwwwwwggwwwww', '.wwwwgwwwwwggwwwww', '.dddbbbbbbbbbbbbb.', '.dddbbbbbbbbbbbbb.', '.dddbbbbbbbbbbbbb.'], { w: '#F4F3EE', l: '#F7F6F2', g: '#D2D1C8', b: t, d: '#B45F43' })
    f(22, 8, 7, 2, '#4A4A48', 'pan'); f(26, 10, 1, 1, '#4A4A48', 'pan'); f(24, 7, 3, 1, '#F5B731', 'egg')
  },
  // Light: racer in a helmet; runs at double pace, the checkered flag flutters.
  light: (f, t) => {
    crabBody(f, -4)
    stamp(f, 6, 5, ['....rrrrrrrrrr....', '..rrrrrrwwrrrrrr..', '.rrrrrrrwwrrrrrrr.', '.rrrrrrrwwrrrrrrr.', '.rrrrrrrwwrrrrrrr.', '.kkkkkkkkkkkkkkkkr'], { r: t, w: '#F8F6F1', k: INK })
    f(25, 1, 1, 9, '#8E929A')
    stamp(f, 26, 1, ['wkwk', 'kwkw', 'wkwk'], { w: '#F8F6F1', k: INK }, 'flag')
  },
  // Explore: pirate scouting the code; the cutlass fences.
  explore: f => {
    crabBody(f)
    stamp(f, 5, 3, ['.kk..............kk.', '.kkk....kkkk....kkk.', '..kkkkkkkwwkkkkkkk..', '..kkkkkkkkkkkkkkkk..', '.gggggggggggggggggg.'], { k: '#55514C', w: '#F8F6F1', g: '#F5C542' })
    f(7, 11, 11, 1, INK); f(18, 11, 4, 3, INK)
    f(27, 6, 1, 9, '#C9CCD2', 'it'); f(26, 15, 3, 1, '#7A4A26', 'it')
  },
  // Wizard (plan, advisor): pointy hat with a star that twinkles.
  wizard: (f, t) => {
    crabBody(f)
    stamp(f, 6, 0, ['........pp........', '.......pppp.......', '.......pppp.......', '......ppyppp......', '......pyyypp......', '.....pppyppp.....', '.....pppppppp.....', '...pppppppppppp...', '.bbbbbbbbbbbbbbbb.', 'bbbbbbbbbbbbbbbbbb'], { p: '#5B4BC4', y: '#F5C542', b: t })
    f(11, 8, 1, 1, '#F5C542', 'star'); f(18, 2, 1, 1, '#F5C542', 'star')
  },
  // Monocle (review, reviewer): a gold-rimmed lens over one eye on a chain, and a bow tie.
  monocle: (f, t) => {
    crabBody(f)
    stamp(f, 16, 8, ['..gggg..', '.g....g.', 'g......g', 'g......g', 'g......g', 'g......g', '.g....g.', '..gggg..'], { g: '#F2C84B' })
    f(17, 10, 2, 1, 'rgba(255,255,255,.55)')
    for (let i = 0; i < 9; i++) f(23 + (i % 2), 16 + i, 1, 1, '#F2C84B')
    stamp(f, 12, 19, ['rr...rr', 'rrrkrrr', 'rr...rr'], { r: t, k: INK })
  },
  // Detective (truth, verify, check, test, verifier): deerstalker, magnifier held in the left claw.
  detective: (f, t) => {
    crabBody(f)
    stamp(f, 6, 3, ['......tttttt......', '....tttttttttt....', '...tttttttttttt...', '.tttttttttttttttt.', 'dddddddddddddddddd'], { t: '#B8935A', d: '#7A5A30' })
    f(6, 6, 18, 1, '#8A6A3A'); f(6, 8, 2, 3, '#7A5A30'); f(22, 8, 2, 3, '#7A5A30')
    stamp(f, 0, 5, ['.kkk.', 'k...k', 'k...k', 'k...k', '.kkk.'], { k: '#3A3A3C' }, 'it')
    f(1, 6, 3, 3, 'rgba(169,214,245,.7)', 'it'); f(2, 10, 2, 5, '#7A4A26', 'it'); f(1, 6, 1, 1, '#fff', 'gl')
  },
  // Judge (value, judge, rank): white wig, gavel in the raised claw.
  judge: f => {
    crabBody(f, -4, 'it')
    stamp(f, 5, 4, ['......wwwwww......', '....wwwwwwwwww....', '...wwwwwwwwwwww...', '..wwwwwwwwwwwwww..', '.wwww..........www', '.www............ww', '.ww..............w'], { w: '#F1EFE9' })
    stamp(f, 23, 1, ['kkkkk', 'kkkkk'], { k: '#7A4A26' }, 'it')
    f(25, 3, 1, 7, '#A0703F', 'it')
  },
  // Hardhat (risk, security, audit): yellow hat with a lamp and a stripe.
  hardhat: (f, t) => {
    crabBody(f)
    stamp(f, 6, 4, ['.....yyyyyyyy.....', '...yyyyyyyyyyyy...', '..yyyyyyyyyyyyyy..', '..yyyyyyyyyyyyyy..', '.yyyyyyyyyyyyyyyy.', 'dddddddddddddddddd'], { y: '#F5C542', d: '#C99A1E' })
    f(13, 5, 4, 2, '#FBE08A', 'gl'); f(14, 6, 2, 1, '#fff', 'gl')
    f(6, 8, 18, 1, t)
  },
  // Explorer (map, explore, scout): safari hat, binoculars in the raised claw.
  explorer: f => {
    crabBody(f, -4, 'it')
    stamp(f, 5, 3, ['......cccccc......', '.....cccccccc.....', '.....cccccccc.....', '.....bbbbbbbb.....', '..cccccccccccccc..', 'cccccccccccccccccc'], { c: '#D2B97A', b: '#6B4F2A' })
    stamp(f, 22, 3, ['kk.kk', 'kk.kk', 'kkkkk', 'bb.bb'], { k: '#3A3A3C', b: '#7FB5E0' }, 'it')
  },
  // Bulb (ideate, brainstorm, design): a lightbulb over the head that glows.
  bulb: f => {
    crabBody(f)
    stamp(f, 11, 0, ['..yyyy..', '.yyyyyy.', 'yywyyyyy', 'yyyyyyyy', '.yyyyyy.', '..yyyy..'], { y: '#FFD84A', w: '#fff' }, 'gl')
    stamp(f, 12, 6, ['gggggg', '.kkkk.'], { g: '#9A9EA6', k: '#5A5E66' })
    f(8, 2, 2, 1, '#FFD84A', 'gl'); f(20, 2, 2, 1, '#FFD84A', 'gl'); f(9, 5, 2, 1, '#FFD84A', 'gl'); f(19, 5, 2, 1, '#FFD84A', 'gl')
  },
  // Quill (synthesize, write, summary): beret and a quill pen in the raised claw.
  quill: f => {
    crabBody(f, -4, 'it')
    stamp(f, 5, 4, ['......rrrrrrr.......', '....rrrrrrrrrrr.....', '..rrrrrrrrrrrrrrr...', '.rrrrrrrrrrrrrrrrr..', '..dddddddddddddd....'].map(r => r.slice(0, 18)), { r: '#B23A48', d: '#7E2632' })
    f(10, 3, 1, 1, '#7E2632')
    stamp(f, 24, 0, ['...ww', '..www', '.www.', 'www..', 'w.k..', '..k..', '.k...'], { w: '#F4F1EA', k: INK }, 'it')
  },
  // Crown (duo-opus): gold crown with a red and a blue jewel.
  crown: f => {
    crabBody(f)
    stamp(f, 8, 3, ['.g....gg....g.', '.gg..gggg..gg.', '.gggggggggggg.', '.gggrgggbgggg.', '.gggggggggggg.', '.dddddddddddd.'], { g: '#F5C542', d: '#C99A1E', r: '#E5484D', b: '#4A8BE8' })
  },
  // Rocket (deploy, release, ship, launch): a rocket over the raised claw, its flame flickers.
  rocket: f => {
    crabBody(f, -4, 'it')
    stamp(f, 24, 0, ['..r..', '.www.', '.wbw.', '.www.', 'rwwwr'], { r: '#E5484D', w: '#F4F1EA', b: '#4A8BE8' }, 'it')
    stamp(f, 24, 5, ['.ooo.', '..o..'], { o: '#FF9A3C' }, 'gl')
  },
  // Robot (build, compile, generate, codegen): blinking antenna, riveted brow plate, cyan eyes, grille mouth.
  robot: f => {
    crabBody(f)
    f(14, 5, 2, 5, '#8E96A3'); f(13, 2, 4, 3, '#E5484D', 'gl')
    f(7, 10, 16, 2, '#8E96A3'); f(9, 10, 1, 1, INK); f(20, 10, 1, 1, INK)
    f(9, 12, 2, 2, '#7FE0FF'); f(19, 12, 2, 2, '#7FE0FF')
    f(11, 17, 8, 3, '#8E96A3')
    for (const x of [12, 14, 16, 18]) f(x, 17, 1, 3, INK)
  },
  // Scientist (research, analyze, investigate, study): wild white hair, goggles, a bubbling flask.
  scientist: f => {
    crabBody(f, -4, 'it')
    stamp(f, 6, 5, ['..w..w..ww..w..w..', '.wwwwwwwwwwwwwwwww.', 'wwwwwwwwwwwwwwwwwww', '.wwwwwwwwwwwwwwww..', '..wwwwwwwwwwwwww...'].map(r => r.slice(0, 18)), { w: '#F1EFE9' })
    stamp(f, 8, 11, ['.kkkk.', 'k....k', 'k....k', 'k....k', '.kkkk.'], { k: '#3A3A3C' })
    stamp(f, 17, 11, ['.kkkk.', 'k....k', 'k....k', 'k....k', '.kkkk.'], { k: '#3A3A3C' })
    f(9, 12, 4, 3, 'rgba(150,220,255,.35)'); f(18, 12, 4, 3, 'rgba(150,220,255,.35)'); f(14, 13, 3, 1, '#3A3A3C')
    stamp(f, 24, 1, ['.kk.', '.kk.', 'kggk', 'gggg', 'gggg'], { k: '#9FB4C7', g: '#6FCF97' }, 'it')
    f(25, 0, 1, 1, '#B9F5D0', 'gl')
  },
  // Artist (ui, visual, style, render, css): a paint palette in the left claw, a brush in the raised one.
  artist: f => {
    crabBody(f, -4, 'it')
    stamp(f, 0, 11, ['.ppppp.', 'prpbppp', 'ppgpypp', '.ppppp.'], { p: '#C99A5E', r: '#E5484D', b: '#4A8BE8', g: '#3FB68B', y: '#F5C542' })
    f(25, 3, 1, 8, '#7A4A26', 'it'); f(24, 0, 3, 3, '#E5484D', 'it')
  },
  // Ninja (perf, optimize, speed, fast, bench): black mask with an eye slit, red headband tails that flutter.
  ninja: f => {
    crabBody(f)
    f(7, 10, 16, 7, '#2B2B33'); f(7, 10, 16, 1, '#E5484D')
    f(9, 12, 2, 2, '#F4F1EA'); f(19, 12, 2, 2, '#F4F1EA'); f(10, 13, 1, 1, INK); f(20, 13, 1, 1, INK)
    f(23, 10, 5, 2, '#E5484D', 'it'); f(26, 12, 3, 2, '#E5484D', 'it')
  },
  // Doctor (fix, debug, repair, patch, bug): white cap with a red cross, a stethoscope.
  doctor: f => {
    crabBody(f)
    stamp(f, 6, 4, ['......wwwwww......', '...wwwwwrrwwwww...', '..wwwwwrrrrwwwww..', '.wwwwwwrrrrwwwwww.', '..wwwwwwrrwwwwww..', 'wwwwwwwwwwwwwwwwww'], { w: '#F4F1EA', r: '#E5484D' })
    f(11, 19, 1, 3, '#5A5E66'); f(18, 19, 1, 3, '#5A5E66'); f(12, 21, 6, 1, '#5A5E66'); f(14, 22, 2, 2, '#C9CCD2')
  },
  // Librarian (docs, readme, document): round glasses and a book in the raised claw.
  librarian: f => {
    crabBody(f, -4, 'it')
    stamp(f, 8, 11, ['.kkkk.', 'k....k', 'k....k', 'k....k', '.kkkk.'], { k: '#8B5E3C' })
    stamp(f, 17, 11, ['.kkkk.', 'k....k', 'k....k', 'k....k', '.kkkk.'], { k: '#8B5E3C' })
    f(14, 13, 3, 1, '#8B5E3C')
    stamp(f, 24, 2, ['rrrrr', 'rwwwr', 'rwwwr', 'rwwwr', 'rrrrr'], { r: '#B23A48', w: '#F4F1EA' }, 'it')
  },
  // Viking (migrate, refactor, move): horned iron helmet.
  viking: f => {
    crabBody(f)
    stamp(f, 6, 5, ['......gggggg......', '....gggggggggg....', '...gggggggggggg...', '..gggggggggggggg..', 'dddddddddddddddddd'], { g: '#9AA0A8', d: '#5A5E66' })
    f(3, 1, 2, 2, '#F4F1EA'); f(4, 3, 2, 2, '#F4F1EA'); f(5, 5, 2, 2, '#F4F1EA')
    f(25, 1, 2, 2, '#F4F1EA'); f(24, 3, 2, 2, '#F4F1EA'); f(23, 5, 2, 2, '#F4F1EA')
  },
  // Cleaner (lint, clean, prune, tidy, format): blue bandana, a broom in the raised claw, sparkles.
  cleaner: f => {
    crabBody(f, -4, 'it')
    f(7, 10, 16, 1, '#4A8BE8'); f(7, 11, 16, 1, '#78AEF2')
    f(25, 0, 1, 11, '#A0703F', 'it'); stamp(f, 23, 11, ['.bbb.', 'bbbbb', 'b.b.b'], { b: '#E7C65A' }, 'it')
    stamp(f, 2, 5, ['.w.', 'www', '.w.'], { w: '#FFFFFF' }, 'star'); f(8, 1, 1, 1, '#FFFFFF', 'star')
  },
  // Cyborg (guard, enforce, policy, compliance, protect, auth): steel helmet, dark visor, a sidearm.
  cyborg: f => {
    crabBody(f, -4, 'it')
    stamp(f, 6, 5, ['......gggggg......', '....gggggggggg....', '...gggggggggggg...', '..gggggggggggggg..', '..gggggggggggggg..', '..gggggggggggggg..'], { g: '#A9B4C4' })
    f(8, 11, 14, 4, '#1B1F27'); f(10, 12, 3, 1, '#7FB0FF', 'gl'); f(17, 12, 3, 1, '#7FB0FF', 'gl')
    f(12, 17, 6, 1, INK)
    stamp(f, 22, 5, ['.kkkkkk', 'kkkkkkk', '...kk..'], { k: '#5A5E66' }, 'it')
  },
  // Thunder (lightning, storm, async, parallel, concurren): a big straw cone hat, glowing eyes, a bolt in the claw.
  thunder: f => {
    crabBody(f, -4, 'it')
    stamp(f, 4, 0, ['..........cc..........', '.........cccc.........', '........cccccc........', '.......cccccccc.......', '......cccccccccc......', '.....cccccccccccc.....', '....cccccccccccccc....', '...cccccccccccccccc...', '..cccccccccccccccccc..', 'dddddddddddddddddddddd'], { c: '#EAD9A8', d: '#B89A55' })
    f(9, 12, 2, 2, '#7FE0FF', 'gl'); f(19, 12, 2, 2, '#7FE0FF', 'gl')
    stamp(f, 24, 0, ['...yy', '..yy.', '.yyyy', '..yy.', '.yy..', 'yy...'], { y: '#FFE04A' }, 'gl')
  },
  // Fire ninja (hotfix, urgent, incident, burn): all-yellow suit, black face mask, bone-white eyes, a skull on the belt, a flaming claw, a kunai on a rope.
  fireninja: f => {
    crabBody(f, -4, 'it')
    f(7, 10, 16, 12, '#F2C230'); f(3, 14, 4, 4, '#F2C230'); f(23, 10, 4, 4, '#F2C230', 'it')
    f(3, 14, 4, 1, '#1B1B1B'); f(23, 10, 4, 1, '#1B1B1B', 'it')
    f(7, 22, 2, 4, '#F2C230', 'la'); f(17, 22, 2, 4, '#F2C230', 'la'); f(11, 22, 2, 4, '#F2C230', 'lb'); f(21, 22, 2, 4, '#F2C230', 'lb')
    f(8, 14, 14, 3, '#1B1B1B')
    f(9, 12, 2, 2, '#F4F1EA'); f(19, 12, 2, 2, '#F4F1EA'); f(10, 13, 1, 1, '#1B1B1B'); f(20, 13, 1, 1, '#1B1B1B')
    f(7, 18, 16, 1, '#1B1B1B'); stamp(f, 13, 17, ['wwww', 'wkkw', '.ww.'], { w: '#F4F1EA', k: '#1B1B1B' })
    stamp(f, 2, 8, ['..o..', '.oro.', 'ooroo', 'ooooo', '.ooo.', '..o..'], { o: '#FF8A1E', r: '#E5484D' }, 'gl')
    stamp(f, 25, 0, ['.g.', 'ggg', '.g.', '.k.'], { g: '#C9CCD2', k: '#7A4A26' }, 'it'); f(24, 4, 1, 6, '#7A4A26', 'it')
  },
  // Ice ninja (freeze, cache, cold, archive, snapshot): blue suit, dark-blue face mask, pale eyes, a silver belt, ice bracers, a crystal blast.
  iceninja: f => {
    crabBody(f)
    f(7, 10, 16, 12, '#2F6FDB'); f(3, 14, 4, 4, '#8FD3FF'); f(23, 14, 4, 4, '#8FD3FF')
    f(8, 14, 14, 3, '#1F4FA8')
    f(7, 22, 2, 4, '#2F6FDB', 'la'); f(17, 22, 2, 4, '#2F6FDB', 'la'); f(11, 22, 2, 4, '#2F6FDB', 'lb'); f(21, 22, 2, 4, '#2F6FDB', 'lb')
    f(9, 12, 2, 2, '#E6F7FF'); f(19, 12, 2, 2, '#E6F7FF'); f(10, 13, 1, 1, '#10234F'); f(20, 13, 1, 1, '#10234F')
    f(7, 18, 16, 1, '#C9CCD2'); f(14, 17, 2, 3, '#8FD3FF')
    stamp(f, 24, 6, ['..w..', '.www.', 'wwwww', '.www.', '..w..'], { w: '#BFEFFF' }, 'star')
    stamp(f, 3, 2, ['.w.w.', '..w..', 'wwwww', '..w..', '.w.w.'], { w: '#BFEFFF' }, 'star'); f(20, 3, 1, 1, '#E6F7FF', 'star')
  },
  other: f => crabBody(f),
  // Codex (not a crab): one terminal on legs, a colour and a symbol per kind of job.
  codex: f => {
    codexBody(f, '#10A37F')
    stamp(f, 7, 11, ['ww....', '.ww...', '..ww..', '...ww.', '..ww..', '.ww...', 'ww....'], { w: '#FFFFFF' })
    f(15, 17, 8, 2, '#8AF0C8', 'star')
  },
  // Review: a magnifying glass sweeps across.
  'codex-review': f => {
    codexBody(f, '#D0505A')
    stamp(f, 12, 10, ['.yyyy...', 'yy..yy..', 'y....y..', 'y....y..', 'yy..yy..', '.yyyyy..', '.....yy.', '......yy'], { y: '#FFD45C' }, 'it')
  },
  // Gate, test, verify, audit: a big tick is drawn stroke by stroke.
  'codex-check': f => {
    codexBody(f, '#D9A22B')
    stamp(f, 8, 14, ['gg...', 'ggg..', '.ggg.', '..ggg'], { g: '#5EF08A' }, 'c1')
    stamp(f, 13, 13, ['...gg', '..ggg', '.ggg.', 'ggg..'], { g: '#5EF08A' }, 'c2')
    stamp(f, 17, 10, ['...gg', '..ggg', '.ggg.'], { g: '#5EF08A' }, 'c3')
  },
  // Fix, debug, refactor: a wrench turns.
  'codex-fix': f => {
    codexBody(f, '#E8743B')
    stamp(f, 11, 10, ['ww....ww', 'ww....ww', 'wwwwwwww', '.wwwwww.', '...ww...', '...ww...', '...ww...', '..wwww..'], { w: '#F1F2F4' }, 'it')
  },
  // Build, write: code is typed line by line.
  'codex-write': f => {
    codexBody(f, '#3F7FE0')
    f(7, 11, 11, 2, '#8AF0C8', 'c1'); f(9, 14, 14, 2, '#FFFFFF', 'c2'); f(9, 17, 8, 2, '#FFD45C', 'c3')
  },
  // Search, research, plan: a radar line crosses the screen.
  'codex-search': f => {
    codexBody(f, '#8A63D2')
    f(8, 12, 3, 3, '#8FD3FF', 'c1'); f(19, 16, 3, 3, '#8FD3FF', 'c3'); f(14, 10, 2, 10, '#8AF0C8', 'sweep')
  },
  // Deploy, release: a rocket takes off.
  'codex-ship': f => {
    codexBody(f, '#D9588F')
    stamp(f, 11, 9, ['...ww...', '..wwww..', '..wbbw..', '..wbbw..', '..wwww..', '.rwwwwr.', 'rr.yy.rr', '...oo...'], { w: '#F4F3EE', b: '#4F8CF5', r: '#FF5A5F', y: '#FFD45C', o: '#F08A2C' }, 'up')
  },
}

// Gemini: its own character, a four-pointed sparkle with eyes and feet, in the CLI's blue; the props and the motion
// follow the job, with the same animation hooks as the Codex ones.
const GEMINI_BLUE = '#4285F4'
// Gemini's mark is the four-pointed sparkle in a blue, purple and pink gradient: every figure is one (or two, or a few),
// and the job shows in the prop and the motion. The body is a concave star drawn from a formula.
const GEMINI_PURPLE = '#9B72CB'
const GEMINI_PINK = '#D96570'
const sparkle = (w: number, h: number): string[] =>
  Array.from({ length: h }, (_, y) =>
    Array.from({ length: w }, (_, x) => {
      const inside = (Math.abs((x + 0.5 - w / 2) / (w / 2))) ** 0.75 + (Math.abs((y + 0.5 - h / 2) / (h / 2))) ** 0.75 <= 1
      const t = (x + y) / (w + h)
      return inside ? (t < 0.42 ? 'a' : t < 0.68 ? 'b' : 'c') : '.'
    }).join(''),
  )
const GRADIENT = { a: GEMINI_BLUE, b: GEMINI_PURPLE, c: GEMINI_PINK }
const geminiBody = (f: Fill, kind: 'one' | 'twins' | 'orbit' = 'one'): void => {
  const eyes = (x: number, y: number, gap: number, tall: number) => { f(x, y, 2, tall, '#FFFFFF'); f(x + gap, y, 2, tall, '#FFFFFF'); f(x + 1, y + tall - 2, 1, 2, INK); f(x + gap + 1, y + tall - 2, 1, 2, INK) }
  const feet = (x: number, y: number, gap: number, size: number) => { f(x, y, size, size, '#6B4FA8', 'la'); f(x + gap, y, size, size, '#6B4FA8', 'lb') }
  if (kind === 'twins') {
    for (const x of [1, 17]) { stamp(f, x, 8, sparkle(12, 12), GRADIENT); eyes(x + 3, 12, 4, 2); feet(x + 2, 21, 5, 2) }
    return
  }
  if (kind === 'orbit') {
    stamp(f, 7, 7, sparkle(16, 15), GRADIENT); eyes(12, 13, 5, 3); feet(12, 22, 5, 3)
    stamp(f, 0, 2, GEMINI_SPARKLE, { s: GEMINI_BLUE }, 'c1'); stamp(f, 25, 4, GEMINI_SPARKLE, { s: GEMINI_PURPLE }, 'c2'); stamp(f, 24, 21, GEMINI_SPARKLE, { s: GEMINI_PINK }, 'c3')
    return
  }
  stamp(f, 5, 5, sparkle(20, 18), GRADIENT); eyes(11, 13, 7, 3); feet(11, 24, 6, 3)
}
const GEMINI_SPARKLE = ['..s..', '.sss.', 'sssss', '.sss.', '..s..']
COSTUMES.gemini = f => {
  geminiBody(f)
  stamp(f, 1, 1, GEMINI_SPARKLE, { s: GEMINI_BLUE }, 'star'); stamp(f, 25, 21, GEMINI_SPARKLE, { s: GEMINI_PINK }, 'star')
}
// OpenCode: its square frame as a body, with eyes in the frame, a cursor blinking in the hole, and feet.
COSTUMES.opencode = f => {
  f(7, 6, 18, 4, '#8E8E8A'); f(7, 20, 18, 4, '#8E8E8A'); f(7, 10, 5, 10, '#8E8E8A'); f(20, 10, 5, 10, '#8E8E8A')
  f(11, 7, 3, 2, '#FFFFFF'); f(18, 7, 3, 2, '#FFFFFF'); f(12, 7, 1, 2, INK); f(19, 7, 1, 2, INK)
  f(14, 14, 4, 2, '#8E8E8A', 'star')
  f(10, 24, 3, 3, '#6B6B68', 'la'); f(19, 24, 3, 3, '#6B6B68', 'lb')
}
// The smaller CLIs: one figure each, in the provider's colour, with its own head.
const cliFigure = (body: string, top: (f: Parameters<NonNullable<(typeof COSTUMES)[string]>>[0]) => void) => (f: Parameters<NonNullable<(typeof COSTUMES)[string]>>[0]) => {
  f(8, 8, 16, 14, body)
  f(11, 12, 3, 3, '#FFFFFF'); f(18, 12, 3, 3, '#FFFFFF'); f(12, 13, 2, 2, INK); f(19, 13, 2, 2, INK)
  f(10, 22, 3, 4, body, 'la'); f(19, 22, 3, 4, body, 'lb')
  top(f)
}
// Vibe: Mistral's flame stripes on its head.
COSTUMES.vibe = cliFigure('#FA520F', f => { f(8, 2, 3, 6, '#FFD800', 'c1'); f(12, 4, 3, 4, '#FFAF00', 'c2'); f(17, 4, 3, 4, '#FF8205', 'c3'); f(21, 2, 3, 6, '#E10500', 'c1') })
// Copilot: flying goggles.
COSTUMES.copilot = cliFigure('#6E7681', f => { f(9, 5, 6, 4, '#8250DF'); f(17, 5, 6, 4, '#8250DF'); f(15, 6, 2, 2, '#8250DF', 'star') })
// Qwen: a crown of three points.
COSTUMES.qwen = cliFigure('#615CED', f => { f(9, 4, 2, 4, '#B7B4F7', 'c1'); f(15, 2, 2, 6, '#B7B4F7', 'c2'); f(21, 4, 2, 4, '#B7B4F7', 'c3') })
// Lumo: cat ears.
COSTUMES.lumo = cliFigure('#6D4AFF', f => { f(8, 4, 4, 4, '#6D4AFF'); f(20, 4, 4, 4, '#6D4AFF'); f(9, 5, 2, 2, '#C9BCFF', 'star'); f(21, 5, 2, 2, '#C9BCFF', 'star') })
// LM Studio: level bars.
COSTUMES.lmstudio = cliFigure('#8E8E8A', f => { f(10, 3, 3, 5, '#4338CA', 'c1'); f(15, 1, 3, 7, '#4338CA', 'c2'); f(20, 4, 3, 4, '#4338CA', 'c3') })
// Review: a magnifying glass sweeps across.
COSTUMES['gemini-review'] = f => {
  geminiBody(f, 'twins')
  stamp(f, 0, 17, ['.yyyy.', 'y....y', 'y....y', 'y....y', '.yyyy.', '....yy', '.....y'], { y: '#E0A100' }, 'it')
}
// Gate, test, verify: a tick is drawn stroke by stroke.
COSTUMES['gemini-check'] = f => {
  geminiBody(f, 'one')
  stamp(f, 22, 3, ['gg...', 'ggg..', '.ggg.'], { g: '#34C759' }, 'c1')
  stamp(f, 24, 3, ['..ggg', '..ggg', '.ggg.'], { g: '#34C759' }, 'c2')
  stamp(f, 26, 0, ['.gg', 'ggg'], { g: '#34C759' }, 'c3')
}
// Fix: a wrench turns.
COSTUMES['gemini-fix'] = f => {
  geminiBody(f, 'one')
  stamp(f, 25, 12, ['w.w', 'www', '.w.', '.w.', '.w.', 'www'], { w: '#5B6472' }, 'it')
}
// Write: a pencil writes lines that appear one after another.
COSTUMES['gemini-write'] = f => {
  geminiBody(f, 'one')
  f(0, 18, 6, 1, '#2BB589', 'c1'); f(0, 21, 8, 1, '#5B6472', 'c2'); f(0, 24, 5, 1, '#E0A100', 'c3')
  stamp(f, 25, 17, ['.p', 'pp', 'p.', 'p.', 'y.'], { p: '#F2B134', y: '#222' }, 'it')
}
// Search, research: dots blink around it and a beam sweeps.
COSTUMES['gemini-search'] = f => {
  geminiBody(f, 'orbit')
}
// Deploy, release: a rocket takes off.
COSTUMES['gemini-ship'] = f => {
  geminiBody(f, 'one')
  stamp(f, 23, 7, ['.ww.', 'wwww', 'wbbw', 'wwww', 'rwwr', '.yy.', '.oo.'], { w: '#8A93A3', b: '#4F8CF5', r: '#FF5A5F', y: '#FFB020', o: '#F08A2C' }, 'up')
}

// The duo tiers reuse an existing crab; their own colour still tints it.
export const COSTUME_ALIAS: Record<string, string> = {
  'duo-haiku': 'light',
  'duo-low': 'light',
  'duo-medium': 'medium',
  'duo-high': 'careful',
  'duo-xhigh': 'heavy',
  'duo-max': 'fable',
  'duo-opus': 'crown',
  'duo-fable': 'crown',
  'duo-advisor': 'wizard',
  'duo-reviewer': 'monocle',
  'duo-verifier': 'detective',
}
// Costume tint where the costume is no tier (the tier colours live in TIER_COLOR).
const COSTUME_TINT: Record<string, string> = { wizard: '#5B4BC4', monocle: '#C9444A', detective: '#B8935A', judge: '#7A4A26', hardhat: '#F5C542', explorer: '#D2B97A', bulb: '#FFD84A', quill: '#B23A48', crown: '#F5C542', rocket: '#E5484D', robot: '#8E96A3', scientist: '#6FCF97', artist: '#E8913A', ninja: '#2B2B33', doctor: '#E5484D', librarian: '#8B5E3C', viking: '#9AA0A8', cleaner: '#E7C65A', cyborg: '#A9B4C4', thunder: '#7FB0FF', fireninja: '#F2C230', iceninja: '#2F6FDB' }

export const costumeOf = (type: string): string => (type === 'Explore' ? 'explore' : tierOf(type))

const CRAB_SCALE = 1.1

// Body and props nest inside `bd` so a prop rides the bob and adds its own motion;
// legs stay outside it and step on their own. `mirror` flips the crab inside its
// own box (x .. x + CRAB_BOX * scale) so it faces left.
const crab = (x: number, y: number, costume: string, dim = false, isWalking = false, scale = CRAB_SCALE, mirror = false): string => {
  const groups = new Map<string, string[]>([['bd', []]])
  const f: Fill = (cx, cy, w, h, c, cls = 'bd') => {
    if (!groups.has(cls)) groups.set(cls, [])
    groups.get(cls)?.push(`<rect x="${cx}" y="${cy}" width="${w}" height="${h}" fill="${c}"/>`)
  }
  const look = COSTUME_ALIAS[costume] ?? costume
  const draw = COSTUMES[look] ?? ((g: Fill) => crabBody(g))
  draw(f, COSTUME_TINT[look] ?? colorOf(costume))
  const group = (cls: string) => `<g class="${cls}">${(groups.get(cls) ?? []).join('')}</g>`
  const props = [...groups.keys()].filter(k => k !== 'bd' && k !== 'la' && k !== 'lb')
  const body = `<g class="bd">${(groups.get('bd') ?? []).join('')}${props.map(group).join('')}</g>`
  const place = mirror ? `translate(${x + CRAB_BOX * scale},${y}) scale(${-scale},${scale})` : `translate(${x},${y}) scale(${scale})`
  return `<g transform="${place}" opacity="${dim ? 0.45 : 1}" shape-rendering="crispEdges"><g class="c-${look}${isWalking ? ' run' : ''}">${body}${group('la')}${group('lb')}</g></g>`
}

const statusMark = (x: number, y: number, status: string, color: string): string => {
  if (status === 'running') return `<circle class="live" cx="${x}" cy="${y}" r="3.5" fill="${color}"/>`
  if (status === 'done') return `<path d="M${x - 5} ${y}l3.5 3.5 6.5-7" fill="none" stroke="#3B9C5F" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`
  if (status === 'limit' || status === 'stopped') return `<path d="M${x - 2.5} ${y - 4}v8M${x + 2.5} ${y - 4}v8" stroke="${color}" stroke-width="2" stroke-linecap="round"/>`
  if (status === 'failed') return `<path d="M${x - 4} ${y - 4}l8 8M${x + 4} ${y - 4}l-8 8" stroke="#D0453F" stroke-width="1.8" stroke-linecap="round"/>`
  return `<circle cx="${x}" cy="${y}" r="5" fill="none" stroke="#9a9a96" stroke-width="1.4"/><path d="M${x} ${y - 2.5}v2.8l1.8 1.2" fill="none" stroke="#9a9a96" stroke-width="1.4" stroke-linecap="round"/>`
}

// Panel rows are laid out left to right; in Hebrew each box mirrors across the
// row (`mx`) and text hugs the mirrored side. `words` text may hold Hebrew and
// takes `direction="rtl"` (whose `start` is the right edge); numbers stay
// left to right so "≈$0.25" keeps its order.
const mx = (W: number, x: number, w = 0): number => (isRtl() ? W - x - w : x)

// Text that starts at x: left-aligned, or right-aligned at the mirrored x.
const startText = (W: number, x: number, y: number, words = true): string =>
  !isRtl()
    ? `x="${x}" y="${y}"`
    : `x="${W - x}" y="${y}"${words ? ' direction="rtl" text-anchor="start"' : ' text-anchor="end"'}`

// Text that ends at x: right-aligned, or left-aligned at the mirrored x.
const endText = (W: number, x: number, y: number, words = false): string =>
  !isRtl() ? `x="${x}" y="${y}" text-anchor="end"` : `x="${W - x}" y="${y}"${words ? ' direction="rtl" text-anchor="end"' : ''}`

// Text on a coloured fill: whichever of near-black and white reads better (WCAG contrast).
const channel = (v: number): number => (v / 255 <= 0.03928 ? v / 255 / 12.92 : Math.pow((v / 255 + 0.055) / 1.055, 2.4))
export const luminance = (hex: string): number => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return 0
  const n = parseInt(m[1], 16)
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
}
export const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
const BAND_INK = '#10151a'
export const inkOn = (fill: string): string => (contrast(fill, BAND_INK) >= contrast(fill, '#ffffff') ? BAND_INK : '#ffffff')

const crabWidth = (scale: number): number => Math.round(CRAB_BOX * scale * 100) / 100

// A panel crab at x in a row of width W: on the mirrored side and facing left in Hebrew.
const rowCrab = (W: number, x: number, y: number, costume: string, dim = false, isWalking = false): string =>
  crab(mx(W, x, crabWidth(CRAB_SCALE)), y, costume, dim, isWalking, CRAB_SCALE, isRtl())

const svg = (W: number, H: number, body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${PANE_CSS}${CRAB_CSS}${body}</svg>`

// A finished run that reported progress shows all its steps done (workers often skip the last report); one that
// reported none keeps 0, so a worker that stopped on a block never reads as 5/5.
export const stepsDone = (a: AgentRun): number => (a.status === 'done' && a.stepTotal && (a.stepDone ?? 0) > 0 ? a.stepTotal : (a.stepDone ?? 0))

const WINDOWS: readonly (readonly [string, string])[] = [['five_hour', '5h'], ['seven_day', '7d']]

// A window whose reset time is behind `nowMs` is empty again: its last reading is old news (no clock, no verdict).
const hasReset = (l: Limit, nowMs: number): boolean => {
  const at = l.resetsAt ? Date.parse(l.resetsAt) : Number.NaN
  return !!nowMs && Number.isFinite(at) && at <= nowMs
}

// The usage tile: the label names the windows, the value their percentages; null off a
// subscription or before the host has a reading.
// "4h 36m", "36m", or "<1m": the time left until `ms`.
export const timeLeft = (left: number): string => {
  const h = Math.floor(left / 3_600_000)
  const m = Math.floor((left % 3_600_000) / 60_000)
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m` : '<1m'
}

// `reset`: when the 5-hour window resets; `tip`: both windows, for a hover. Given the time `nowMs`.
export const limitTile = (list: readonly Limit[], nowMs = 0): { label: string; value: string; reset?: string; tip?: string } | null => {
  const rows = WINDOWS.flatMap(([kind, short]) => {
    const l = list.find(x => x.kind === kind)
    if (!l || !Number.isFinite(l.percentUsed) || hasReset(l, nowMs)) return []
    const at = l.resetsAt ? Date.parse(l.resetsAt) : Number.NaN
    return [{ short, pct: Math.round(l.percentUsed), left: nowMs && Number.isFinite(at) && at > nowMs ? at - nowMs : 0, at }]
  })
  if (!rows.length) return null
  const five = rows.find(r => r.short === '5h')
  const tips = rows.filter(r => r.left).map(r => `${r.short} ${tr().resetsIn} ${timeLeft(r.left)} (${new Date(r.at).toTimeString().slice(0, 5)})`)
  return {
    label: rows.map(r => r.short).join(' · '),
    value: rows.map(r => `${r.pct}%`).join(' · '),
    ...(five?.left ? { reset: timeLeft(five.left) } : {}),
    ...(tips.length ? { tip: tips.join(' · ') } : {}),
  }
}

// What a tool call was doing, in a few words, for the one-line status.
const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p

export const describeAction = (tool: string, input: Record<string, unknown>): string => {
  const str = (k: string): string => (typeof input[k] === 'string' ? (input[k] as string) : '')
  switch (tool) {
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return str('file_path') ? `editing ${baseName(str('file_path'))}` : 'editing'
    case 'Write':
      return str('file_path') ? `writing ${baseName(str('file_path'))}` : 'writing'
    case 'Read':
      return str('file_path') ? `reading ${baseName(str('file_path'))}` : 'reading'
    case 'Bash':
      // Only the program: the arguments can hold tokens or passwords.
      return str('command').trim() ? `running: ${clip(baseName(str('command').trim().split(/\s+/)[0]), 24)}` : 'running a command'
    case 'Grep':
    case 'Glob':
      return 'searching'
    case 'WebFetch':
    case 'WebSearch':
      return 'looking things up'
    default:
      return tool.replace(/^mcp__.+?__/, '')
  }
}

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

// --- what an agent is doing, from its tool calls: the pulse, the looping badge, files two agents both touch.

const TICK_SPAN = 10 * 60_000
const TICK_MS = 10_000
const MAX_TICKS = 150
const MAX_CALLS = 12
export const pushTick = (ticks: readonly number[] | undefined, at: number): number[] => [...(ticks ?? []).filter(t => at - t <= TICK_SPAN), at].slice(-MAX_TICKS)

// One call as a short signature: the tool and the file it works on, or a hash of the command (the command itself is not kept).
export const signatureOf = (tool: string, input: Record<string, unknown>): string => {
  const str = (k: string): string => (typeof input[k] === 'string' ? (input[k] as string) : '')
  const target = str('file_path') || str('path') || str('command') || str('pattern') || str('url')
  let h = 5381
  for (let i = 0; i < target.length; i++) h = ((h * 33) ^ target.charCodeAt(i)) >>> 0
  return `${tool}:${h.toString(36)}`
}
export const pushCall = (calls: readonly { s: string; x?: boolean }[] | undefined, s: string, x: boolean): { s: string; x?: boolean }[] =>
  [...(calls ?? []), x ? { s, x } : { s }].slice(-MAX_CALLS)

// The same call failing three times running, or the same file written five times: worth a look, not proof of a loop.
export type Loop = { kind: 'failed' | 'edits'; n: number }
export const loopOf = (a: AgentRun): Loop | null => {
  if (a.status !== 'running') return null
  const calls = a.calls ?? []
  const count = (pred: (c: { s: string; x?: boolean }) => boolean, from: number): Map<string, number> => {
    const m = new Map<string, number>()
    for (const c of calls.slice(-from)) if (pred(c)) m.set(c.s, (m.get(c.s) ?? 0) + 1)
    return m
  }
  const failed = Math.max(0, ...count(c => !!c.x, 6).values())
  if (failed >= 3) return { kind: 'failed', n: failed }
  const edits = Math.max(0, ...count(c => EDIT_TOOLS.has(c.s.split(':')[0]), MAX_CALLS).values())
  return edits >= 5 ? { kind: 'edits', n: edits } : null
}

// Activity per slice of time, oldest first, ending at `at`: how many calls fell in each.
export const pulseOf = (ticks: readonly number[] | undefined, at: number, slices = 10, span = 30_000): number[] => {
  const out = Array<number>(slices).fill(0)
  for (const t of ticks ?? []) {
    const back = Math.max(0, Math.floor((at - t) / span)) // a tick a moment ahead of the clock still counts as now
    if (back < slices) out[slices - 1 - back] += 1
  }
  return out
}

// Two agents that have touched the same file while at least one is still working: they may undo each other.
export type Collision = { a: AgentRun; b: AgentRun; file: string }
export const collisionsOf = (list: readonly AgentRun[]): Collision[] => {
  const out: Collision[] = []
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]
      const b = list[j]
      if (a.status !== 'running' && b.status !== 'running') continue
      const file = (a.files ?? []).find(f => (b.files ?? []).includes(f))
      if (file) out.push({ a, b, file })
    }
  return out
}

// A line that opens with PASS or FAIL decides, and the last such line wins, so an agent that corrects itself is read by its final word.
// Only a checker (advisor, reviewer, verifier) is read for more: when no line says PASS or FAIL, the checker's first non-empty line
// may be a lone verdict word (accept or approve are a pass; return, escalate, rework and partial are a fail), the whole line or
// the first word followed by punctuation, a dash or a colon. Later prose, bullets and headings never decide: a plan has no verdict.
const PASS_WORDS = /^(?:pass|accept(?:ed)?|approve[ds]?)$/i
const CHECKER_WORDS = 'accept(?:ed)?|approve[ds]?|return(?:ed)?|escalate[ds]?|rework|partial'
// The word closes a bold or code span (`**Approve** with changes`), or ends the line, or is followed by punctuation, a dash or a colon.
const CHECKER_OPENING = new RegExp(`^[\\s*_>\`"']*(${CHECKER_WORDS})\\b(?:[*_\`]|\\s*$|\\s*[:.,;!?\u2013\u2014]|\\s*-(?:\\s|$))`, 'i')
export const verdictOf = (answer: unknown, type = ''): 'pass' | 'fail' | undefined => {
  if (typeof answer !== 'string') return undefined
  const all = [...answer.matchAll(/^[\s*_#>`"'-]*(pass|fail)\b/gim)]
  const last = all[all.length - 1]
  if (last) return PASS_WORDS.test(last[1]) ? 'pass' : 'fail'
  if (!isGateType(type)) return undefined
  const first = answer.split('\n').find(l => l.trim() !== '')
  const word = first ? CHECKER_OPENING.exec(first)?.[1] : undefined
  return word ? (PASS_WORDS.test(word) ? 'pass' : 'fail') : undefined
}

// The tiers that think long between calls: a quiet xhigh, max, Opus or Fable run is not a stall at three minutes.
const SLOW_TIERS: readonly string[] = ['duo-xhigh', 'duo-max', 'duo-opus', 'duo-fable']
// Running with no sign of life for STALL_MS (longer for a running tool call, a gate or a slow tier).
export const isStalled = (a: AgentRun, at: number): boolean =>
  a.status === 'running' &&
  at - (a.lastAt ?? a.startedAt) > (a.busy || (a.inFlight ?? 0) > 0 ? STALL_BUSY_MS : isGateType(a.type) || SLOW_TIERS.includes(tierOf(a.type ?? '')) ? STALL_GATE_MS : STALL_MS)

// What the usage tool answers: the same shape duo's usage file has (percent used, reset as epoch
// seconds, per window), or a plain sentence when the host has no reading.
export const usageReport = (list: readonly Limit[]): string => {
  const out: Record<string, { used_percentage: number; resets_at?: number }> = {}
  for (const [kind] of WINDOWS) {
    const l = list.find(x => x.kind === kind)
    if (!l || !Number.isFinite(l.percentUsed)) continue
    const ms = l.resetsAt ? Date.parse(l.resetsAt) : Number.NaN
    out[kind] = { used_percentage: l.percentUsed, ...(Number.isFinite(ms) ? { resets_at: Math.floor(ms / 1000) } : {}) }
  }
  return Object.keys(out).length ? JSON.stringify(out) : 'no reading: the host reports no usage windows (not a subscription, or no response yet)'
}

// The task's own progress when the worker reports steps; a finished run is full.
const progressOf = (a: AgentRun): number | null => {
  if (a.status === 'done') return 1
  if (a.stepTotal) return Math.min(1, (a.stepDone ?? 0) / a.stepTotal)
  return null
}

const ctxOf = (a: AgentRun): number => (a.contextMax ? Math.min(100, Math.round((a.contextTokens / a.contextMax) * 100)) : 0)

const clock = (ms: number): string => new Date(ms).toTimeString().slice(0, 8)

// The expanded rows' text, from data the run already holds. First line: which model ran it.
export const detailLines = (a: AgentRun, at: number): string[] => {
  const s = tr()
  const tier = tierOf(a.type)
  const state = a.status === 'running' ? s.isRunning : isLimited(a) ? s.limitWord : isStopped(a) ? s.stoppedWord : a.status === 'failed' ? s.failed : s.isFinished
  if (isOther(a)) {
    const c = a.codex
    const seen = a.status === 'running' && a.lastAt !== undefined ? ` · ${s.lastSeen} ${fmtTime(at - a.lastAt)}` : ''
    return [
      `${s.model}: ${cardModel(a)} · ${c?.tool ? PROVIDERS[c.tool][0] : c?.review ? 'Codex review' : 'Codex'}${c?.isWrite === undefined ? '' : ` · ${c.isWrite ? s.canWrite : s.readOnly}`}`,
      `${s.task}: ${c?.brief ?? a.description}`,
      `${s.status}: ${state}${a.action ? ` · ${a.action}` : ''} · ${fmtTime(elapsed(a, at))}${seen}`,
      ...(c?.tokens === undefined ? [] : [`${c.isLast ? s.lastRequest : `${s.tokensWord.charAt(0).toUpperCase()}${s.tokensWord.slice(1)}`}: ${fmtTokens(c.tokens)}${c.cachedTokens === undefined || !c.tokens ? '' : ` (${Math.round((100 * c.cachedTokens) / c.tokens)}% ${s.cachedWord})`}${c.outputTokens === undefined ? '' : ` · ${s.outputWord} ${fmtTokens(c.outputTokens)}`}${c.ctxPct === undefined || !c.ctxMax ? '' : ` · ${s.ctx} ${c.ctxPct}% / ${fmtTokens(c.ctxMax)}`}`]),
      ...(c?.commands ? [`${s.commandsWord}: ${c.commands}${c.failed ? ` · ${c.failed} ${s.failedN}` : ''}`, ...c.recent.map(r => `  ${r}`)] : []),
      ...(c?.note ? [`${s.noteWord}: ${c.note}`] : []),
      ...(c?.answer ? [`${s.answerWord}: ${c.answer}`] : []),
      ...(a.result ? [a.result] : []),
      ...(c?.logFile ? [`${s.logWord}: ${c.logFile}`] : []),
    ]
  }
  const lines = [
    `${s.model}: ${plannedModel(a) ? `${s.ranAs} ` : ''}${cardModel(a)}${mainMark(a)}${a.model ? ` (${a.model})` : ''}${plannedModel(a) ? ` · ${s.plannedAs} ${plannedModel(a)}` : ''}`,
    `${s.agentType}: ${a.type}${tier === 'other' ? '' : ` · ${tierWord(tier)}`}`,
    `${s.task}: ${a.description || a.type}`,
    `${s.status}: ${state}${hasNoReport(a) ? ` · ${s.noReport}` : ''}${a.round > 1 ? ` · ${s.round} ${a.round}` : ''}${isStalled(a, at) ? ` · ${s.stalled} ${fmtTime(at - (a.lastAt ?? a.startedAt))}` : ''}`,
    `${s.ctx} ${ctxOf(a)}% · ${fmtTokens(a.contextTokens)} · ${fmtTokens(a.tokens)} ${s.tokensWord} · ≈${fmtCost(a.costUsd)}`,
    `${s.timeWord}: ${clock(a.startedAt)}${a.endedAt ? ` – ${clock(a.endedAt)}` : ''} · ${fmtTime(elapsed(a, at))}`,
  ]
  if (a.why) lines.push(`${s.whyWord}: ${a.why}`)
  if (a.prompt) lines.push(`${s.briefWord}: ${a.prompt}`)
  if (a.status === 'running' && a.action) lines.push(`${s.nowWord}: ${a.action}`)
  const done = stepsDone(a)
  const log = a.stepLog ?? []
  if (a.stepTotal || log.length) lines.push(`${s.stepsWord}: ${done}/${a.stepTotal || '?'}${a.stepNote ? ` · ${a.stepNote}` : ''}`)
  // With a plan the checklist is its titles; without one, the notes the worker logged, in order.
  if (a.stepPlan?.length) {
    // As many rows as "done/total" counts: a plan shorter than the total leaves its last steps untitled.
    for (let i = 0; i < Math.max(a.stepPlan.length, a.stepTotal ?? 0); i++) {
      const title = a.stepPlan[i]
      const mark = i < done ? '✓' : i === done && a.status === 'running' ? '▸' : '○'
      // The note logged when step i finished (done went to i + 1) is shown with it.
      const finished = i < done ? [...log].reverse().find(l => l.n === i + 1 && l.note)?.note : undefined
      lines.push(`  ${mark} ${i + 1}.${title ? ` ${title}` : ''}${finished ? ` — ${finished}` : ''}`)
    }
  } else {
    const noted = log.filter(l => l.note)
    noted.forEach((l, i) => {
      const mark = i < noted.length - 1 || a.status !== 'running' ? '✓' : '▸'
      lines.push(`  ${mark} ${l.n + 1}. ${l.note}`)
    })
  }
  if (a.verdict) lines.push(`${s.verdictWord}: ${a.verdict.toUpperCase()}`)
  if (a.result) lines.push(`${s.resultWord}: ${a.result}`)
  // The card keeps the short result; the whole answer is only worth a line when it says more.
  if (a.answer && a.answer !== a.result) lines.push(`${s.answerWord}: ${a.answer}`)
  if (a.files?.length) lines.push(`${s.filesWord}: ${a.files.map(baseName).join(', ')}`)
  return lines
}

const openOf = (p: Panel): string[] => (Array.isArray(p.openIds) ? p.openIds : [])
const isOpen = (p: Panel, a: AgentRun): boolean => openOf(p).includes(a.id)
// Not known whether an Svg takes a press, so a plain Button (proven pressable here) under each row toggles the details.
// Wide (CJK) characters take two columns.
const wideLen = (t: string): number => [...t].reduce((n, c) => n + ((c.codePointAt(0) ?? 0) >= 0x2e80 ? 2 : 1), 0)
// Cuts a line to `cols` terminal columns, with an ellipsis when it had to cut.
const fitCols = (t: string, cols: number): string => {
  if (wideLen(t) <= cols) return t
  let out = ''
  for (const ch of t) {
    if (wideLen(out + ch) > cols - 1) break
    out += ch
  }
  return out + '…'
}
// Pads to `cols` display columns: wide characters count two.
const padCols = (t: string, cols: number): string => t + ' '.repeat(Math.max(0, cols - wideLen(t)))
// How many lines `text` takes wrapped at spaces in `width` columns; a word wider than a line is broken.
const wrapCount = (text: string, width: number): number => {
  let n = 1
  let used = 0
  for (const w of text.split(/\s+/).filter(Boolean)) {
    const len = wideLen(w)
    if (used === 0) used = len
    else if (used + 1 + len <= width) used += 1 + len
    else {
      n++
      used = len
    }
    while (used > width) {
      n++
      used -= width
    }
  }
  return n
}
// The details block sits 2 columns in and a checklist line is indented further: both take room from the wrap width.
export const detailLineCount = (a: AgentRun, at: number, cols: number): number =>
  detailLines(a, at).reduce((n, l) => n + wrapCount(l, Math.max(10, cols - 2 - (l.length - l.trimStart().length))), 0)

// The plan and the work in one list: a row per planned task in plan order (a task that has not started is
// waiting, with what it waits for), then the agents that belong to no task. A row keeps its place while its
// state changes, so nothing jumps.
export type TaskRow = { n?: number; title: string; tier: string; after: number[]; a?: AgentRun; accepted?: boolean; why?: string; stage?: number; runs?: AgentRun[] }

// Reruns of one title that followed each other are one card: the latest run, its round at least the number of runs.
// Runs that were going at the same time stay apart. A retry takes the place of a failed run before a finished one.
const rerunsOf = (list: readonly AgentRun[]): { a: AgentRun; runs: AgentRun[] }[] => {
  const endOf = (a: AgentRun): number => (a.status === 'running' ? Infinity : (a.endedAt ?? a.startedAt))
  const chains: AgentRun[][] = []
  for (const a of [...list].sort((x, y) => x.startedAt - y.startedAt)) {
    const free = chains.filter(c => endOf(c[c.length - 1]) <= a.startedAt)
    const rank = (c: AgentRun[]): number => Number(c[c.length - 1].status === 'failed')
    const into = free.sort((x, y) => rank(y) - rank(x) || endOf(y[y.length - 1]) - endOf(x[x.length - 1]))[0]
    if (into) into.push(a)
    else chains.push([a])
  }
  return chains.map(runs => {
    const latest = runs[runs.length - 1]
    return { a: runs.length > 1 ? { ...latest, round: Math.max(latest.round, runs.length) } : latest, runs }
  })
}

// The stage an agent with no task belongs to: the one that appeared last before it started. Of stages that appeared in one
// call, the last whose own tasks had begun by then, else the first of them.
const stageAtStart = (f: Flow, a: AgentRun, begun: ReadonlyMap<number, number>): number | undefined => {
  const all = [...new Set((f.tasks ?? []).map(t => t.stage ?? 1))].sort((x, y) => x - y)
  const since = (k: number): number => f.stageAt?.[k - 1] ?? 0
  const before = all.filter(k => since(k) <= a.startedAt)
  if (!before.length) return all[0]
  const newest = Math.max(...before.map(since))
  const tied = before.filter(k => since(k) === newest)
  return tied.filter(k => (begun.get(k) ?? Infinity) <= a.startedAt).pop() ?? tied[0]
}

export const taskRowsOf = (f: Flow | null, list: AgentRun[]): TaskRow[] => {
  const tasks = f ? (f.tasks ?? []) : []
  const used = new Set<string>()
  const rows: TaskRow[] = []
  const begun = new Map<number, number>()
  tasks.forEach((t, i) => {
    const mine = list.filter(a => norm(a.description) === norm(t.title))
    const stage = t.stage ?? 1
    // A finished job keeps its plan, minus tasks that never started.
    const accepted = { ...(t.accepted === undefined ? {} : { accepted: t.accepted }), ...(t.why ? { why: t.why } : {}) }
    if (!mine.length && !f?.isFinished) rows.push({ n: i + 1, title: t.title, tier: t.tier, after: t.after, stage, ...accepted })
    for (const a of mine) {
      used.add(a.id)
      begun.set(stage, Math.min(begun.get(stage) ?? Infinity, a.startedAt))
    }
    for (const c of rerunsOf(mine)) rows.push({ n: i + 1, title: t.title, tier: t.tier, after: t.after, stage, a: c.a, runs: c.runs, ...accepted })
  })
  // Agents with no task, in the order they came; reruns merge within their stage.
  const alike = new Map<string, { stage?: number; runs: AgentRun[] }>()
  for (const a of list) {
    if (used.has(a.id)) continue
    const stage = f && tasks.length ? stageAtStart(f, a, begun) : undefined
    const title = norm(a.description)
    const key = title ? `${stage}:${title}` : `id:${a.id}`
    const group = alike.get(key)
    if (group) group.runs.push(a)
    else alike.set(key, { stage, runs: [a] })
  }
  const order = new Map(list.map((a, i) => [a.id, i]))
  const loose = [...alike.values()].flatMap(g => rerunsOf(g.runs).map(c => ({ ...c, stage: g.stage })))
  loose.sort((x, y) => (order.get(x.runs[0].id) ?? 0) - (order.get(y.runs[0].id) ?? 0))
  for (const { a, runs, stage } of loose) rows.push({ title: a.description || a.type, tier: tierOf(a.type), after: [], a, runs, ...(stage === undefined ? {} : { stage }) })
  return rows
}

// The stages of the plan that have cards, oldest first. A stage closes by itself once a later one exists and nothing in it
// is running, waiting or failed; what the user opened or closed stays that way.
export type Stage = { key: string; name: string; rows: TaskRow[]; done: number; total: number; isOpen: boolean }
export const stagesOf = (f: Flow | null, rows: readonly TaskRow[], toggled: Record<string, boolean> = {}): Stage[] => {
  const numbers = [...new Set([...(f?.tasks ?? []).map(t => t.stage ?? 1), ...rows.map(r => r.stage ?? 1)])].sort((x, y) => x - y)
  const filled = numbers.map((k, i) => ({ k, i, mine: rows.filter(r => (r.stage ?? 1) === k) })).filter(x => x.mine.length)
  const runs = rows.flatMap(r => (r.a ? [r.a] : []))
  return filled.map(({ k, i, mine }, at) => {
    const key = `${k}@${f?.stageAt?.[k - 1] ?? 0}`
    const busy = mine.some(r => !r.a || r.a.status === 'running' || (r.a.status === 'failed' && !isSuperseded(r.a, runs)))
    const name = (f?.tasks ?? []).find(t => (t.stage ?? 1) === k && t.stageLabel)?.stageLabel ?? `${tr().stageWord} ${i + 1}`
    return { key, name, rows: mine, done: mine.filter(r => r.a?.status === 'done').length, total: mine.length, isOpen: toggled[key] ?? (at === filled.length - 1 || busy) }
  })
}

// The cards that get a Details button: every run, or when there are many the open ones, then running, then failed, up to MAX_DETAIL_ROWS.
export const MAX_DETAIL_ROWS = 12
export const detailRowsOf = (rows: readonly TaskRow[], open: readonly string[]): TaskRow[] => {
  const mine = rows.filter(r => r.a)
  if (mine.length <= MAX_DETAIL_ROWS) return mine
  const rank = (r: TaskRow): number => (open.includes(r.a?.id ?? '') ? 0 : r.a?.status === 'running' ? 1 : r.a?.status === 'failed' ? 2 : 3)
  const keep = new Set([...mine.keys()].sort((x, y) => rank(mine[x]) - rank(mine[y]) || x - y).slice(0, MAX_DETAIL_ROWS))
  return mine.filter((_, i) => keep.has(i))
}

// The plan as a picture: a card with a crab per task, arrows from what a task waits for, layer by layer (a task
// sits one layer below everything it waits for). A card keeps its place while its colour and bar change, so nothing
// jumps; tasks with no plan (agents Claude started on its own) form one wrapping grid.
const CARD_GAP = 10
const LAYER_GAP = 24

export const layersOf = (rows: readonly TaskRow[]): number[] => {
  const byN = new Map<number, TaskRow[]>()
  for (const r of rows) if (r.n) byN.set(r.n, [...(byN.get(r.n) ?? []), r])
  const memo = new Map<number, number>()
  // A dependency back into the search is part of a cycle: it counts as layer 0 and is not remembered.
  const visiting = new Set<number>()
  const depth = (n: number): number => {
    if (memo.has(n)) return memo.get(n) as number
    const r = byN.get(n)?.[0]
    if (!r || visiting.has(n)) return 0
    visiting.add(n)
    const d = r.after.filter(x => x !== n && byN.has(x)).reduce((m, x) => Math.max(m, depth(x) + 1), 0)
    visiting.delete(n)
    memo.set(n, d)
    return d
  }
  const planned = rows.map(r => (r.n ? depth(r.n) : -1))
  const last = Math.max(-1, ...planned)
  return planned.map(d => (d >= 0 ? d : last >= 0 ? last + 1 : 0))
}

// The engine refuses an Svg past 131072 characters, so a long stage shows the cards that matter most (the ones not done
// yet, in plan order) and counts the rest.
// A costume crab is up to 9 KB of drawing, a plain one under 1 KB: costumes while the whole run has FULL_CRABS cards or fewer.
export const MAX_CARDS = 24
export const SVG_LIMIT = 131_072
// The rows that get a card, and so a Details button: all of them, or past the cap the ones not done yet first, in plan order,
// then the newest finished ones (the oldest finished cards give way, so a long run does not keep its first cards forever).
export const shownRowsOf = (all: readonly TaskRow[], cap = MAX_CARDS): TaskRow[] => {
  if (all.length <= cap) return [...all]
  const isDone = (i: number) => all[i].a?.status === 'done'
  const keep = new Set([...all.keys()].sort((x, y) => Number(isDone(x)) - Number(isDone(y)) || (isDone(x) ? y - x : x - y)).slice(0, cap))
  return all.filter((_, i) => keep.has(i))
}
// A title that does not fit on one line takes two, broken at a space; the second line is cut with an ellipsis.
export const titleLines = (text: string, size: number, maxW: number): string[] => {
  if (textWidth(text, size) <= maxW) return [text]
  let first = ''
  for (const w of text.split(' ')) {
    const next = first ? `${first} ${w}` : w
    if (textWidth(next, size) > maxW) break
    first = next
  }
  return first ? [first, fitText(text.slice(first.length).trim(), size, maxW)] : [fitText(text, size, maxW)]
}
export const FULL_CRABS = 9
// What a stage's drawing takes from the whole run: costumes, crab colours, files two agents share and the legend.
export type PlanOptions = { cap?: number; rich?: boolean; tintFrom?: number; collisions?: Collision[]; legend?: boolean; seen?: ReadonlySet<string> }
export const planSvg = (W: number, all: readonly TaskRow[], at: number, o: PlanOptions = {}): { source: string; height: number; seen: Set<string> } => {
  const s = tr()
  const rows = shownRowsOf(all, o.cap)
  const omitted = all.length - rows.length
  const wide = W - GP * 2
  const rich = o.rich ?? rows.length <= FULL_CRABS
  const cardLabel = (r: TaskRow): string => `${r.n ? `${r.n}. ` : ''}${r.title}`
  const base = 164
  const layers = layersOf(rows)
  const widest = Math.max(1, ...[...new Set(layers)].map(l => layers.filter(x => x === l).length))
  const perRow = Math.max(1, Math.floor((wide + CARD_GAP) / (base + CARD_GAP)))
  const cols = Math.min(perRow, widest)
  const cw = Math.min(260, Math.floor((wide - (cols - 1) * CARD_GAP) / cols))
  const depth = Math.max(0, ...layers)
  // Cards are taller when some title needs two lines (decided from the titles, so it does not change while the job runs).
  const two = rows.some(r => textWidth(cardLabel(r), 12) > cw - 64)
  // The orchestrator's reason for the tier gets a line of its own when any card has one (decided from the plan, so cards do not resize).
  const whyOf = (r: TaskRow): string => r.a?.why ?? r.why ?? ''
  const hasWhy = rows.some(r => whyOf(r))
  const ch = (two ? 82 : 70) + (hasWhy ? 14 : 0)
  const place = new Map<number, { x: number; y: number }>()
  let y = 6
  for (let l = 0; l <= depth; l++) {
    const idx = rows.map((_, i) => i).filter(i => layers[i] === l)
    if (!idx.length) continue
    idx.forEach((i, k) => place.set(i, { x: GP + (k % perRow) * (cw + CARD_GAP), y: y + Math.floor(k / perRow) * (ch + CARD_GAP) }))
    y += Math.ceil(idx.length / perRow) * (ch + CARD_GAP) - CARD_GAP + LAYER_GAP
  }
  let height = Math.ceil(y - LAYER_GAP + 10) + (omitted ? 22 : 0)
  const seen = new Set<string>()
  const edges: string[] = []
  const cards: string[] = []
  // Files two working agents both touched: a red dashed line between their cards and a mark on each.
  const hits = new Map<number, string[]>()
  for (const c of (o.collisions ?? collisionsOf(rows.flatMap(r => (r.a ? [r.a] : [])))).slice(0, 10)) {
    const ia = rows.findIndex(r => r.a?.id === c.a.id)
    const ib = rows.findIndex(r => r.a?.id === c.b.id)
    for (const i of [ia, ib]) if (i >= 0) hits.set(i, [...(hits.get(i) ?? []), c.file])
    const pa = place.get(ia)
    const pb = place.get(ib)
    // Cards in two stages are two drawings: both carry the mark, with no line between them.
    if (!pa || !pb) continue
    edges.push(`<line x1="${mx(W, pa.x + cw / 2)}" y1="${pa.y + ch / 2}" x2="${mx(W, pb.x + cw / 2)}" y2="${pb.y + ch / 2}" stroke="${C_FAIL}" stroke-width="2.4" stroke-dasharray="6 4" opacity="0.9"/>`)
  }
  // A failed run that a later run of the same task (same title) followed has been retried: it stays as a faded card.
  const retried = (r: TaskRow): boolean => {
    const key = r.a ? norm(r.a.description) : ''
    return !!r.a && key !== '' && isSuperseded(r.a, rows.flatMap(q => (q.a ? [q.a] : [])))
  }
  rows.forEach((r, i) => {
    const to = place.get(i)
    if (!to) return
    for (const dep of [...new Set(r.after)].slice(0, 8)) {
      const j = rows.findIndex(q => q.n === dep)
      const from = j >= 0 ? place.get(j) : undefined
      // An arrow runs from a lower stage to a higher one: no arrow back to itself or around a cycle.
      if (!from || edges.length >= 60 || (layers[j] ?? 0) >= (layers[i] ?? 0)) continue
      const sx = mx(W, from.x + cw / 2)
      const tx = mx(W, to.x + cw / 2)
      const sy = from.y + ch
      const ty = to.y
      const done = rows[j]?.a?.status === 'done'
      const mid = (sy + ty) / 2
      edges.push(`<path d="M${sx} ${sy}C${sx} ${mid} ${tx} ${mid} ${tx} ${ty - 2}" fill="none" stroke="${done ? C_DONE : '#9a9a96'}" stroke-opacity="${done ? 0.9 : 0.5}" stroke-width="1.6"/><path d="M${tx - 3.5} ${ty - 6}L${tx} ${ty - 1}L${tx + 3.5} ${ty - 6}" fill="none" stroke="${done ? C_DONE : '#9a9a96'}" stroke-opacity="${done ? 0.9 : 0.5}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`)
    }
    const a = r.a
    const tier = a ? tierOf(a.type) : r.tier in TIER_COLOR ? r.tier : 'other'
    const isQuiet = a ? isStalled(a, at) : false
    const status = !a ? 'planned' : isQuiet ? 'stalled' : isLimited(a) ? 'limit' : isStopped(a) ? 'stopped' : a.status
    const superseded = retried(r)
    const silent = !!a && hasNoReport(a)
    const edge = status === 'failed' ? C_FAIL : status === 'running' ? C_RUN : status === 'stalled' || status === 'limit' || status === 'stopped' || silent ? C_CHECK : status === 'done' ? C_DONE : '#9a9a96'
    const loop = a ? loopOf(a) : null
    const stopWord = status === 'limit' ? s.limitWord : status === 'stopped' ? s.stoppedWord : s.failed
    // A retry says which round it is, in front, where a long status line cannot cut it off.
    const roundTag = `${a && a.round >= 2 ? `${s.round} ${a.round} · ` : ''}${a?.status === 'done' && r.accepted === false ? `${s.returnedWord} · ` : ''}`
    const subBody = !a
      ? r.after.length ? `${s.after} ${r.after.join(', ')}` : ''
      : a.status === 'failed'
        ? a.result ? `${stopWord} · ${a.result}` : stopWord
        : isQuiet
          ? `${s.stalled} ${fmtTime(at - (a.lastAt ?? a.startedAt))}`
          : a.status === 'running'
            ? a.stepTotal
              ? `${s.stepWord} ${stepsDone(a)}/${a.stepTotal}${a.stepNote ? ` · ${a.stepNote}` : ''}`
              : isOther(a)
              ? `${a.action ? `${a.action} · ` : ''}${fmtTime(elapsed(a, at))}`
              : (a.action ?? (isGateType(a.type) ? `${(s.role as Record<string, string>)[tier] ?? tier} · ${s.thinking} ${fmtTime(at - (a.lastAt ?? a.startedAt))}` : fmtTime(elapsed(a, at))))
            : silent ? `${s.noReport} · ${fmtTime(elapsed(a, at))}` : fmtTime(elapsed(a, at))
    const sub = `${roundTag}${subBody}`
    // Which model does the task: the one that ran it, or the one it is planned for, with its effort ("Sonnet 5.5 · low").
    const modelText = a ? `${plannedModel(a) ? `${s.ranAs} ` : ''}${cardModel(a)}${mainMark(a)}` : tierModel(tier)
    // The pulse, on the model line: calls in the last five minutes, a bar per half minute; a flat line says nothing is happening.
    // The model has the whole line; the pulse takes what is left of it, the newest bars, and under four of them it is left out.
    const room = Math.max(30, cw - 50)
    // Model and effort are never cut: a line that is too long gives up "ran as" first, then writes "main model" as "*"; the hover keeps all of it.
    const shortLine = [modelText, ...(a ? [`${cardModel(a)}${mainMark(a)}`, `${cardModel(a)}${a.mainModel ? '*' : ''}`, `${cardModel(a).replace(' · ', '·')}${a.mainModel ? '*' : ''}`, `${cardModel(a).replace(/(?: [\d.]+)? · /, '·')}${a.mainModel ? '*' : ''}`] : [])]
    const modelLine = shortLine.find(t => textWidth(t, 11.5) <= room) ?? shortLine[shortLine.length - 1]
    const bars = a?.status === 'running' && !isOther(a) ? Math.min(10, Math.floor((room - textWidth(modelLine, 11.5) - 6) / 5)) : 0
    const pulseOn = bars >= 4
    const spark = (() => {
      if (!a || !pulseOn) return ''
      const base = to.y + (two ? 65 : 52)
      const on: string[] = []
      const off: string[] = []
      pulseOf(a.ticks, at).slice(-bars).forEach((n, k) => {
        const h = n ? Math.min(10, 3 + n * 2.5) : 1.5
        ;(n ? on : off).push(`M${mx(W, to.x + cw - 4 - (bars - k) * 5, 3)} ${base - h}h3v${h}h-3z`)
      })
      return `<g><title>${xml(s.pulse)}</title><path class="k" d="${off.join('')}"/><path fill="${edge}" d="${on.join('')}"/></g>`
    })()
    const subText = T(W, 'm', to.x + 44, to.y + (two ? 48 : 35), 11.5, 400, fitText(sub, 11.5, room), 'start')
    const modelDrawn = T(W, 'm', to.x + 44, to.y + (two ? 64 : 51), 11.5, 500, fitText(modelLine, 11.5, room), 'start')
    const model = modelLine === modelText ? modelDrawn : `<g><title>${xml(modelText)}</title>${modelDrawn}</g>`
    const why = whyOf(r) ? T(W, 'm', to.x + 44, to.y + (two ? 77 : 64), 10.5, 400, fitText(whyOf(r), 10.5, Math.max(30, cw - 50)), 'start') : ''
    // A card that may be looping gets an amber mark under its crab; the words are in its hover text.
    const loopMark = loop
      ? `<g><title>${xml(`${s.looping} ${loop.kind === 'failed' ? s.sameFailed : s.sameFile} ×${loop.n}. ${s.loopHint}`)}</title><rect x="${mx(W, to.x + 8, 30)}" y="${to.y + ch - 20}" width="30" height="15" rx="7.5" fill="${C_CHECK}"/>${T(W, 't', to.x + 13, to.y + ch - 8.5, 10.5, 800, `↻${loop.n}`, 'start', ' style="fill:#1f1f1f"')}</g>`
      : ''
    // The bar along the bottom says how far: full when done or failed, partial while the agent reports steps; otherwise nothing to say.
    const pct = !a ? -1 : a.status === 'done' || a.status === 'failed' ? 1 : a.stepTotal ? (progressOf(a) ?? 0) : -1
    const bx = to.x + 8
    const bw = cw - 16
    const bar = pct < 0 ? '' : `<rect class="k" x="${mx(W, bx, bw)}" y="${to.y + ch - 7}" width="${bw}" height="3" rx="1.5"/><rect x="${mx(W, bx, Math.round(bw * pct))}" y="${to.y + ch - 7}" width="${Math.round(bw * pct)}" height="3" rx="1.5" fill="${edge}"/>`
    const dim = superseded ? ' opacity="0.4"' : status === 'planned' ? ' opacity="0.7"' : ''
    const clash = hits.get(i)
    const clashTitle = clash ? `<title>${xml(`${s.collision}: ${[...new Set(clash)].map(f => baseName(f)).join(', ')}`)}</title>` : ''
    const clashDot = clash ? `<circle cx="${mx(W, to.x + 8, 0)}" cy="${to.y + 8}" r="7.5" fill="${C_FAIL}"/>${T(W, 't', to.x + 5, to.y + 12, 11, 800, '!', 'start', ' style="fill:#fff"')}` : ''
    if (!superseded) seen.add(status)
    if (clash) seen.add('clash')
    if (loop) seen.add('loop')
    if (pulseOn) seen.add('pulse')
    cards.push(`<g${dim}>${clashTitle}<rect class="tile" x="${mx(W, to.x, cw)}" y="${to.y}" width="${cw}" height="${ch}" rx="8"/>
<rect x="${mx(W, to.x, cw)}" y="${to.y}" width="${cw}" height="${ch}" rx="8" fill="none" stroke="${edge}" stroke-width="${status === 'planned' ? 1 : 1.6}"${status === 'planned' ? ' stroke-dasharray="4 3"' : ''}/>
${rowCrab(W, to.x + 6, to.y + Math.round((ch - 31) / 2) - 2, a && isOther(a) ? (a.codex?.tool && a.codex.tool !== 'gemini' ? a.codex.tool : a.type === GEMINI_TYPE ? codexCostume(r.title, 'Codex').replace('codex', 'gemini') : codexCostume(r.title, a.codex?.review ? 'Codex review' : 'Codex')) : rich ? cardCostume(r.title, a ? a.type : r.tier, a ? costumeOf(a.type) : tier) : 'other', !a, status === 'running').replaceAll('#D97757', CRAB_TINTS[(i + (o.tintFrom ?? 0)) % CRAB_TINTS.length])}
${titleLines(cardLabel(r), 12, Math.max(30, cw - 64)).slice(0, 2).map((line, k) => T(W, 't', to.x + 44, to.y + 20 + k * 13, 12, 600, line, 'start')).join('')}
${subText}${model}${why}${spark}${loopMark}${bar}
${statusMark(mx(W, to.x + cw - 12), to.y + 12, status === 'stalled' ? 'planned' : status, edge)}${clashDot}</g>`)
  })
  // What the marks on the cards mean: only the ones that are on the screen now.
  const own = new Set(seen)
  for (const k of o.seen ?? []) seen.add(k)
  const legend: { icon: string; text: string }[] = []
  const mark = (status: string, color: string) => statusMark(0, 0, status, color)
  if (seen.has('running')) legend.push({ icon: mark('running', C_RUN), text: s.legendWorking })
  if (seen.has('done')) legend.push({ icon: mark('done', C_DONE), text: s.doneN })
  if (seen.has('planned')) legend.push({ icon: mark('planned', '#9a9a96'), text: s.legendWaiting })
  if (seen.has('failed')) legend.push({ icon: mark('failed', C_FAIL), text: s.failed })
  if (seen.has('limit')) legend.push({ icon: mark('limit', C_CHECK), text: s.limitWord })
  if (seen.has('stopped')) legend.push({ icon: mark('stopped', C_CHECK), text: s.stoppedWord })
  if (seen.has('clash')) legend.push({ icon: `<circle r="6" fill="${C_FAIL}"/><text x="-2.6" y="3.2" font-size="9" font-weight="800" font-family="${FONT}" style="fill:#fff">!</text>`, text: s.legendClash })
  if (seen.has('loop')) legend.push({ icon: `<rect x="-9" y="-6.5" width="18" height="13" rx="6.5" fill="${C_CHECK}"/><text x="-7" y="3.4" font-size="9.5" font-weight="800" font-family="${FONT}" style="fill:#1f1f1f">↻3</text>`, text: s.legendLoop })
  if (seen.has('pulse')) legend.push({ icon: `<path fill="${C_RUN}" d="M-7 4h2.4v-3h-2.4zM-3.6 4h2.4v-7h-2.4zM-0.2 4h2.4v-5h-2.4zM3.2 4h2.4v-9h-2.4z"/>`, text: s.legendPulse })
  let legendSvg = ''
  let legendH = 0
  if (o.legend !== false && legend.length) {
    let lx = GP
    let ly = height - (omitted ? 22 : 0) + 4
    for (const item of legend) {
      const w = 22 + textWidth(item.text, 10.5) + 16
      if (lx + w > W - GP && lx > GP) {
        lx = GP
        ly += 20
      }
      legendSvg += `<g transform="translate(${mx(W, lx + 7, 0)} ${ly + 9})">${item.icon}</g>${T(W, 'm', lx + 18, ly + 13, 10.5, 400, item.text, 'start')}`
      lx += w
    }
    legendH = ly + 22 - (height - (omitted ? 22 : 0))
  }
  height += legendH
  const more = omitted ? T(W, 's', GP, height - 8, 12, 400, `+${omitted} ${agentsWord(omitted)}`, 'start') : ''
  return { source: svg(W, height, `${edges.join('')}${cards.join('\n')}${legendSvg}${more}`), height, seen: own }
}

// The open stages' drawings, null for a closed one. Each is its own Svg and held to the engine's limit by itself: plain
// crabs first, then fewer cards. The marks of every drawing share one legend, under the last of them.
export type StageDrawing = { cap: number; source: string; height: number }
export const stageDrawings = (W: number, stages: readonly Stage[], all: readonly TaskRow[], at: number): (StageDrawing | null)[] => {
  const collisions = collisionsOf(all.flatMap(r => (r.a ? [r.a] : [])))
  const last = stages.map(g => g.isOpen).lastIndexOf(true)
  const seen = new Set<string>()
  return stages.map((g, i) => {
    if (!g.isOpen) return null
    const tintFrom = stages.slice(0, i).reduce((n, q) => n + q.total, 0)
    // Costumes are decided on the whole run.
    let rich = all.length <= FULL_CRABS
    let cap = Math.min(MAX_CARDS, g.total)
    const draw = () => planSvg(W, g.rows, at, { rich, collisions, cap, tintFrom, legend: i === last, seen: i === last ? seen : undefined })
    let d = draw()
    while (d.source.length > SVG_LIMIT && (rich || cap > 1)) {
      if (rich) rich = false
      else cap = Math.floor(cap * 0.75)
      d = draw()
    }
    for (const k of d.seen) seen.add(k)
    return { cap, source: d.source, height: d.height }
  })
}

// --- desktop drawings of the grouped view.

const C_DONE = '#3FB68B'
// Working is blue; amber is kept for warnings (a usage window past 80%, a stalled or looping agent).
const C_RUN = '#4F8CF5'
const C_FAIL = '#E5484D'
// A checker's FAIL: a finding, not a broken agent.
const C_CHECK = '#D4A24C'
// Every usage bar is green until a threshold turns it amber or red. C_OTHER colours Codex's cards.
const C_OTHER = '#9B8AF5'
// Each provider carries its official mark in its official colour (paths from the Simple Icons set, 24×24).
const ICON_W = 15
const OPENAI_PATH = 'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z'
const CLAUDE_PATH = 'm4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z'
const C_CLAUDE = '#D97757'
// The Gemini and OpenCode marks (Simple Icons).
const GEMINI_PATH = 'M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81'
const OPENCODE_PATH = 'M22 24H2V0h20zM17 4.8H7v14.4h10z'
// '' is a black-and-white mark, drawn in the theme's text colour. Gemini's official mark is a gradient.
const PROVIDERS = {
  claude: ['Claude', CLAUDE_PATH, C_CLAUDE],
  openai: ['Codex', OPENAI_PATH, ''],
  gemini: ['Gemini', GEMINI_PATH, 'url(#gem)'],
  opencode: ['OpenCode', OPENCODE_PATH, ''],
  vibe: ['Mistral Vibe', LOGOS.vibe, '#FA520F'],
  copilot: ['Copilot', LOGOS.copilot, ''],
  qwen: ['Qwen', LOGOS.qwen, '#615CED'],
  ollama: ['Ollama', LOGOS.ollama, ''],
  lmstudio: ['LM Studio', LOGOS.lmstudio, ''],
  lumo: ['Lumo', LOGOS.lumo, '#6D4AFF'],
} as const
type Provider = keyof typeof PROVIDERS
const GEM_DEFS = '<defs><linearGradient id="gem" gradientUnits="userSpaceOnUse" x1="0" y1="24" x2="24" y2="0"><stop offset="0" stop-color="#4285F4"/><stop offset=".55" stop-color="#9B72CB"/><stop offset="1" stop-color="#D96570"/></linearGradient></defs>'
const mark = (left: number, provider: Provider): string => {
  const [name, path, color] = PROVIDERS[provider]
  return `<g transform="translate(${left} 10) scale(${ICON_W / 24})" ${color ? `fill="${color}"` : 'class="t"'}><title>${name}</title>${provider === 'gemini' ? GEM_DEFS : ''}<path d="${path}"/></g>`
}
const GP = 6
const MAX_FINISHED_ROWS = 60

const fmtSpan = (ms: number): string => {
  const m = Math.floor(Math.max(0, ms) / 60000)
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : m ? `${m}m ${Math.floor(ms / 1000) % 60}s` : fmtTime(ms)
}

const crabAt = (W: number, x: number, y: number, costume: string, scale: number, isWalking: boolean): string =>
  crab(mx(W, x, crabWidth(scale)), y, costume, false, isWalking, scale, isRtl())

const T = (W: number, cls: string, x: number, y: number, size: number, weight: number, text: string, side: 'start' | 'end', extra = ''): string =>
  `<text class="${cls}" ${side === 'start' ? startText(W, x, y) : endText(W, x, y, true)} font-family="${FONT}" font-size="${size}" font-weight="${weight}"${extra}>${xml(text)}</text>`

const sectionLabel = (W: number, y: number, text: string): string =>
  T(W, 'm', GP, y, 10.5, 700, isRtl() ? text : text.toUpperCase(), 'start', isRtl() ? '' : ' letter-spacing="1.2"')

const countsText = (g: { done: number; running: number; failed: number; limited?: number; stopped?: number; fails?: number }): string => {
  const s = tr()
  return [g.done ? `${g.done} ${s.doneN}` : '', g.running ? `${g.running} ${s.isRunning}` : '', g.failed ? `${g.failed} ${s.failedN}` : '', g.limited ? `${g.limited} ${s.limitWord}` : '', g.stopped ? `${g.stopped} ${s.stoppedWord}` : '', g.fails ? `${g.fails} FAIL` : ''].filter(Boolean).join(' · ') || `0 ${s.doneN}`
}

// The least width the status header leaves its title.
const TITLE_MIN = 60

// Your usage as two small meters, each named: "5h ▮▮▯▯ 45% ↻ 27m    7d ▮▯▯▯ 40%". The bar fills with the share used
// and turns amber from 80% and red from 95%, where duo's guard acts; the reset time belongs to the 5-hour window. Empty off a subscription.
const providerOf = (type: string): Provider => {
  if (type === CODEX_TYPE) return 'openai'
  const cli = type.endsWith(':session') ? type.slice(0, -8) : ''
  return Object.hasOwn(PROVIDERS, cli) ? (cli as Provider) : 'claude'
}
const limitMeters = (W: number, lim: readonly Limit[], nowMs: number, list: readonly AgentRun[] = [], have: readonly string[] = []): { source: string; width: number; hasUsage: boolean } => {
  // How many agents of each provider are working right now, shown beside its mark.
  const running = Object.fromEntries(Object.keys(PROVIDERS).map(p => [p, 0])) as Record<Provider, number>
  for (const a of list) if (a.status === 'running') running[providerOf(a.type)]++
  const meters = [...WINDOWS, ...lim.flatMap(l => (l.label ? [[l.kind, l.label] as const] : []))].flatMap(([kind, label]) => {
    const l = lim.find(x => x.kind === kind)
    if (!l || !Number.isFinite(l.percentUsed) || hasReset(l, nowMs)) return []
    const at = l.resetsAt ? Date.parse(l.resetsAt) : Number.NaN
    const hasLeft = nowMs && Number.isFinite(at) && at > nowMs
    // Every window names the time left to its reset ("2h 15m", "4d 22h", "Codex 4d 22h") in place of its length,
    // which stays only while no reset is known.
    const time = hasLeft ? timeLeft(at - nowMs) : ''
    const short = l.label ? (time ? label.split(' ')[0] : label) : time || label
    const left = l.label ? time : ''
    const reset = ''
    // `raw` is what the thresholds read: 79.6% rounds to 80 but is not at the cap yet.
    return [{ short, left, alt: l.label ? label.split(' ')[0] : label, pct: Math.max(0, Math.min(100, Math.round(l.percentUsed))), raw: l.percentUsed, reset, isOther: !!l.label }]
  }).map((it, i, all) => ({ ...it, mark: it.isOther ? 'openai' : all.findIndex(x => !x.isOther) === i ? 'claude' : '' }))
  // A provider with no meter of its own (Gemini has none) still gets its mark: while agents work, or when installed.
  const bare = (Object.keys(PROVIDERS) as Provider[])
    .filter(p => (running[p] || have.includes(p)) && !meters.some(m => m.mark === p))
    .map(p => ({ short: '', left: '', alt: '', pct: 0, raw: 0, reset: '', isOther: p !== 'claude', mark: p, isBare: true }))
  const items = [...meters.map(m => ({ ...m, isBare: false })), ...bare]
  if (!items.length) return { source: '', width: 0, hasUsage: false }
  // The meters leave the title its minimum room. On a narrow pane they give up the reset time, then the cap pill (the
  // colour still says it), then most of the bar.
  // The meters have a row of their own under the title, so only the pane's margins limit them.
  const room = W - GP * 2
  const place = (BAR: number, withReset: boolean, withCap: boolean, isCompact = false) => {
    const placed = []
    let x = 0
    for (const [k, it] of items.entries()) {
      if (k) x += it.isBare ? 9 : 16
      const count = it.mark ? running[it.mark as keyof typeof running] : 0
      const countW = count ? Math.ceil(textWidth(`${count}`, 11.5)) + 5 : 0
      if (it.isBare) {
        placed.push({ ...it, count, nameW: 0, pre: 0, pctText: '', capW: 0, capX: 0, x, barX: 0, pctX: 0, resetX: 0 })
        x += ICON_W + countW
        continue
      }
      const pctText = `${it.pct}%`
      // The name, then the time left in a quieter weight; a hair of margin because digits run wider than measured.
      const short = isCompact ? it.alt : it.short
      const left = isCompact ? '' : it.left
      const nameW = (it.isOther && short === 'Codex' ? ICON_W : Math.ceil(textWidth(short, 11.5)) + 1) + (it.isOther ? countW : 0)
      const leftW = left ? 5 + Math.ceil(textWidth(left, 11)) + 1 : 0
      // The Claude mark leads the first of our own windows; the OpenAI mark stands in for Codex's name.
      const pre = it.mark === 'claude' ? ICON_W + countW + 5 : 0
      const labelW = pre + nameW + leftW
      const pctW = textWidth(pctText, 11.5)
      // From 80% a small pill says the window is at its cap: duo's guard is acting.
      const capW = withCap && !it.isOther && it.raw >= LIMIT_WARN_PCT ? Math.ceil(textWidth(tr().capWord, 9.5)) + 10 : 0
      const capX = x + labelW + 8 + BAR + 5 + pctW + 5
      const reset = withReset ? it.reset : ''
      const at = { ...it, count, short, left, reset, nameW, pre, pctText, capW, capX, x, barX: x + labelW + 8, pctX: x + labelW + 8 + BAR + 5, resetX: x + labelW + 8 + BAR + 5 + pctW + (capW ? 5 + capW : 0) + 10 }
      placed.push(at)
      x = reset ? at.resetX + textWidth(reset, 11) : at.pctX + pctW + (capW ? 5 + capW : 0)
    }
    return { BAR, placed, x }
  }
  const tryFit = () => {
  let fit = place(34, true, true)
  if (fit.x > room) fit = place(34, false, true)
  if (fit.x > room) fit = place(34, false, false)
  if (fit.x > room) fit = place(16, false, false)
  // Last, the windows go back to their short names: the time left needs the room.
  if (fit.x > room) fit = place(16, false, false, true)
  return fit
  }
  // With no room left, idle marks give way, the last one first; a mark with a number stays.
  let fit = tryFit()
  while (fit.x > room) {
    const i = items.map(it => it.isBare && !running[it.mark as Provider]).lastIndexOf(true)
    if (i < 0) break
    items.splice(i, 1)
    fit = tryFit()
  }
  const { BAR, placed, x } = fit
  const x0 = GP
  const out = placed.map(it => {
    const color = it.raw >= LIMIT_HIGH_PCT ? C_FAIL : it.raw >= LIMIT_WARN_PCT ? C_CHECK : C_DONE
    const fill = Math.max(it.pct ? 3 : 0, Math.round((BAR * it.pct) / 100))
    const logo = it.mark ? mark(mx(W, x0 + it.x, ICON_W), it.mark as Provider) : ''
    const icon = `${logo}${it.count ? T(W, 't', x0 + it.x + ICON_W + 4, 21, 11.5, 700, `${it.count}`, 'start', ' font-variant-numeric="tabular-nums"') : ''}`
    if (it.isBare) return icon
    const name = it.mark === 'openai' ? '' : T(W, 's', x0 + it.x + it.pre, 21, 11.5, 500, it.short, 'start')
    return `${icon}${name}${it.left ? T(W, 'm', x0 + it.x + it.pre + it.nameW + 5, 21, 11, 500, it.left, 'start', ' font-variant-numeric="tabular-nums"') : ''}<rect class="k" x="${mx(W, x0 + it.barX, BAR)}" y="14" width="${BAR}" height="6" rx="3"/>${fill ? `<rect x="${mx(W, x0 + it.barX, fill)}" y="14" width="${fill}" height="6" rx="3" fill="${color}"/>` : ''}${T(W, 't', x0 + it.pctX, 21, 11.5, 600, it.pctText, 'start', ' font-variant-numeric="tabular-nums"')}${it.capW ? `<g><title>${xml(tr().capHint)}</title><rect x="${mx(W, x0 + it.capX, it.capW)}" y="10.5" width="${it.capW}" height="14" rx="7" fill="${color}"/><text x="${mx(W, x0 + it.capX + it.capW / 2)}" y="20.6" text-anchor="middle" font-family="${FONT}" font-size="9.5" font-weight="700" style="fill:${inkOn(color)}">${xml(tr().capWord)}</text></g>` : ''}${it.reset ? T(W, 'm', x0 + it.resetX, 21, 11, 400, it.reset, 'start', ' font-variant-numeric="tabular-nums"') : ''}`
  })
  return { source: out.join(''), width: Math.ceil(x), hasUsage: meters.length > 0 }
}

// Whole minutes of prompt cache left, 0 once it ran out; null before the first answer.
export const cacheLeft = (until: number | null | undefined, nowMs: number): number | null =>
  typeof until === 'number' && Number.isFinite(until) && nowMs > 0 ? Math.max(0, Math.ceil((until - nowMs) / 60_000)) : null

// The top of the pane: what the job is, how far it is and what your limit is.
export const statusSvg = (
  W: number,
  list: AgentRun[],
  at: number,
  title: string,
  total: number,
  lim: readonly Limit[] = [],
  nowMs = 0,
  runUse = '',
  note = '',
  cache: number | null = null,
  counted: AgentRun[] = list,
  have: readonly string[] = [],
): { source: string; height: number } => {
  const s = tr()
  const tl = tally(counted)
  const t = totals(list, at)
  const wide = W - GP * 2
  const lt = limitTile(lim, nowMs)
  const meters = limitMeters(W, lim, nowMs, list, have)
  const cost = `≈${fmtCost(t.cost)}`
  const cacheText = cache === null ? '' : `cache ${cache}m`
  // Amber from 20 minutes, red from 10: the same marks as session-band.
  const cacheColor = cache === null || cache > 20 ? '' : ` style="fill:${cache > 10 ? C_CHECK : C_FAIL}"`
  const cacheW = cacheText ? textWidth(cacheText, 12) + 12 : 0
  const rightW = meters.hasUsage ? 0 : textWidth(cost, 12)
  const sub = [`${tl.finished}/${total} ${s.doneN}`, tl.running ? `${tl.running} ${runningWord(tl.running)}` : '', tl.failed ? `${tl.failed} ${s.failedN}` : '', tl.limited ? `${tl.limited} ${s.limitWord}` : '', tl.stopped ? `${tl.stopped} ${s.stoppedWord}` : '', list.length ? fmtSpan(t.time) : '', runUse].filter(Boolean).join(' · ')
  // The orchestrator's note takes a line under the title.
  const d = (note ? 16 : 0) + (meters.width ? 22 : 0)
  const height = 60 + d
  const wd = Math.round((wide * tl.done) / Math.max(1, total))
  const wr = Math.round((wide * tl.running) / Math.max(1, total))
  const wf = Math.round((wide * tl.failed) / Math.max(1, total))
  const wl = Math.round((wide * ((tl.limited ?? 0) + (tl.stopped ?? 0))) / Math.max(1, total))
  const seg = (from: number, w: number, color: string) => (w ? `<rect x="${mx(W, GP + from, w)}" y="${48 + d}" width="${w}" height="6" rx="3" fill="${color}"/>` : '')
  return {
    source: svg(
      W,
      height,
      `${lt?.tip ? `<title>${xml(lt.tip)}</title>` : ''}${meters.width ? `<g transform="translate(0 22)">${meters.source}</g>` : ''}${meters.hasUsage ? '' : T(W, 's', W - GP, 21, 12, 400, cost, 'end', ' font-variant-numeric="tabular-nums"')}
${T(W, 't', GP, 22, 16, 700, fitText(title || s.pane, 16, Math.max(TITLE_MIN, wide - rightW - 12)), 'start')}
${note ? T(W, 'm', GP, 40 + (meters.width ? 22 : 0), 12, 400, fitText(note, 12, wide), 'start') : ''}${T(W, 'm', GP, 42 + d, 12, 400, fitText(sub, 12, wide - cacheW), 'start')}${cacheText ? T(W, 'm', W - GP, 42 + d, 12, 400, cacheText, 'end', ` font-variant-numeric="tabular-nums"${cacheColor}`) : ''}
<rect class="k" x="${GP}" y="${48 + d}" width="${wide}" height="6" rx="3"/>${seg(0, wd, C_DONE)}${seg(wd, wr, C_RUN)}${seg(wd + wr, wf, C_FAIL)}${seg(wd + wr + wf, wl, C_CHECK)}`,
    ),
    height,
  }
}

export const finishedRows = (list: AgentRun[]): AgentRun[] => list.slice(0, MAX_FINISHED_ROWS)

// --- terminal drawing: the same rows in text.

const ctxBar = (pct: number, width: number): string => {
  const filled = Math.round((width * pct) / 100)
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

const STATUS_GLYPH: Record<string, string> = { running: '●', done: '✓', failed: '✗', planned: '◷' }

// Opens the agents pane, or closes it when it is up; true when it ends up open.
// The rollout file of a thread, and what a finished job's said: neither changes, so both are looked up once.
const rolloutPaths = new Map<string, string>()
const endedThreads = new Map<string, CodexThread>()
async function readThread($: EngineInterface, home: string, job: CodexJob): Promise<CodexThread> {
  const id = job.threadId
  // The id goes into a file name pattern: only the shape Codex writes.
  if (!id || !/^[0-9a-f-]{8,}$/i.test(id)) return {}
  const isEnded = job.status !== 'running' && job.status !== 'queued'
  const kept = isEnded ? endedThreads.get(job.id) : undefined
  if (kept) return kept
  let path = rolloutPaths.get(id)
  if (!path) {
    path = (await $.process.run(['find', `${home}/.codex/sessions`, '-name', `*${id}.jsonl`])).stdout.split('\n')[0]?.trim()
    if (!path) return {}
    rolloutPaths.set(id, path)
  }
  // The file grows to many MB: its turn settings and its end are all that is needed.
  const head = (await $.process.run(['grep', '-m1', '"turn_context"', path])).stdout
  const tail = (await $.process.run(['tail', '-c', '200000', path])).stdout
  const thread = codexThread(`${head}\n${tail}`)
  if (isEnded) endedThreads.set(job.id, thread)
  return thread
}

// Codex writes its usage into the thread it is running: the newest rollouts of the last few days hold the latest reading.
let codexUsageAt = 0
async function refreshCodexUsage($: EngineInterface, home: string): Promise<void> {
  const at = await $.clock.now()
  if (codexUsageAt && at - codexUsageAt < CODEX_USAGE_MS) return
  codexUsageAt = at
  try {
    const newest = async (dirs: string[], n: number) =>
      (await Promise.all(dirs.map(async dir => (await $.fs.list(dir)).filter(x => x.kind === 'dir').map(x => `${dir}/${x.name}`)))).flat().sort().slice(-n)
    const days = await newest(await newest(await newest([`${home}/.codex/sessions`], 2), 2), 7)
    const files = (await Promise.all(days.map(async dir => (await $.fs.list(dir)).filter(x => x.name.endsWith('.jsonl')).map(x => ({ path: `${dir}/${x.name}`, mtime: x.mtimeMs }))))).flat()
    for (const file of files.sort((a, b) => b.mtime - a.mtime).slice(0, 5)) {
      const found = codexLimits((await $.process.run(['tail', '-c', '200000', file.path])).stdout)
      if (!found.length) continue
      if (JSON.stringify(found) !== JSON.stringify(await read($, codexUsage))) await update($, codexUsage, () => found)
      return
    }
  } catch {}
}

// Sessions of the Gemini CLI written to since the panel started; a session does not say which Claude session ran it.
async function refreshGemini($: EngineInterface): Promise<void> {
  try {
    const home = await $.env.get('HOME')
    if (!home) return
    const at = await $.clock.now()
    const start = await update($, panelStart, v => v || at).then(() => read($, panelStart))
    const root = `${home}/.gemini/tmp`
    if ((await $.fs.list(`${home}/.gemini`)).length) await found($, 'gemini')
    const rows: AgentRun[] = []
    for (const d of await $.fs.list(root)) {
      if (d.kind !== 'dir') continue
      const dir = `${root}/${d.name}/chats`
      for (const f of await $.fs.list(dir).catch(() => [])) {
        if (!f.name.endsWith('.jsonl') || !(f.mtimeMs >= start)) continue
        const path = `${dir}/${f.name}`
        // The header is the first line; the first request can come after many notices, so it is searched for.
        const head = `${(await $.process.run(['head', '-n', '1', path])).stdout}\n${(await $.process.run(['grep', '-m1', '"type":"user"', path])).stdout}`
        const tail = (await $.process.run(['tail', '-c', '400000', path])).stdout
        const run = geminiRun(head, tail, f.mtimeMs, at, start)
        if (run) rows.push(run)
      }
    }
    rows.sort((a, b) => a.startedAt - b.startedAt)
    if (JSON.stringify(rows) !== JSON.stringify(await read($, gemini))) await update($, gemini, () => rows)
  } catch {}
}

// Sessions of OpenCode updated since the panel started, read with sqlite3 and only from its session table.
async function refreshOpencode($: EngineInterface): Promise<void> {
  try {
    const home = await $.env.get('HOME')
    if (!home) return
    const at = await $.clock.now()
    const start = await update($, panelStart, v => v || at).then(() => read($, panelStart))
    const dir = `${home}/.local/share/opencode`
    if (!(await $.fs.list(dir)).some(f => f.name === 'opencode.db')) return
    await found($, 'opencode')
    const out = (await $.process.run(['sqlite3', '-readonly', '-json', `${dir}/opencode.db`, opencodeQuery(start)])).stdout
    const rows = opencodeRuns(out, at, start)
    if (JSON.stringify(rows) !== JSON.stringify(await read($, opencode))) await update($, opencode, () => rows)
  } catch {}
}

// The smaller CLIs: a mark for each one installed, and cards for those that leave sessions on disk.
const BINS: Record<string, string> = { vibe: 'vibe', copilot: 'copilot', qwen: 'qwen', ollama: 'ollama', lumo: 'lumo', lms: 'lmstudio' }
async function findClis($: EngineInterface, home: string): Promise<void> {
  for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', `${home}/.local/bin`, `${home}/.lmstudio/bin`, '/Applications']) {
    for (const f of await $.fs.list(dir).catch(() => [])) {
      const name = f.name === 'Ollama.app' ? 'ollama' : BINS[f.name]
      if (name) await found($, name)
    }
  }
}

async function refreshClis($: EngineInterface): Promise<void> {
  try {
    const home = await $.env.get('HOME')
    if (!home) return
    await findClis($, home)
    const at = await $.clock.now()
    const start = await update($, panelStart, v => v || at).then(() => read($, panelStart))
    const rows: AgentRun[] = []
    const vibeRoot = `${home}/.vibe/logs/session`
    for (const d of await $.fs.list(vibeRoot).catch(() => [])) {
      if (d.kind !== 'dir' || !d.name.startsWith('session_')) continue
      const dir = `${vibeRoot}/${d.name}`
      const log = (await $.fs.list(dir).catch(() => [])).find(f => f.name === 'messages.jsonl')
      if (!log || !(log.mtimeMs >= start)) continue
      const meta = (await $.process.run(['cat', `${dir}/meta.json`])).stdout
      const run = vibeRun(meta, (await $.process.run(['tail', '-c', '100000', `${dir}/messages.jsonl`])).stdout, log.mtimeMs, at, start)
      if (run) rows.push(run)
    }
    // Files written since the panel started: the lines that name the session, then the end of the file.
    const list = (dir: string) => $.fs.list(dir).catch(() => [])
    const sh = async (argv: string[]) => (await $.process.run(argv)).stdout
    const add = async (path: string, mtimeMs: number, marks: string[], parse: typeof qwenRun) => {
      if (!(mtimeMs >= start)) return
      let head = await sh(['head', '-n', '1', path])
      for (const m of marks) head += `\n${await sh(['grep', '-m1', m, path])}`
      const run = parse(head, await sh(['tail', '-c', '200000', path]), { mtimeMs, nowMs: at, since: start })
      if (run) rows.push(run)
    }
    const copilotRoot = `${home}/.copilot/session-state`
    for (const d of await list(copilotRoot)) {
      if (d.kind !== 'dir') continue
      const f = (await list(`${copilotRoot}/${d.name}`)).find(f => f.name === 'events.jsonl')
      if (f) await add(`${copilotRoot}/${d.name}/events.jsonl`, f.mtimeMs, ['"type":"user.message"'], copilotRun)
    }
    for (const [root, sub, marks, parse] of [[`${home}/.qwen/projects`, '/chats', ['"type":"user"'], qwenRun], [`${home}/.lumo/sessions`, '', ['"kind":"user"'], lumoRun]] as const)
      for (const d of await list(root)) {
        if (d.kind !== 'dir') continue
        for (const f of await list(`${root}/${d.name}${sub}`)) if (f.name.endsWith('.jsonl')) await add(`${root}/${d.name}${sub}/${f.name}`, f.mtimeMs, [...marks], parse)
      }
    // `lms ps` would start LM Studio's service when none runs, so it is asked only while one does.
    if ((await read($, installed)).includes('lmstudio') && (await sh(['pgrep', '-f', 'llmster|LM Studio'])).trim())
      rows.push(...lmsRuns(await sh([`${home}/.lmstudio/bin/lms`, 'ps', '--json']), at, await read($, clis)))
    rows.sort((a, b) => a.startedAt - b.startedAt)
    if (JSON.stringify(rows) !== JSON.stringify(await read($, clis))) await update($, clis, () => rows)
  } catch {}
}

// Reads this session's Codex jobs from disk; writes (and so redraws) only when a card changes.
async function refreshCodex($: EngineInterface): Promise<void> {
  try {
    const home = await $.env.get('HOME')
    if (!home) return
    await refreshCodexUsage($, home)
    const data = `${home}/.claude/plugins/data`
    const sessionId = await $.session.id()
    const rows: AgentRun[] = []
    for (const d of await $.fs.list(data)) {
      if (!d.name.startsWith('codex')) continue
      const state = `${data}/${d.name}/state`
      for (const w of await $.fs.list(state).catch(() => [])) {
        const raw = await $.fs.read(`${state}/${w.name}/state.json`).catch(() => null)
        for (const job of typeof raw === 'string' ? codexJobs(raw, sessionId) : []) {
          const pid = job.status === 'running' && typeof job.pid === 'number' && job.pid > 0 ? job.pid : null
          // Only a clear "no such process" marks the job gone: a check that could not run proves nothing.
          const isGone = pid !== null && (await $.process.run(['kill', '-0', String(pid)]).then(r => r.exitCode !== 0).catch(() => false))
          const loggedAt = job.status === 'running' && job.logFile ? await $.fs.stat(job.logFile).then(f => f.mtimeMs).catch(() => 0) : 0
          const log = job.logFile ? await $.fs.read(job.logFile).then(t => (typeof t === 'string' ? t : '')).catch(() => '') : ''
          const thread = await readThread($, home, job).catch(() => ({}))
          rows.push(codexRun(job, isGone, loggedAt, codexLog(log, Date.parse(job.startedAt ?? job.createdAt ?? '') || 0), thread))
        }
      }
    }
    rows.sort((a, b) => a.startedAt - b.startedAt)
    if (JSON.stringify(rows) !== JSON.stringify(await read($, codex))) await update($, codex, () => rows)
  } catch {}
}

async function togglePane($: EngineInterface): Promise<boolean> {
  // A pane the engine still lists but nobody sees (behind another tab, or waiting undrawn) counts as closed:
  // closing it again would leave the bar's button with nothing to do.
  const isOpen = (await $.ui.panes()).some(p => p.id === PANE && p.isShown && p.isPlaced)
  if (isOpen) {
    await $.ui.close({ id: PANE })
    return false
  }
  const at = await $.clock.now()
  await update($, now, () => at)
  await $.ui.open({ id: PANE, title: tr().pane })
  return true
}

async function autoOpen($: EngineInterface, key: string): Promise<void> {
  const p = await readPanel($)
  if (p.autoOpenedFor === key) return
  await updatePanel($, prev => ({ ...prev, autoOpenedFor: key }))
  void $.ui.open({ id: PANE, title: tr().pane })
}

// The folder the session works in: a fair name for a job the orchestrator did not name.
async function projectName($: EngineInterface): Promise<string> {
  try {
    const dir = (await $.env.get('PWD')) ?? ''
    return baseName(dir.replace(/[\\/]+$/, ''))
  } catch {
    return ''
  }
}

// The host's reading now, else the last one the panel saw.
// What a render shows: the host's reading now, else the last one the panel kept (nothing is stale
// longer than the next response).
async function freshLimits($: EngineInterface): Promise<Limit[]> {
  const reading = await currentLimits($)
  return reading.length ? reading : readLimits($)
}

async function currentLimits($: EngineInterface): Promise<Limit[]> {
  try {
    const u = await $.session.usage()
    return u.rateLimits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt }))
  } catch {
    return readLimits($)
  }
}

// ---------------------------------------------------------------------------
// The run receipt: what the agents actually did, built by the panel from what it saw (not
// written by a model), for the user to keep or paste into a pull request.

export type Receipt = { key?: string; at: number; title: string; used: string; agents: AgentRun[]; note?: string }

// Free text from an agent (its task, answer, file names) goes into markdown the user may paste into a pull
// request: every character that could make a link, an image, a heading or HTML is escaped.
export const mdCell = (t: string): string =>
  t
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_{}\[\]()<>#!|~]/g, c => `\\${c}`)

export const receiptMarkdown = (r: Receipt): string => {
  const rows = r.agents.map(
    a =>
      `| ${mdCell(a.description || a.type)} | ${mdCell(runModel(a))} | ${isLimited(a) ? 'limit' : isStopped(a) ? 'stopped' : a.status}${a.verdict ? ` (${a.verdict.toUpperCase()})` : hasNoReport(a) ? ' (no report)' : ''} | ${a.stepTotal ? `${stepsDone(a)}/${a.stepTotal}` : '-'} | ${fmtTokens(a.tokens)} | ≈${fmtCost(a.costUsd)} | ${fmtTime(a.endedAt ? a.endedAt - a.startedAt : 0)} |`,
  )
  const detail = r.agents.flatMap(a => {
    const bits = [
      a.why ? `- Why this tier (the orchestrator's words): ${mdCell(a.why)}` : '',
      a.verdict ? `- Verdict: ${a.verdict.toUpperCase()}` : '',
      a.prompt ? `- Brief: ${mdCell(clip(a.prompt, RECEIPT_BRIEF))}` : '',
      a.result ? `- Result: ${mdCell(a.result)}` : '',
      a.answer && a.answer !== a.result ? `- Answer: ${mdCell(clip(a.answer, RECEIPT_ANSWER))}` : '',
      a.files?.length ? `- Files: ${a.files.map(f => mdCell(f)).join(', ')}` : '',
    ].filter(Boolean)
    return bits.length ? [`### ${mdCell(a.description || a.type)} (${mdCell(a.type)})`, ...bits, ''] : []
  })
  return [
    `# duo run receipt: ${mdCell(r.title)}`,
    '',
    `${new Date(r.at).toISOString().slice(0, 16).replace('T', ' ')} UTC · ${r.agents.length} agent${r.agents.length === 1 ? '' : 's'}${r.used ? ` ·${r.used}` : ''}`,
    ...(r.note ? ['', `Note: ${mdCell(r.note)}`] : []),
    '',
    '| Agent | Model · effort | Status | Steps | Tokens | Cost (est.) | Time |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    ...detail,
    '_Built by duo-progress from what the agents did. Cost is an API-price estimate, not your bill._',
  ].join('\n')
}

async function currentReceipt($: EngineInterface): Promise<Receipt | null> {
  const f = await readFlow($)
  const list = await readRows($)
  const mine = inRun(f, list)
  if (!mine.length) return null
  const used = runSentence(runDelta(await read($, runBase), await currentLimits($))).replace(/\.$/, '')
  const key = f?.isImplicit ? `agents:${f.since ?? 0}` : `flow:${f?.title ?? ''}`
  return { key, at: await $.clock.now(), title: f?.title ?? 'Agents', used, agents: mine.slice(-50), ...(f?.note ? { note: f.note } : {}) }
}

// What the run cost per model, for the orchestrator to copy into its history line.
const costByModel = (list: AgentRun[]): string => {
  const sum = new Map<string, number>()
  for (const a of list) if (a.costUsd > 0) sum.set(modelName(a.model), (sum.get(modelName(a.model)) ?? 0) + a.costUsd)
  const parts = [...sum].sort((x, y) => y[1] - x[1]).map(([m, usd]) => `${m} ≈${fmtCost(usd)}`)
  return parts.length ? ` · cost by model (API prices): ${parts.join(', ')}` : ''
}

// Keeps the last ten finished runs between sessions.
async function persistReceipt($: EngineInterface): Promise<void> {
  try {
    const r = await currentReceipt($)
    if (!r) return
    const old = (await $.store.get('receipts')) as Receipt[] | undefined
    // A run that went on after it finished (another agent, a later report) replaces its own entry.
    const rest = (Array.isArray(old) ? old : []).filter(x => !r.key || x.key !== r.key)
    await $.store.set('receipts', [r, ...rest].slice(0, 10))
  } catch {}
}

// The panel's own flow for agents started outside a duo flow, so the bar above the prompt follows
// them: it counts the agents spawned since it began, and finishes when none runs.
async function syncImplicit($: EngineInterface): Promise<void> {
  const f = await readFlow($)
  if (!f?.isImplicit) return
  // The counts come from the rows. Several agents may start in one tick and each writes after its own awaits, so a write
  // can be stale by the time it lands: read again after it and write again until what was written matches the rows.
  const count = async () => {
    const mine = inRun(await readFlow($), await readRows($))
    const running = mine.filter(a => a.status === 'running').length
    return { total: mine.length, done: mine.length - running, running, isFinished: running === 0 && mine.length > 0 }
  }
  let seen = await count()
  // The transition is read inside the write: of two agents that end together, the one whose write flips the flow to finished
  // persists the receipt, whatever the other read before it.
  let justFinished = false
  for (let i = 0; i < 4; i++) {
    const v = seen
    await updateFlow($, p => {
      if (!p?.isImplicit) return p
      if (v.isFinished && !p.isFinished) justFinished = true
      return { ...p, ...v, phase: v.isFinished ? 'close' : 'delegate' }
    })
    seen = await count()
    if (seen.total === v.total && seen.running === v.running) break
  }
  if (justFinished) await persistReceipt($)
  try {
    $.ui.invalidate('ui.render')
  } catch {}
}

// Decides the body of the panel after agents start or end (state may not be written while drawing).
async function syncView($: EngineInterface): Promise<void> {
  const f = await readFlow($)
  const n = inRun(f, await readRows($)).length
  await updatePanel($, p => {
    const v = nextView(p.view, n)
    return v === p.view ? p : { ...p, view: v }
  })
}

// An agent in one of these states still has a loop to report from; `idle` is a teammate between turns.
const ALIVE: ReadonlySet<string> = new Set(['pending', 'running', 'waiting', 'idle'])

// A row left "running" by an agent that is gone, closed as stopped at its last sign of life.
const asGone = (a: AgentRun): RunFlags => ({ ...a, status: 'failed', stopped: true, endedAt: a.lastAt ?? a.startedAt, inFlight: 0, busy: false })

// A row started with no agentId is known to the host only by its type and task.
const isListed = (a: AgentRun, i: { id: string; teammateId?: string; type?: string; description?: string }): boolean =>
  isRun(a, i.id) || (!!i.teammateId && isRun(a, i.teammateId)) || (!a.agentId && i.type === a.type && norm(i.description ?? '') === norm(a.description))

// Closes the rows still "running" whose agent is gone (a resumed or ended session, a crash), as stopped at their last
// sign of life. After a hot reload, a /clear or a resume the host is asked which agents live on, and when it cannot say
// nothing is closed; at an exit (`isExit`) none lives on.
async function closeStale($: EngineInterface, isExit: boolean): Promise<void> {
  // Taken before the host is asked: a row added meanwhile is not judged by an older list.
  const open = new Set((await readRows($)).filter(a => a.status === 'running').map(a => a.id))
  if (!open.size) return
  const alive = isExit ? [] : (await $.agent.list()).filter(i => ALIVE.has(i.status))
  await updateRows($, list =>
    list.map((a): RunFlags => {
      if (a.status !== 'running' || !open.has(a.id) || alive.some(i => isListed(a, i))) return a
      return asGone(a)
    }),
  )
  await syncImplicit($)
  await syncView($)
}

// A workflow's retry of a stalled agent runs under a new id and raises no `agent.spawn`. Its first model request is the
// sign of it: the host's agent list names its type and task. A running row of the same two with no agentId is this very
// agent. Else a twin that stalled or is gone from the list is closed and this is the task's next round, as it is after an
// ended twin; beside a healthy running twin it is a parallel agent of the same round. An unknown agent with no twin is
// left out. True when the rows changed.
async function adoptRetry($: EngineInterface, agentId: string, model: string, at: number): Promise<boolean> {
  if ((await readRows($)).some(a => isRun(a, agentId))) return false
  const agents = await $.agent.list().catch(() => [])
  const info = agents.find(i => i.id === agentId)
  const key = norm(info?.description ?? '')
  if (!info || !key) return false
  const f = await readFlow($)
  let changed = false
  await updateRows($, list => {
    changed = false
    if (list.some(a => isRun(a, agentId))) return list
    const twins = list.filter(a => a.type === info.type && norm(a.description) === key)
    const unbound = twins.find(a => a.status === 'running' && !a.agentId)
    const last = twins[twins.length - 1]
    if (!last) return list
    changed = true
    if (unbound) return list.map(a => (a === unbound ? { ...a, id: agentId, agentId } : a))
    const running = twins.filter(a => a.status === 'running')
    const dead = running.filter(a => isStalled(a, at) || !agents.some(i => ALIVE.has(i.status) && isListed(a, i)))
    const retried = dead[dead.length - 1]
    const healthy = running[running.length - 1]
    const twin = retried ?? healthy ?? last
    const run: RunFlags = {
      id: agentId,
      agentId,
      type: info.type,
      description: info.description,
      model,
      status: 'running',
      startedAt: at,
      contextTokens: 0,
      contextMax: windowOf(model),
      tokens: 0,
      costUsd: 0,
      steps: 0,
      round: !retried && healthy ? twin.round : twin.round + 1,
      lastAt: at,
      adopted: true,
      ...(twin.why ? { why: twin.why } : {}),
      ...(twin.prompt ? { prompt: twin.prompt } : {}),
    }
    return capRows([...list.map(a => (dead.includes(a) ? asGone(a) : a)), run], f)
  })
  return changed
}

// The agents of the current run: all of them, but for a flow with a start mark (an implicit one, or a plan that has not come yet) only those since it began.
export const inRun = (f: Flow | null, list: AgentRun[]): AgentRun[] => (f?.since !== undefined ? list.filter(a => a.startedAt >= f.since!) : list)

// No duo flow is running and an agent started anyway: the bar follows these agents too, from `before`.
async function ensureImplicit($: EngineInterface, at: number): Promise<void> {
  const prev = await readFlow($)
  // A duo flow in progress, or an implicit one still running, is left as it is.
  if (prev && !prev.isFinished) {
    // An agent that began before the flow's mark (a clock read before another agent's write) is still part of it.
    await updateFlow($, p => (p?.isImplicit && p.since !== undefined && at < p.since ? { ...p, since: at } : p))
    return
  }
  // An agent that follows within a few minutes of the last one is the same job: the window reopens.
  if (prev?.isImplicit) {
    const mine = (await readRows($)).filter(a => a.startedAt >= (prev.since ?? 0))
    const lastEnd = Math.max(0, ...mine.map(a => a.endedAt ?? 0))
    if (at - lastEnd < SAME_JOB_MS) {
      await updateFlow($, p => (p?.isImplicit ? { ...p, isFinished: false, phase: 'delegate' } : p))
      return
    }
  }
  const base = baseOf(await currentLimits($))
  // Agents started in the same tick all get here: the first one's flow stays, with the earliest start.
  let created = false
  await updateFlow($, p => {
    if (p && !p.isFinished) return p.isImplicit && p.since !== undefined && at < p.since ? { ...p, since: at } : p
    created = true
    return { ...blank(), title: 'Agents', phase: 'delegate', isImplicit: true, since: at }
  })
  if (created) await update($, runBase, () => base)
}

// A duo agent (advisor, reviewer) started with no plan yet: its flow is the bare placeholder. Mark where the job began
// (the first agent of the chain of agents that follow each other closely) and the usage then, so the plan that follows
// counts what ran before it. A later job (a long pause since the last agent ended) begins here instead.
async function markFirstSpawn($: EngineInterface, at: number, id: string): Promise<void> {
  const f = await readFlow($)
  if (!f || f.isFinished || f.isImplicit || f.title !== DEFAULT_TITLE || f.tasks.length) return
  const stored = await read($, closedAt)
  const closed = typeof stored === 'number' && Number.isFinite(stored) ? stored : null
  // A finished job's agents are never adopted by the next one.
  const others = (await readRows($))
    .filter(a => a.id !== id && (closed === null || a.startedAt > closed))
    .sort((x, y) => y.startedAt - x.startedAt)
  const idleSince = (a: AgentRun): number => (a.status === 'running' ? Infinity : (a.endedAt ?? a.startedAt))
  if (f.since !== undefined) {
    // Already marked: it stays unless this agent comes after a long pause since the last one, a later job.
    const marked = f.since
    const last = Math.max(-Infinity, ...others.filter(a => a.startedAt >= marked).map(idleSince))
    if (at - last <= SAME_JOB_MS) return
  }
  let since = at
  for (const a of others) {
    if (since - idleSince(a) > SAME_JOB_MS) break
    since = Math.min(since, a.startedAt)
  }
  if (since === at || (await read($, runBase)) === null) {
    const base = baseOf(await currentLimits($))
    await update($, runBase, () => base)
  }
  await updateFlow($, p => (p && !p.isImplicit && !p.isFinished && p.title === DEFAULT_TITLE && !p.tasks.length ? { ...p, since } : p))
}

// The task a run was planned as: its title exactly, else one that starts the other (the orchestrator shortened or lengthened the
// description), at a word boundary. The planned reason follows the run.
const plannedFor = (f: Flow | null, description: string): PlannedTask | undefined => {
  const key = norm(description ?? '')
  if (!key) return undefined
  const tasks = f?.tasks ?? []
  return (
    tasks.find(t => norm(t.title) === key) ??
    tasks.find(t => {
      const k = norm(t.title)
      return k !== '' && (`${key} `.startsWith(`${k} `) || `${k} `.startsWith(`${key} `))
    })
  )
}

// Where the job began when a plan arrives right after agents that ran without one (an implicit flow, or a duo agent
// started before any plan) and they are still the same job; null when the plan starts a new job.
const planlessSince = (prev: Flow | null, list: readonly AgentRun[], at: number): number | null => {
  if (!prev || prev.since === undefined) return null
  if (!prev.isImplicit && !(prev.title === DEFAULT_TITLE && !prev.tasks.length)) return null
  const since = prev.since
  const mine = list.filter(a => a.startedAt >= since)
  if (!mine.length) return null
  const lastEnd = Math.max(0, ...mine.map(a => a.endedAt ?? 0))
  return mine.some(a => a.status === 'running') || at - lastEnd < SAME_JOB_MS ? since : null
}

// A resumed agent goes on in its own row: steps, tokens, cost, files and round stay, the way the last leg ended goes.
// It keeps its start while it is still the same job; in a new one it starts now, or the new job would not count it.
const continued = (prior: RunFlags, run: AgentRun, f: Flow | null, at: number): AgentRun => {
  const sameJob =
    !!f && prior.startedAt >= (f.since ?? 0) && (!f.isFinished || (!!f.isImplicit && at - (prior.endedAt ?? prior.startedAt) < SAME_JOB_MS))
  const { endedAt: _end, noReport: _n, limited: _l, stopped: _s, apiError: _e, staleStop: _t, adopted: _a, verdict: _v, result: _r, answer: _w, inFlight: _i, busy: _b, action: _c, ...kept } = prior
  const mainModel = keptMain(prior.mainModel, run.model)
  return {
    ...kept,
    ...({ staleStop: awaitsStop(prior) } as Partial<RunFlags>),
    type: run.type || prior.type,
    description: prior.description || run.description,
    model: run.model,
    contextMax: run.contextMax,
    mainModel,
    status: 'running',
    startedAt: sameJob ? prior.startedAt : at,
    lastAt: at,
    why: run.why ?? prior.why,
    prompt: prior.prompt ?? run.prompt,
  }
}

// Over MAX_ROWS the oldest finished rows go first; a running agent is never dropped. The latest run of each task in the
// plan goes last of all: without it a finished task would read as waiting again and reopen its stage.
const MAX_ROWS = 200
export const capRows = (list: AgentRun[], f: Flow | null = null): AgentRun[] => {
  const over = list.length - MAX_ROWS
  if (over <= 0) return list
  const planned = new Set((f?.tasks ?? []).map(t => norm(t.title)))
  const latest = new Map(list.filter(a => planned.has(norm(a.description))).map(a => [norm(a.description), a]))
  const held = new Set(latest.values())
  const ended = list.filter(a => a.status !== 'running')
  const dropped = new Set([...ended.filter(a => !held.has(a)), ...ended.filter(a => held.has(a))].slice(0, over))
  return list.filter(a => !dropped.has(a))
}

export const register: Register = (on, options) => {
  let isTicking = false
  on('session.measure', async ($, e, next) => {
    await update($, limits, () => e.rateLimits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })))
    return next(e)
  })

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    try {
      const u = await $.session.usage()
      await update($, limits, () => u.rateLimits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })))
    } catch {}
    lang = await detectLang($, options.language)
    try {
      await closeStale($, false)
    } catch {}
    await $.tool.register({
      name: 'progress',
      description:
        'Report /duo and /duo-flow progress to the progress bar above the prompt and the agents panel. ' +
        'Call it after presenting the plan (title, total, tasks, phase "delegate"), each time a task is accepted (done), ' +
        'when switching phase or re-planning (tasks), and once at the end with finished: true. Fields left out keep their previous value. ' +
        'For the main session only: a call from a subagent is ignored (workers report with `step`).',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short name of the overall task, a few words.' },
          total: { type: 'integer', minimum: 0, description: 'Number of planned worker tasks.' },
          done: { type: 'integer', minimum: 0, description: 'Number of tasks accepted after review.' },
          phase: { type: 'string', enum: [...PHASES] },
          finished: { type: 'boolean', description: 'True once the flow is closed.' },
          note: { type: 'string', description: 'One short sentence for the user, shown under the title and in the receipt: e.g. which gate was skipped and why (fast path, 80% cap, Opus/Fable session). Left out keeps the last one; empty clears it.' },
          tasks: {
            type: 'array',
            description:
              'The planned worker tasks in order, numbered from 1. Each title must equal the Agent tool `description` the task will be delegated with, so the panel can match runs to tasks. ' +
              'This replaces the whole list: to mark tasks accepted or add a reason without re-sending the plan, send only `title` plus `accepted` or `why` (no `tier`) for tasks already in it, and the others are kept.',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'A few words; reused verbatim as the Agent description.' },
                tier: { type: 'string', enum: [...TIERS], description: 'Always give it when planning; leave it out only when patching `accepted` or `why`.' },
                after: { type: 'array', items: { type: 'integer' }, description: 'Numbers of the tasks this one waits for.' },
                why: { type: 'string', description: 'One short sentence: why this tier fits the task (shown to the user as your reason).' },
                stage: { type: 'string', description: 'Optional short stage name: tasks with the same name are shown together under it, whenever they are added. Without it, tasks added by a later call form a new stage.' },
                accepted: { type: 'boolean', description: 'Set true when you accept the task after review, false when you return it for rework. Once any task has it, the bar counts the accepted ones.' },
              },
              required: ['title'],
            },
          },
        },
      },
    })
    await $.tool.register({
      name: 'step',
      description:
        'For /duo and /duo-flow workers: report progress on your own task to the agents panel. ' +
        'Right after reading the brief, call it with `total` (your plan in 3-8 steps), `plan` (their titles) and `done: 0`; ' +
        'call it again as each step finishes. Cheap and silent: it only draws a bar.',
      inputSchema: {
        type: 'object',
        properties: {
          done: { type: 'integer', minimum: 0, description: 'Steps finished so far.' },
          total: { type: 'integer', minimum: 1, description: 'Steps planned; may change if the plan changes.' },
          note: { type: 'string', description: 'What this step did or found, one sentence (file, result), up to about 150 characters.' },
          plan: { type: 'array', items: { type: 'string' }, description: 'Optional, on the first call: the titles of your planned steps, one short sentence each (what and where).' },
        },
        required: ['done'],
      },
      // In every agent's tool list, not behind ToolSearch: workers do not go looking for it.
      isDeferred: false,
    })
    await $.tool.register({
      name: 'usage',
      description:
        'The subscription usage right now: JSON with `five_hour` and `seven_day`, each `used_percentage` (0-100) and `resets_at` ' +
        '(epoch seconds), or a sentence saying there is no reading. For the duo orchestrator: call before choosing tiers and before each dispatch.',
      inputSchema: { type: 'object', properties: {} },
    })
    await $.tool.register({
      name: 'receipt',
      description:
        'A markdown receipt of the current or last run (the last ten are kept; `index` picks an older one, `"all"` returns the newest three): each agent with its model, effort, status, steps, tokens, estimated cost, time, ' +
        'the orchestrator\'s reason for its tier, the checker\'s PASS or FAIL, a start of its answer and the files it edited, plus how much of the usage window the run took. ' +
        'Built by the panel from what the agents did. Show it to the user as is.',
      inputSchema: {
        type: 'object',
        properties: {
          index: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'string', enum: ['all'] }], description: 'Optional: 0 is the newest run (the default), 1 the one before; "all" returns the newest three kept runs.' },
        },
      },
    })
    await $.command.register({
      name: 'agents-info',
      description: 'Show or hide the panel of subagents: running, finished and planned, with model, context, cost and time',
    })

    // Ticks the running agents' clocks; quiet when nothing runs. session.start fires again on resume and clear:
    // one ticker per registration, or the redraws stack up. Every redraw may send a scrolled pane back to the top,
    // so the clocks move every 10 s, not every second.
    if (!isTicking) {
      isTicking = true
      $.clock.every(TICK_MS, () => {
        void (async () => {
          await refreshCodex($)
          await refreshGemini($)
          await refreshOpencode($)
          await refreshClis($)
          const list = [...(await readRows($)), ...(await otherRows($))]
          const at = await $.clock.now()
          const cache = cacheLeft(await read($, cacheUntil), at)
          // With nothing running the pane redraws only when the cache minute changes.
          if (!list.some(a => a.status === 'running') && (cache === null || cache === cacheLeft(await read($, cacheUntil), await read($, now)))) return
          await update($, now, () => at)
        })()
      })
    }
    return started
  })

  on('session.end', async ($, e, next) => {
    try {
      // A cleared conversation starts a new prompt: the old cache no longer counts.
      if (e.reason === 'clear') await update($, cacheUntil, () => null)
      await closeStale($, e.reason !== 'clear' && e.reason !== 'resume')
    } catch {}
    return next(e)
  })

  // The only word of what kind of API error ended a subagent's turn. It may come before or after that `turn.complete`.
  on('classic.StopFailure', async ($, e, next) => {
    const agentId = e.agent_id
    if (agentId) {
      try {
        const kind: string = e.error
        await updateRows($, list =>
          list.map((a): RunFlags => {
            if (!isRun(a, agentId)) return a
            if (a.status === 'running' && (a as RunFlags).staleStop) return { ...a, staleStop: undefined } as RunFlags
            const late = a.status === 'failed' && !isStopped(a) && kind !== 'unknown'
            return { ...a, apiError: kind, ...(late ? { limited: kind === 'rate_limit' || undefined } : {}) } as RunFlags
          }),
        )
      } catch {}
    }
    return next(e)
  })

  on('command.run', { command: 'agents-info' }, async ($, e) => {
    await refreshCodex($)
    await refreshGemini($)
    await refreshOpencode($)
    await refreshClis($)
    // `/agents-info open` opens the panel, or brings it forward from behind another tab, without toggling it.
    if ((e.args ?? '').trim() === 'open') {
      const at = await $.clock.now()
      await update($, now, () => at)
      await $.ui.open({ id: PANE, title: tr().pane })
      return { text: tr().opened }
    }
    const isOpen = await togglePane($)
    return { text: isOpen ? tr().opened : tr().closed }
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    // The flow is the main session's: a call from a worker's loop carries its agentId
    // and changes nothing, or any subagent could rename, finish or reset the flow.
    if (e.agentId) return { result: 'ignored: only the main session reports the flow' }
    const input = cleanInput(e as unknown as Bag)
    const prev = await readFlow($)
    // A closed job stays closed: a bare call (a late `done`, a second `finished`, even one that repeats the title) must not blank it or reset the usage baseline.
    if (prev?.isFinished && !input.tasks?.length && (input.title === undefined || clip(input.title.trim(), MAX_TITLE) === prev.title)) return { result: `ok: ${label(prev)}` }
    if (isNewFlow(prev, input) && input.title !== undefined) {
      // A new flow starts with a clean list; agents still running stay. A plan that follows agents that ran without one
      // (an Explore, an advisor) is the same job: those agents stay, finished or not, and the usage baseline stays at their start.
      const since = prev?.since === undefined ? null : planlessSince(prev, await readRows($), await $.clock.now())
      await updateRows($, list => list.filter(a => a.status === 'running' || (since !== null && a.startedAt >= since)))
      if (since === null || (await read($, runBase)) === null) {
        const base = baseOf(await currentLimits($))
        await update($, runBase, () => base)
      }
    }
    const calledAt = await $.clock.now().catch(() => 0)
    const next = await updateFlow($, p => merge(p, input, calledAt))
    // The band above the prompt read `flow` while it was empty and drew nothing; ask for a redraw so it
    // appears with the plan, not after the next message.
    try {
      $.ui.invalidate('ui.render')
    } catch {}
    if (next && input.tasks?.length) await autoOpen($, next.title)
    if (next?.isFinished && !prev?.isFinished) {
      try {
        const at = await $.clock.now()
        await update($, closedAt, () => at)
      } catch {}
      await persistReceipt($)
    }
    const note = next?.isFinished && !prev?.isFinished ? runSentence(runDelta(await read($, runBase), await currentLimits($))) + costByModel(inRun(next, await readRows($))) : ''
    return { result: `ok: ${label(next ?? blank())}${note}` }
  })

  on('tool.call', { tool: USAGE_TOOL }, async $ => ({ result: usageReport(await currentLimits($)) }))

  // The run in progress (or just closed) first, then the kept ones, newest first; `index` picks one, "all" returns them all.
  on('tool.call', { tool: RECEIPT_TOOL }, async ($, e) => {
    const live = await currentReceipt($)
    const old = (await $.store.get('receipts').catch(() => undefined)) as Receipt[] | undefined
    const all = [...(live ? [live] : []), ...(Array.isArray(old) ? old : []).filter(x => !live || x.key !== live.key)]
    if (!all.length) return { result: 'No run to report yet.' }
    const pick = (e as unknown as { index?: unknown }).index
    if (pick === 'all') {
      const shown = all.slice(0, RECEIPT_ALL).map(receiptMarkdown).join('\n\n---\n\n')
      const left = all.length - RECEIPT_ALL
      return { result: left > 0 ? `${shown}\n\n_${left} older run${left === 1 ? '' : 's'} left out: pass \`index\` ${RECEIPT_ALL} or higher to read ${left === 1 ? 'it' : 'one'}._` : shown }
    }
    const i = typeof pick === 'number' && Number.isInteger(pick) ? pick : typeof pick === 'string' && /^\d+$/.test(pick.trim()) ? Number(pick.trim()) : 0
    return { result: all[i] ? receiptMarkdown(all[i]) : `No run at index ${i}: ${all.length} kept, newest first (0 to ${all.length - 1}).` }
  })

  // A sign of life and a one-line status from every tool call a subagent makes; edited files are kept for the receipt.
  on('tool.call', async ($, e, next) => {
    try {
      const agentId = (e as { agentId?: string }).agentId
      if (agentId) {
        const input = e as unknown as Record<string, unknown>
        const tool = String(input.tool ?? '')
        const at = await $.clock.now()
        const path = EDIT_TOOLS.has(tool) && typeof input.file_path === 'string' ? (input.file_path as string) : ''
        await updateRows($, list =>
          list.map(a =>
            !isRun(a, agentId)
              ? a
              : {
                  ...a,
                  lastAt: at,
                  inFlight: (a.inFlight ?? 0) + 1,
                  busy: true,
                  ticks: pushTick(a.ticks, at),
                  action: describeAction(tool, input),
                  files: path && !(a.files ?? []).includes(path) ? [...(a.files ?? []), path].slice(0, MAX_FILES) : a.files,
                },
          ),
        )
      }
    } catch {}
    let failed = false
    try {
      const result = await next(e)
      failed = !!(result as { isError?: boolean } | undefined)?.isError
      return result
    } finally {
      // The call is over: the clock for "no sign of life" starts again from now.
      const agentId = (e as { agentId?: string }).agentId
      if (agentId) {
        try {
          const done = await $.clock.now()
          const sig = signatureOf(String((e as unknown as { tool?: string }).tool ?? ''), e as unknown as Record<string, unknown>)
          await updateRows($, list =>
            list.map(a => {
              if (!isRun(a, agentId)) return a
              // Parallel calls each count: `busy` holds until the last one ends.
              const inFlight = Math.max(0, (a.inFlight ?? 1) - 1)
              return { ...a, inFlight, busy: inFlight > 0, lastAt: done, calls: pushCall(a.calls, sig, failed) }
            }),
          )
        } catch {}
      }
    }
  })

  // A worker's own progress: the call runs in the worker's loop, so agentId names it.
  on('tool.call', { tool: STEP_TOOL }, async ($, e) => {
    const input = e as unknown as { done?: number; total?: number; note?: string; plan?: unknown }
    const agentId = e.agentId
    if (!agentId) return { result: 'ignored: only subagents report steps' }
    const at = await $.clock.now()
    let matched = false
    await updateRows($, list =>
      list.map(a => {
        if (!isRun(a, agentId)) return a
        matched = true
        // A model may send a string or null: anything that is not a finite number falls back to the stored value.
        const count = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback)
        const total = Math.min(MAX_PLAN, Math.max(0, count(input.total, a.stepTotal ?? 0)))
        const done = Math.max(0, count(input.done, a.stepDone ?? 0))
        const plan = cleanPlan(input.plan)
        const stepDone = total ? Math.min(total, done) : done
        const stepTotal = plan && !total && !a.stepTotal ? plan.length : total
        // The checklist and "done/total" agree: a longer plan is cut to the total (a shorter one is drawn with untitled rows).
        const kept = plan ?? a.stepPlan
        const stepPlan = kept && stepTotal && kept.length > stepTotal ? kept.slice(0, stepTotal) : kept
        const note = typeof input.note === 'string' && input.note.trim() ? clip(input.note.trim(), MAX_NOTE) : ''
        // A call without a note keeps the last note and adds nothing to the log.
        const stepLog = note ? [...(a.stepLog ?? []), { n: stepDone, note, at }].slice(-MAX_STEPLOG) : a.stepLog
        return { ...a, lastAt: at, stepTotal, stepDone, stepNote: note || a.stepNote, stepPlan, stepLog }
      }),
    )
    return { result: matched ? 'ok' : `ignored: no panel row for agent ${agentId}` }
  })

  // Safety net: worker launches move the faint layer even if the orchestrator forgets to report.
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    const type = String(e.subagent_type ?? '')
    if (!isPipelineAgent(type)) return next(e)

    await updateFlow($, prev => {
      const base = prev && !prev.isFinished ? { ...blank(), ...prev } : blank()
      return { ...base, running: base.running + 1, phase: base.phase === 'plan' ? 'delegate' : base.phase }
    })
    try {
      return await next(e)
    } finally {
      await updateFlow($, prev => (prev ? { ...prev, running: Math.max(0, prev.running - 1) } : prev))
    }
  })

  on('agent.spawn', async ($, e, next) => {
    // The advisor and the reviewer have a restricted tool list without `step`; every other pipeline agent, the verifier too, is asked to use it.
    const isUnbriefed = isPipelineAgent(e.subagentType) && !hasNoStepTool(e.subagentType) && !e.prompt.includes(STEP_BRIEF)
    const started = await next(isUnbriefed ? { ...e, prompt: e.prompt + STEP_BRIEF } : e)
    if (started.deny !== undefined) return started

    const at = await $.clock.now()
    const current = await readFlow($)
    const planned = plannedFor(current, e.description)
    const brief = typeof e.prompt === 'string' && e.prompt.trim() ? clip(e.prompt.trim().replace(/\s+/g, ' '), MAX_BRIEF) : ''
    // The round is how many earlier tries of this task failed in this job: not a parallel run, not an earlier job's.
    const jobFrom = current && !current.isFinished ? (current.since ?? 0) : at - SAME_JOB_MS
    // With no agentId, the call's id stands in; a workflow's agents share theirs (it may be empty), so a taken one is numbered.
    let rowId = started.agentId ?? e.tool_use_id
    await updateRows($, list => {
      const round = 1 + list.filter(a => a.status === 'failed' && e.description && norm(a.description) === norm(e.description) && (a.endedAt ?? a.startedAt) >= jobFrom).length
      if (!started.agentId) {
        rowId = e.tool_use_id || 'spawn'
        for (let n = 2; list.some(a => a.id === rowId); n++) rowId = `${e.tool_use_id || 'spawn'}#${n}`
      }
      // The row this run continues: the same agent resumed, or one its first request made before this write.
      const prior = list.find((a): a is RunFlags => !!started.agentId && isRun(a, started.agentId) && (!!e.resume || (a as RunFlags).adopted === true))
      const run: AgentRun = {
        id: rowId,
        agentId: started.agentId,
        type: e.subagentType,
        description: e.description,
        model: started.model,
        status: 'running',
        startedAt: at,
        contextTokens: 0,
        contextMax: windowOf(started.model),
        tokens: 0,
        costUsd: 0,
        steps: 0,
        round,
        lastAt: at,
        // A fork ignores the model parameter. A resumed run is left unmarked: what its first call passed is not known.
        ...(!isPipelineAgent(e.subagentType) && !e.resume && (e.fork || e.model === undefined) ? { mainModel: keptMain(e.parentModel, started.model) } : {}),
        ...(planned?.why ? { why: planned.why } : {}),
        ...(brief ? { prompt: brief } : {}),
      }
      const row = prior ? continued(prior, run, current, at) : run
      return capRows([...list.filter(a => a !== prior && a.id !== run.id), row], current)
    })
    await update($, now, () => at)
    if (!isPipelineAgent(e.subagentType)) await ensureImplicit($, at)
    else await markFirstSpawn($, at, rowId)
    await syncImplicit($)
    await syncView($)
    if (isPipelineAgent(e.subagentType)) {
      const f = await readFlow($)
      await autoOpen($, f && !f.isFinished ? f.title : 'duo-flow')
    } else if (options.autoOpen === 'any') {
      await autoOpen($, 'any-agent')
    }
    return started
  })

  // Each model request of a subagent: live context, tokens and cost.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    const agentId = e.agentId
    const usage = result.usage
    if (!agentId || !usage) return result

    const model = usage.model || e.model
    const stepAt = await $.clock.now().catch(() => 0)
    let revived = await adoptRetry($, agentId, model, stepAt).catch(() => false)
    await updateRows($, list =>
      list.map((a): AgentRun => {
        if (!isRun(a, agentId)) return a
        // A request that follows the end by more than a moment resumes the agent; a straggler of the run that just
        // ended only adds its tokens and leaves the finished row finished.
        const resumed = a.status === 'running' || (stepAt > 0 && a.endedAt !== undefined && stepAt > a.endedAt + RESUME_GRACE_MS)
        if (a.status !== 'running' && resumed) revived = true
        const flags: Partial<RunFlags> = resumed && a.status !== 'running' ? { noReport: undefined, limited: undefined, stopped: undefined, apiError: undefined, staleStop: awaitsStop(a as RunFlags), verdict: undefined, result: undefined, answer: undefined } : {}
        return {
          ...a,
          ...flags,
          lastAt: stepAt || a.lastAt,
          ticks: stepAt ? pushTick(a.ticks, stepAt) : a.ticks,
          model,
          mainModel: keptMain(a.mainModel, model),
          effort: typeof e.effort === 'string' ? e.effort : a.effort,
          ...(resumed ? { status: 'running' as const, endedAt: undefined } : {}),
          contextTokens:
            (usage.input_tokens || 0) +
            (usage.cache_read_input_tokens || 0) +
            (usage.cache_creation_input_tokens || 0) +
            (usage.output_tokens || 0),
          contextMax: windowOf(model),
          tokens:
            a.tokens +
            (usage.input_tokens || 0) +
            (usage.output_tokens || 0) +
            (usage.cache_read_input_tokens || 0) +
            (usage.cache_creation_input_tokens || 0),
          costUsd: a.costUsd + costOf(model, usage, true),
          steps: a.steps + 1,
        }
      }),
    )
    if (revived) {
      await syncImplicit($)
      await syncView($)
    }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const agentId = e.agentId
    if (agentId) {
      const at = await $.clock.now()
      const lim = e.reason === 'error' ? await freshLimits($) : []
      await updateRows($, list =>
        list.map((a): RunFlags => {
          if (!isRun(a, agentId)) return a
          // A run whose steps went unseen still gets the turn's own sum.
          const fallback = a.steps === 0 && e.usage
          // An answer with nothing in it is a finished run that reported nothing.
          const empty = e.reason === 'answer' && !(typeof e.answer === 'string' && e.answer.trim())
          const verdict = verdictOf(e.answer, a.type)
          const limited = endedByLimit(e, lim, at, a.model, (a as RunFlags).apiError)
          // The user pressed stop: not a fault, shown as "stopped". A run that errored or was refused stays failed.
          const stopped = e.reason === 'aborted' || e.isAborted === true
          return {
            ...a,
            noReport: empty || undefined,
            staleStop: undefined,
            limited: limited || undefined,
            stopped: stopped || undefined,
            status: e.reason === 'answer' ? 'done' : 'failed',
            endedAt: at,
            lastAt: at,
            // The turn is over: a call that never reported its end (an interrupted tool) must not keep the row busy.
            inFlight: 0,
            busy: false,
            ...(typeof e.answer === 'string' && e.answer.trim() ? { result: clip(e.answer.trim().replace(/\s+/g, ' '), MAX_RESULT) } : {}),
            ...(typeof e.answer === 'string' && e.answer.trim() ? { answer: clip(e.answer.trim().replace(/\s+/g, ' '), MAX_ANSWER) } : {}),
            ...(verdict ? { verdict } : {}),
            ...(fallback && e.usage
              ? {
                  model: e.usage.model || a.model,
                  mainModel: keptMain(a.mainModel, e.usage.model || a.model),
                  tokens:
                    a.tokens +
                    e.usage.input_tokens +
                    e.usage.output_tokens +
                    e.usage.cache_read_input_tokens +
                    e.usage.cache_creation_input_tokens,
                  costUsd: a.costUsd + costOf(e.usage.model || a.model, e.usage, false),
                }
              : {}),
          }
        }),
      )
      await update($, now, () => at)
      await syncImplicit($)
      await syncView($)
    } else {
      try {
        const at = await $.clock.now()
        await update($, cacheUntil, () => at + CACHE_TTL_MS)
        await update($, now, () => at)
      } catch {}
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const s = tr()
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const f = await readFlow($)
    // The panel shows the current run: for agents started outside a duo flow, those since its window began (older ones are in the receipts).
    const list = inRun(f, [...(await readRows($)), ...(await otherRows($))].sort((a, b) => a.startedAt - b.startedAt))
    const p: Panel = await readPanel($)
    const at = Math.max(safeNum(await read($, now)), ...list.map(a => a.startedAt), 0)

    // "Clean done" hides what had ended by then; the header's totals and the plan's numbering still count it.
    const isCleared = (a: AgentRun) => a.status !== 'running' && (a.endedAt ?? a.lastAt ?? a.startedAt) <= (p.cleanedAt ?? -1)
    const shown = list.filter(a => !isCleared(a))
    const running = shown.filter(a => a.status === 'running').reverse()
    // Forwarders to Codex get no card of their own; they still count, and their cost stays in the totals.
    const finished = shown.filter(a => a.status !== 'running' && !isForwarded(a, list)).reverse()
    const planned = plannedOf(f, list)
    const t = totals(list, at)
    const lim = await freshLimits($)
    const nowMs = await $.clock.now().catch(() => 0)
    const cache = cacheLeft(await read($, cacheUntil), nowMs)
    // What the run cost in limit, once nothing runs any more.
    const five = runDelta(await read($, runBase), lim).find(d => d.short === '5h')
    const runUse = five && list.length > 0 && list.every(a => a.status !== 'running') ? `${s.thisRun}: ${five.pct > 0 ? fmtPct(five.pct) : '<1%'} 5h` : ''
    // The pane's title says "Agents"; inside, only the flow's own name.
    const title = f ? jobTitle(f, list, await projectName($)) : ''

    // The grouped view has its own switch, closed by default: its point is to avoid the long list.
    const isGroupedView = p.view ? p.view === 'grouped' : isGrouped(list.length)
    const planRows = taskRowsOf(f, list)
    const allRows = planRows.filter(r => !(r.a && isCleared(r.a)))
    // A planned task keeps its card whoever ran it.
    const taskRows = allRows.filter(r => !(r.a && !r.n && isForwarded(r.a, list)))
    // With more than one stage each has a header that opens and closes it; one stage is drawn as it is.
    const stages = stagesOf(f, taskRows, p.stageOpen)
    const isStaged = stages.length > 1
    const stageHeader = (g: Stage, cut: (text: string) => string) => (
      <Button
        key={`stage-${g.key}`}
        label={cut(`${g.isOpen ? '▾' : isRtl() ? '◂' : '▸'} ${clip(g.name, 48)} · ${g.done}/${g.total}`)}
        plain
        onPress={() =>
          updatePanel($, prev => ({ ...prev, stageOpen: Object.fromEntries([...Object.entries(prev.stageOpen ?? {}).filter(([k]) => k !== g.key), [g.key, !g.isOpen] as const].slice(-MAX_OPEN)) }))
        }
      />
    )
    const planAlt = (rows: readonly TaskRow[]) =>
      rows.map(r => `${r.n ? `${r.n}. ` : ''}${r.title}: ${r.a ? (r.a.status === 'running' ? s.isRunning : r.a.status === 'failed' ? (isLimited(r.a) ? s.limitWord : isStopped(r.a) ? s.stoppedWord : s.failed) : s.isFinished) : s.isPlanned}`).join('; ')
    const finClosed = isGroupedView ? !p.isFinishedOpen : p.isDoneCollapsed
    const toggleDone = (
      <Button
        key="done"
        label={`${finClosed ? (isRtl() ? '◂' : '▸') : '▾'} ${s.finished} · ${finished.length}`}
        plain
        onPress={() => updatePanel($, prev => (isGroupedView ? { ...prev, isFinishedOpen: !prev.isFinishedOpen } : { ...prev, isDoneCollapsed: !prev.isDoneCollapsed }))}
      />
    )
    const cleanButton = shown.some(a => a.status !== 'running') ? (
      <Button
        key="clean"
        label={`✕ ${s.cleanDone}`}
        plain
        onPress={async () => {
          const cleanedAt = await $.clock.now()
          await updatePanel($, prev => ({ ...prev, cleanedAt }))
        }}
      />
    ) : null
    // One open/closed list per agent, in the panel's own state: the terminal rows and the desktop cards share it.
    const toggleOpen = (a: AgentRun) =>
      updatePanel($, prev => {
        const ids = openOf(prev)
        return { ...prev, openIds: (ids.includes(a.id) ? ids.filter(x => x !== a.id) : [...ids, a.id]).slice(-MAX_OPEN) }
      })
    const arrow = (a: AgentRun) => (isOpen(p, a) ? '▾' : isRtl() ? '◂' : '▸')
    const toggleRow = (a: AgentRun) => <Button key={`open-${a.id}`} label={`${arrow(a)} ${s.details} · ${cardModel(a)}`} plain onPress={() => toggleOpen(a)} />
    // The desktop's plan is one picture, and a picture takes no press: each card gets this button under the picture, with its details below it.
    const cardRow = (r: TaskRow) => {
      const a = r.a as AgentRun
      return (
        <Box key={`cardbox-${a.id}`} flexDirection="column" alignItems={isRtl() ? 'flex-end' : undefined}>
          <Button key={`card-${a.id}`} label={`${arrow(a)} ${s.details} · ${r.n ? `${r.n}. ` : ''}${clip(r.title, 36)}${a.round > 1 ? ` · ${s.round} ${a.round}` : ''}`} plain onPress={() => toggleOpen(a)} />
          {detailsBlock(a)}
        </Box>
      )
    }
    const detailsBlock = (a: AgentRun) =>
      isOpen(p, a) ? (
        <Box key={`det-${a.id}`} flexDirection="column" paddingLeft={isRtl() ? 0 : 2} paddingRight={isRtl() ? 2 : 0} alignItems={isRtl() ? 'flex-end' : undefined}>
          {detailLines(a, at).map((l, i) => (
            <Text key={i} dimColor={i > 0} bold={i === 0} color={i === 0 ? colorOf(tierOf(a.type)) : undefined}>
              {l}
            </Text>
          ))}
        </Box>
      ) : null
    const isEmpty = shown.length === 0 && planned.length === 0
    const summary = `≈${fmtCost(t.cost)}, ${fmtTokens(t.tokens)} ${s.tokensWord}, ${fmtTime(t.time)}`

    if (e.surface === 'desktop' && 'Svg' in ui) {
      const { Svg } = ui
      const W = Math.max(240, Math.min(900, (e.props.bodyColumns || 40) * 8 - 8))
      // In Hebrew the column hugs the right edge: buttons right-aligned.
      const align = isRtl() ? 'flex-end' : undefined
      // The plan and the work as one picture: a card per task with arrows from what it waits for.
      const top = statusSvg(W, list, at, title, planRows.length, [...lim, ...(await read($, codexUsage))], nowMs, runUse, f?.note ?? '', cache, taskRows.flatMap(r => (r.a ? [r.a] : [])), await read($, installed))
      const plan = taskRows.length && !isStaged ? planSvg(W, taskRows, at) : null
      const drawings = isStaged ? stageDrawings(W, stages, taskRows, at) : []
      // The Details buttons and the open blocks are under the picture: the grid grows with them.
      const withCard = isStaged ? stages.flatMap((g, i) => (drawings[i] ? shownRowsOf(g.rows, drawings[i]!.cap) : [])) : shownRowsOf(taskRows)
      const cardRows = detailRowsOf(withCard, openOf(p))
      const detailsH = cardRows.reduce((h, r) => h + LINE_H + (r.a && isOpen(p, r.a) ? detailLineCount(r.a, at, e.props.bodyColumns || 40) * LINE_H : 0), 0)
      const stagesH = isStaged ? drawings.reduce((h, d) => h + LINE_H + (d?.height ?? 0), 0) : 0
      const gridH = top.height + (isEmpty ? LINE_H : 0) + (plan?.height ?? 0) + stagesH + detailsH
      const stageBlock = (g: Stage, i: number) => {
        const d = drawings[i]
        const mine = new Set(g.rows.flatMap(r => (r.a ? [r.a.id] : [])))
        return (
          <Box key={`stagebox-${g.key}`} flexDirection="column" alignItems={align}>
            {stageHeader(g, t => t)}
            {d && <Svg source={d.source} alt={planAlt(g.rows)} width={W} height={d.height} />}
            {d && cardRows.filter(r => mine.has(r.a!.id)).map(cardRow)}
          </Box>
        )
      }
      return (
        <Box flexDirection="column">
          {/* The grid sizes the pane; the content is placed over it, as an
              absolute Box paints over the siblings before it. */}
          {gridTiles(gridH).map((tileH, i) => (
            <Svg key={`grid-${i}`} source={gridSvg(W, tileH)} alt="dotted grid" width={W} height={tileH} />
          ))}
          <Box flexDirection="column" position="absolute" top={0} left={0} right={0} alignItems={align}>
            <Svg source={top.source} alt={`${title || s.pane}: ${summary}`} width={W} height={top.height} />
            {cleanButton}
            {isEmpty && <Text dimColor>{s.empty}</Text>}
            {plan && <Svg source={plan.source} alt={planAlt(taskRows)} width={W} height={plan.height} />}
            {isStaged ? stages.map(stageBlock) : cardRows.map(cardRow)}
          </Box>
        </Box>
      )
    }

    // Terminal: the same content in text rows.
    const cols = Math.max(24, e.props.bodyColumns || 40)
    const barW = Math.max(6, Math.min(20, cols - 34))
    // `isRoundFirst`: a card of merged reruns names its round in front, where a narrow pane cannot cut it off.
    const row = (a: AgentRun, isRoundFirst = false) => {
      const round = a.round > 1 ? `${s.round} ${a.round}` : ''
      const tier = tierOf(a.type)
      const color = colorOf(tier)
      const ctx = ctxOf(a)
      const progress = progressOf(a)
      const model = `${cardModel(a)}${mainMark(a)}`
      const steps = a.stepTotal ? `${stepsDone(a)}/${a.stepTotal}${a.stepNote ? ' ' + a.stepNote : ''} · ` : ''
      return (
        <Box key={a.id} flexDirection="column" marginBottom={1}>
          <Box flexDirection="row" gap={1}>
            <Text color={color}>▣</Text>
            <Text bold wrap="truncate-end">
              {a.description || a.type}
            </Text>
            <Text color={isLimited(a) || isStopped(a) ? '#D4A24C' : a.status === 'failed' ? 'red' : a.status === 'done' ? 'green' : color}>{isLimited(a) || isStopped(a) ? '⏸' : STATUS_GLYPH[a.status]}</Text>
          </Box>
          <Text dimColor wrap="truncate-end">
            {'  '}
            {round && isRoundFirst ? `${round} · ` : ''}
            {tier === 'other' ? a.type : tierWord(tier)} · {model}
            {round && !isRoundFirst ? ` · ${round}` : ''}
          </Text>
          {isOther(a) ? <Text dimColor wrap="truncate-end">{'  '}{a.action ? `${a.action} · ` : ''}{fmtTime(elapsed(a, at))}</Text> : <Text wrap="truncate-end">
            {'  '}
            {progress === null ? <Text dimColor>{ctxBar(ctx, barW)}</Text> : <Text color={color}>{ctxBar(progress * 100, barW)}</Text>}
            <Text dimColor>
              {' '}
              {steps}{s.ctx} {ctx}% · {fmtTokens(a.contextTokens)} ≈{fmtCost(a.costUsd)} {fmtTime(elapsed(a, at))}
            </Text>
          </Text>}
          {toggleRow(a)}
          {detailsBlock(a)}
        </Box>
      )
    }

    const plannedRow = (pl: { n?: number; title: string; tier: string; after: number[] }) => {
      const tier = pl.tier in TIER_COLOR ? pl.tier : 'other'
      return (
        <Box key={`plan-${pl.n}`} flexDirection="column" marginBottom={1}>
          <Text dimColor wrap="truncate-end">
            <Text color={colorOf(tier)}>▢</Text> {pl.n}. {pl.title} ◷
          </Text>
          <Text dimColor wrap="truncate-end">
            {'  '}
            {tierWord(tier)} · {tierModel(tier)}
            {pl.after.length ? ` · ${s.after} ${pl.after.join(', ')}` : ''}
          </Text>
        </Box>
      )
    }

    // The plan's stages in text: a header line each, and under an open one its running, finished and waiting cards.
    const stagedRows = () =>
      stages.map(g => {
        const started = g.rows.flatMap(r => (r.a ? [r.a] : [])).reverse()
        return (
          <Box key={`stagebox-${g.key}`} flexDirection="column">
            {stageHeader(g, t => fitCols(t, cols))}
            {g.isOpen && [...started.filter(a => a.status === 'running'), ...started.filter(a => a.status !== 'running')].map(a => row(a, true))}
            {g.isOpen && g.rows.filter(r => !r.a).map(plannedRow)}
          </Box>
        )
      })

    // Grouped terminal view: one text line per label prefix; every line is cut to the columns.
    const groupedTerminal = () => {
      const tl = tally(shown)
      const mix = modelMix(shown)
      const cut = (text: string) => fitCols(text, cols)
      const groups = groupAgents(shown)
      const nameW = Math.min(14, Math.max(...groups.map(g => wideLen(g.key === 'other' ? tierWord('other') : g.key))))
      // The group lines of some agents, then the newest of them still running.
      const groupLines = (mine: AgentRun[]) => {
        const running = mine.filter(a => a.status === 'running').sort((a, b) => b.startedAt - a.startedAt)
        return (
          <Box flexDirection="column">
            {groupAgents(mine).map(g => {
              const name = g.key === 'other' ? tierWord('other') : g.key
              const counts = countsText(g)
              const glyph = g.running ? '●' : g.failed ? '✗' : g.limited || g.stopped ? '⏸' : '✓'
              const used = 2 + nameW + 1 + 1 + wideLen(counts)
              const bw = Math.max(0, Math.min(16, cols - used - 1))
              const filled = Math.round((bw * (g.agents.length - g.running)) / g.agents.length)
              const bar = bw >= 4 ? `${'█'.repeat(filled)}${'░'.repeat(bw - filled)} ` : ''
              return (
                <Text key={g.key} dimColor={!g.running} wrap="truncate-end">
                  {cut(`${glyph} ${padCols(fitCols(name, nameW), nameW)} ${bar}${counts}`)}
                </Text>
              )
            })}
            {running.slice(0, 4).map(a => (
              <Text key={a.id} wrap="truncate-end">
                {cut(`● ${a.description || a.type}  ${cardModel(a)} · ${fmtTokens(a.tokens)} · ${fmtTime(elapsed(a, at))}`)}
              </Text>
            ))}
            {running.length > 4 && <Text dimColor>{cut(`+${running.length - 4} ${s.moreRunning}`)}</Text>}
          </Box>
        )
      }
      const stageLines = () =>
        stages.map(g => {
          const waiting = g.rows.filter(r => !r.a).length
          return (
            <Box key={`stagebox-${g.key}`} flexDirection="column">
              {stageHeader(g, cut)}
              {g.isOpen && groupLines(g.rows.flatMap(r => r.runs ?? []).filter(x => !isCleared(x)))}
              {g.isOpen && waiting > 0 && <Text dimColor>{cut(`◷ ${s.planned} · ${waiting}`)}</Text>}
            </Box>
          )
        })
      return (
        <Box flexDirection="column" marginTop={1}>
          <Text wrap="truncate-end">
            {cut(`${tl.running} ${runningWord(tl.running)} · ${tl.done} ${s.doneN}${tl.failed ? ` · ${tl.failed} ${s.failedN}` : ''}${tl.limited ? ` · ${tl.limited} ${s.limitWord}` : ''}${tl.stopped ? ` · ${tl.stopped} ${s.stoppedWord}` : ''} · ${tl.total} ${s.startedSoFar}, ${tl.finished} ${s.nFinished}`)}
          </Text>
          {needsOf(shown, at).slice(0, MAX_NEEDS).map(n => (
            <Text key={`att-${n.a.id}`} color={n.kind === 'failed' ? '#E5484D' : '#D4A24C'} wrap="truncate-end">
              {cut(`${n.kind === 'failed' ? '✗' : n.kind === 'noreport' ? '⚠' : '⏸'} ${n.a.description || n.a.type} · ${n.kind === 'failed' ? s.failed : n.kind === 'limited' ? s.limitWord : n.kind === 'noreport' ? s.noReport : `${s.stalled} ${fmtTime(at - (n.a.lastAt ?? n.a.startedAt))}`}${n.a.action && n.kind !== 'noreport' ? ` · ${n.a.action}` : ''}`)}
            </Text>
          ))}
          <Text dimColor wrap="truncate-end">
            {cut(mix.rows.map(r => `${clip(r.name, MODEL_NAME_MAX)} ${r.agents} · ${fmtTokens(r.tokens)}`).join('  ') + (mix.isMixed && mix.top ? `  ${mix.top.pct}% ${s.shareOn} ${clip(mix.top.name.split(' ')[0] ?? '', 14)}` : ''))}
          </Text>
          {isStaged ? stageLines() : groupLines(shown)}
          {finished.length > 0 && toggleDone}
          {!finClosed &&
            finishedRows(finished).map(a => (
              <Text key={a.id} dimColor wrap="truncate-end">
                {cut(`${isLimited(a) || isStopped(a) ? '⏸' : a.status === 'failed' ? '✗' : '✓'} ${a.description || a.type}  ${cardModel(a)} · ${fmtTokens(a.tokens)} · ${fmtTime(elapsed(a, at))}`)}
              </Text>
            ))}
          {!finClosed && finished.length > finishedRows(finished).length && <Text dimColor>+{finished.length - finishedRows(finished).length}</Text>}
          {!isStaged && planned.length > 0 && <Text dimColor>{cut(`◷ ${s.planned} · ${planned.length}`)}</Text>}
          {finished.length > 0 && (
            <Text dimColor wrap="truncate-end">
              {cut(`${fmtTokens(finished.reduce((n, a) => n + a.tokens, 0))} ${s.tokensWord} · ≈${fmtCost(finished.reduce((n, a) => n + a.costUsd, 0))} ${s.apiEq}`)}
            </Text>
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold wrap="truncate-end">
            {title}
          </Text>
        </Box>
        {f?.note ? <Text dimColor wrap="truncate-end">{f.note}</Text> : null}
        <Text dimColor>
          ≈{fmtCost(t.cost)} · {fmtTokens(t.tokens)} {s.tokensWord} · {fmtTime(t.time)}
          {cache === null ? '' : ` · cache ${cache}m`}
        </Text>
        {cleanButton}
        {isGroupedView ? groupedTerminal() : isStaged ? (
          <Box flexDirection="column" marginTop={1}>{stagedRows()}</Box>
        ) : (
          <Box flexDirection="column" marginTop={1}>
            {isEmpty && <Text dimColor>{s.empty}</Text>}
            {running.length > 0 && <Text dimColor>{s.running} · {running.length}</Text>}
            {running.map(a => row(a))}
            {finished.length > 0 && toggleDone}
            {!p.isDoneCollapsed && finished.map(a => row(a))}
            {planned.length > 0 && <Text dimColor>{s.planned} · {planned.length}</Text>}
            {planned.map(plannedRow)}
          </Box>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const f = await readFlow($)
    if (f === null || e.props.hasSurvey) return next(e)
    // Draw this row with the other mods' bands beneath it. Claude Code's own placeholder ({ type: 'engine' }) is
    // never nested: the desktop drops a band that nests it.
    const drawn = await Promise.resolve(next(e)).catch(() => null)
    const below = drawn && typeof drawn === 'object' && (drawn as { type?: string }).type !== 'engine' ? drawn : null

    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const list = inRun(f, await readRows($))
    const crew = list.length + plannedOf(f, list).length
    const isWorking = list.some(a => a.status === 'running')
    const crewLabel = `${crew} ${agentsWord(crew)}`
    const crewButton = <Button key="duo-agents" label={crewLabel} plain onPress={() => void togglePane($)} />
    // The job's name for the bar: never the placeholder.
    const named = { ...f, title: jobTitle(f, list, await projectName($)) || tr().pane }
    // The bar counts what the agents really did (the same as the panel), not only what the orchestrator reported.
    const rows = taskRowsOf(f, list)
    // When the orchestrator marks tasks accepted or returned, only the accepted ones count as done.
    const marked = (f.tasks ?? []).some(t => t.accepted !== undefined)
    const live: Flow = list.length
      ? { ...named, done: marked ? (f.tasks ?? []).filter(t => t.accepted === true).length : rows.filter(r => r.a?.status === 'done').length, running: rows.filter(r => r.a?.status === 'running').length, total: Math.max(f.total, rows.length) }
      : named
    const percent = `${Math.round(ratio(live) * 100)}%`
    const usage = usageShort(await freshLimits($), f.isFinished ? await read($, runBase) : null)
    const looks = needsOf(list, safeNum(await read($, now))).length
    const alert = looks ? `⚠ ${looks}` : ''
    const dismiss = (
      <Button
        key="savvy-dismiss"
        label="✕"
        plain
        role="dismiss"
        onPress={() => updateFlow($, () => null)}
      />
    )

    // The terminal's element table is completed with an `Svg` that draws nothing: test the surface too.
    if (e.surface !== 'terminal' && 'Svg' in ui) {
      const { Svg } = ui
      // About 8 CSS px per reported column; the rest is the count, the dismiss
      // and their gaps. No floor above the slot: a row wider than it would wrap.
      const width = Math.max(180, Math.min(1600, (e.props.bodyColumns || 100) * 8 - 96 - Math.max(0, Math.round(textWidth(crewLabel, 12)) - 20)))
      return (
        <Box flexDirection="column">
          <Box flexDirection={isRtl() ? 'row-reverse' : 'row'} alignItems="center" gap={1}>
            <Svg source={rowSvg(live, width, isWorking, usage, alert)} alt={`${live.title}: ${label(live)}, ${percent}`} width={width} height={H} />
            {crewButton}
            {dismiss}
          </Box>
          {below}
        </Box>
      )
    }

    const cols = e.props.bodyColumns
    const titleW = Math.max(8, Math.min(30, named.title.length + 2, Math.floor(cols / 3)))
    const width = Math.max(6, Math.min(40, cols - titleW - 32))
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={2}>
          <Box width={titleW} flexShrink={0}>
            <Text color={f.isFinished ? DONE : ACCENT}>● </Text>
            <Text wrap="truncate-end">{named.title}</Text>
          </Box>
          <Text color={f.isFinished ? DONE : ACCENT}>{barText(live, width)}</Text>
          <Text bold>{label(live)}</Text>
          <Text dimColor>{percent}</Text>
          <Text color={CLAY}>▣</Text>
          {crewButton}
          {dismiss}
        </Box>
        {below}
      </Box>
    )
  })
}
