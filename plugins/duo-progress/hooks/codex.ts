// Jobs of the Codex plugin (codex@openai-codex) as panel cards. The plugin keeps them in
// `~/.claude/plugins/data/codex*/state/<workspace>/state.json`; only this session's jobs are shown.
import type { AgentRun } from '../types'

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
}

const time = (v: unknown): number | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : Number.NaN
  return Number.isFinite(t) ? t : undefined
}
const text = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')

/** The jobs in one state file that belong to this session; a damaged file holds none. */
export const codexJobs = (raw: string, sessionId: string): CodexJob[] => {
  try {
    const jobs: unknown = (JSON.parse(raw) as { jobs?: unknown }).jobs
    return Array.isArray(jobs) ? jobs.filter((j): j is CodexJob => !!j && typeof j.id === 'string' && j.sessionId === sessionId) : []
  } catch {
    return []
  }
}

/** `isGone`: the job says it is running and its process no longer exists. */
export const codexRun = (j: CodexJob, isGone: boolean): AgentRun => {
  const isLive = (j.status === 'running' || j.status === 'queued') && !isGone
  const startedAt = time(j.startedAt) ?? time(j.createdAt) ?? 0
  const updatedAt = time(j.updatedAt) ?? startedAt
  return {
    id: `codex-${j.id}`,
    type: CODEX_TYPE,
    description: (text(j.summary) || text(j.title) || j.id).slice(0, 120),
    model: j.kind && j.kind !== 'task' ? 'Codex review' : 'Codex',
    status: isLive ? 'running' : j.status === 'completed' ? 'done' : 'failed',
    startedAt,
    ...(isLive ? { lastAt: updatedAt, busy: true, action: text(j.phase) || undefined } : { endedAt: time(j.completedAt) ?? updatedAt }),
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
