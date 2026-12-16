// Jobs of the Codex plugin (codex@openai-codex) as panel cards. The plugin keeps them in
// `~/.claude/plugins/data/codex*/state/<workspace>/state.json`; only this session's jobs are shown.
import type { AgentRun, CodexInfo } from '../types'

export const CODEX_TYPE = 'codex:job'

export type CodexJob = {
  id: string
  sessionId?: string
  status?: string
  phase?: string
  title?: string
  summary?: string
  kind?: string
  pid?: number | null
  createdAt?: string
  startedAt?: string
  updatedAt?: string
  completedAt?: string
  errorMessage?: string
  logFile?: string
  request?: { prompt?: string; effort?: string; write?: boolean }
  threadId?: string
}

const time = (v: unknown): number | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : Number.NaN
  return Number.isFinite(t) ? t : undefined
}
// Without the prompt's XML-like tags and Markdown's marks, which a card would show as they are.
const text = (v: unknown): string =>
  typeof v === 'string'
    ? v.replace(/<\/?[a-z][\w-]*>/gi, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim()
    : ''

/** The jobs in one state file that belong to this session; a damaged file holds none. */
export const codexJobs = (raw: string, sessionId: string): CodexJob[] => {
  try {
    const jobs: unknown = (JSON.parse(raw) as { jobs?: unknown }).jobs
    return Array.isArray(jobs) ? jobs.filter((j): j is CodexJob => !!j && typeof j.id === 'string' && j.sessionId === sessionId) : []
  } catch {
    return []
  }
}

export type CodexLog = { commands: number; failed: number; recent: string[]; note?: string }

const RECENT = 6
// `/bin/zsh -lc 'x=/a/path git log'` reads as `git log`: the shell wrapper and leading path variables are noise.
const command = (raw: string): string =>
  raw
    .replace(/^\/bin\/(?:ba|z)?sh -lc\s+/, '')
    .replace(/^["']/, '')
    .replace(/["']?(?: \(exit -?\d+\))?$/, '')
    .replace(/^(?:\w+=(?:"[^"]*"|'[^']*'|[^\s;"']+)(?:;\s*|\s+))+/, '')

/** The job's log: what it ran (with the time since `startedAt`) and the last thing it wrote. */
export const codexLog = (raw: string, startedAt: number): CodexLog => {
  const out: CodexLog = { commands: 0, failed: 0, recent: [] }
  const parts = raw.split(/^\[(\d{4}-\d\d-\d\dT[\d:.]+Z)\] /m)
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const [head = '', ...body] = (parts[i + 1] ?? '').split('\n')
    const since = Math.max(0, Math.round(((time(parts[i]) ?? startedAt) - startedAt) / 1000))
    const at = `+${Math.floor(since / 60)}:${String(since % 60).padStart(2, '0')}`
    const add = (line: string) => out.recent.push(`${at} ${line.replace(/\s+/g, ' ').slice(0, 100)}`)
    if (head.startsWith('Running command: ')) {
      out.commands++
      add(`$ ${command(head.slice(17))}`)
    } else if (head.startsWith('Command failed: ')) {
      out.failed++
      add(`✗ ${command(head.slice(16))}`)
    } else if (head.startsWith('Calling ')) add(head.slice(8).replace(/^codex_apps\//, '').replace(/\.$/, ''))
    else if (head === 'Assistant message') out.note = text(body.join(' ')).slice(0, 400) || out.note
  }
  out.recent = out.recent.slice(-RECENT)
  return out
}

export type CodexThread = { model?: string; effort?: string; tokens?: number; cachedTokens?: number; outputTokens?: number; ctxPct?: number; ctxMax?: number }

/** Lines of the thread's rollout file (`~/.codex/sessions`): the model and effort it really ran with, and its tokens. */
export const codexThread = (lines: string): CodexThread => {
  const out: CodexThread = {}
  const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  for (const line of lines.split('\n')) {
    if (!line.includes('"turn_context"') && !line.includes('"token_count"')) continue
    try {
      const d = JSON.parse(line)
      const p = d.payload
      if (d.type === 'turn_context') {
        if (typeof p.model === 'string') out.model = p.model
        if (typeof p.effort === 'string') out.effort = p.effort
      } else if (p?.type === 'token_count' && p.info) {
        const total = p.info.total_token_usage
        out.tokens = num(total?.total_tokens)
        out.cachedTokens = num(total?.cached_input_tokens)
        out.outputTokens = num(total?.output_tokens)
        out.ctxMax = num(p.info.model_context_window)
        const last = num(p.info.last_token_usage?.total_tokens)
        out.ctxPct = last !== undefined && out.ctxMax ? Math.round((100 * last) / out.ctxMax) : undefined
      }
    } catch {}
  }
  return out
}

/**
 * `isGone`: the job says it is running and its process no longer exists. `loggedAt`: when its log was last written,
 * the sign of life between two phase changes.
 */
export const codexRun = (j: CodexJob, isGone: boolean, loggedAt = 0, log: CodexLog = { commands: 0, failed: 0, recent: [] }, thread: CodexThread = {}): AgentRun => {
  const isLive = (j.status === 'running' || j.status === 'queued') && !isGone
  const startedAt = time(j.startedAt) ?? time(j.createdAt) ?? 0
  const updatedAt = time(j.updatedAt) ?? startedAt
  const review = !!j.kind && j.kind !== 'task'
  const brief = text(j.request?.prompt) || text(j.summary) || text(j.title) || j.id
  const effort = thread.effort ?? (typeof j.request?.effort === 'string' ? j.request.effort : '')
  const { model, effort: _, ...use } = thread
  const info: CodexInfo = {
    review,
    brief: brief.slice(0, 600),
    ...(j.status === 'completed' && text(j.summary) ? { answer: text(j.summary).slice(0, 700) } : {}),
    ...(isLive && log.note ? { note: log.note } : {}),
    ...(typeof j.request?.write === 'boolean' ? { isWrite: j.request.write } : {}),
    commands: log.commands,
    failed: log.failed,
    recent: log.recent,
    ...use,
    ...(j.logFile ? { logFile: j.logFile } : {}),
  }
  return {
    codex: info,
    id: `codex-${j.id}`,
    type: CODEX_TYPE,
    // The brief names the job the whole time; `summary` turns into the answer once it ends.
    description: brief.slice(0, 120),
    model: model || (review ? 'Codex review' : 'Codex'),
    ...(effort ? { effort } : {}),
    status: isLive ? 'running' : j.status === 'completed' ? 'done' : 'failed',
    startedAt,
    ...(isLive ? { lastAt: Math.max(updatedAt, loggedAt), busy: true, action: text(j.phase) || undefined } : { endedAt: time(j.completedAt) ?? updatedAt }),
    // A cancelled job and one whose process died were stopped, not broken.
    ...(j.status === 'cancelled' || isGone ? { stopped: true } : {}),
    ...(j.status === 'failed' ? { result: text(j.errorMessage).slice(0, 200) || undefined } : {}),
    contextTokens: 0,
    contextMax: 1,
    tokens: 0,
    costUsd: 0,
    steps: 0,
    round: 1,
  }
}

/**
 * A finished agent that only handed a job to Codex (`codex:codex-rescue`): the job has its own card, so the agent's
 * says nothing more. It keeps its card while running, when it failed, and when no job of its can be seen.
 */
export const isForwarded = (a: AgentRun, jobs: readonly AgentRun[]): boolean =>
  a.type === 'codex:codex-rescue' && a.status === 'done' && a.endedAt !== undefined && jobs.some(j => j.type === CODEX_TYPE && j.startedAt >= a.startedAt - 1000 && j.startedAt <= a.endedAt! + 5000)

export type CodexLimit = { kind: string; label: string; percentUsed: number; resetsAt?: string }

/** The account's usage windows as the last `token_count` line of a rollout reports them; none when it reports none. */
export const codexLimits = (lines: string): CodexLimit[] => {
  for (const line of lines.split('\n').reverse()) {
    if (!line.includes('"rate_limits"')) continue
    try {
      const r = JSON.parse(line).payload?.rate_limits
      const out = (['primary', 'secondary'] as const).flatMap(kind => {
        const w = r?.[kind]
        if (typeof w?.used_percent !== 'number' || !Number.isFinite(w.used_percent)) return []
        const minutes = typeof w.window_minutes === 'number' ? w.window_minutes : 0
        const span = minutes >= 1440 ? ` ${Math.round(minutes / 1440)}d` : minutes >= 60 ? ` ${Math.round(minutes / 60)}h` : ''
        const reset = typeof w.resets_at === 'number' ? new Date(w.resets_at * 1000) : null
        return [{ kind: `codex_${kind}`, label: `Codex${span}`, percentUsed: w.used_percent, ...(reset && Number.isFinite(reset.getTime()) ? { resetsAt: reset.toISOString() } : {}) }]
      })
      if (out.length) return out
    } catch {}
  }
  return []
}
