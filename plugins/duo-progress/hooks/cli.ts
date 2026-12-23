// What the cards of the smaller CLIs share.
import type { AgentRun, CliTool, CodexInfo } from '../types'

/** A session written to within this long, with no finished turn at its end, is still working. */
export const CLI_LIVE_MS = 90_000

export const time = (v: unknown): number => {
  const t = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : Number.NaN
  return Number.isFinite(t) ? t : 0
}
export const oneLine = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')

export const cliRun = (s: { tool: CliTool; id: string; brief: string; model: string; startedAt: number; tokens?: unknown; mtimeMs: number; nowMs: number; since: number; isOver: boolean }): AgentRun => {
  const isLive = !s.isOver && s.nowMs - s.mtimeMs < CLI_LIVE_MS
  const tokens = typeof s.tokens === 'number' && Number.isFinite(s.tokens) && s.tokens > 0 ? s.tokens : 0
  const info: CodexInfo = { review: false, tool: s.tool, isLast: true, brief: s.brief.slice(0, 600), commands: 0, failed: 0, recent: [], ...(tokens ? { tokens } : {}) }
  return {
    id: `${s.tool}-${s.id}`,
    type: `${s.tool}:session`,
    description: s.brief.slice(0, 120),
    model: s.model,
    status: isLive ? 'running' : 'done',
    startedAt: Math.max(s.startedAt, s.since) || s.mtimeMs,
    ...(isLive ? { lastAt: s.mtimeMs, busy: true } : { endedAt: s.mtimeMs }),
    contextTokens: 0,
    contextMax: 1,
    tokens: 0,
    costUsd: 0,
    steps: 0,
    round: 1,
    codex: info,
  }
}
