// Sessions of OpenCode as panel cards, read from its SQLite database (`~/.local/share/opencode/opencode.db`, table `session_v2`).
// Only that table is read: the same file holds credentials, which are never queried.
import type { AgentRun, CodexInfo } from '../types'

export const OPENCODE_TYPE = 'opencode:session'
/** A session updated within this long is still working, unless its own idle mark is newer. */
export const OPENCODE_LIVE_MS = 90_000
/** A session marked busy and silent for longer than this was left behind by a process that died. */
export const OPENCODE_BUSY_MS = 600_000

/** `since` is a number from the clock, so it cannot carry SQL. */
export const opencodeQuery = (since: number): string =>
  `select id,title,model,tokens_input,tokens_output,tokens_reasoning,tokens_cache_read,time_created,time_updated,time_busy,time_idle from session_v2 where parent_id is null and time_updated >= ${Math.floor(Number(since) || 0)} order by time_updated desc limit 8`

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

const modelName = (v: unknown): string => {
  if (typeof v !== 'string' || !v) return 'OpenCode'
  try {
    const m = JSON.parse(v)
    return String(m?.modelID ?? m?.id ?? 'OpenCode')
  } catch {
    return v
  }
}

/** `out` is the output of `sqlite3 -json`; anything else gives no cards. */
export const opencodeRuns = (out: string, nowMs: number, since = 0): AgentRun[] => {
  let rows: unknown
  try { rows = JSON.parse(out) } catch { return [] }
  if (!Array.isArray(rows)) return []
  return rows.flatMap((r: Record<string, unknown>) => {
    if (typeof r?.id !== 'string') return []
    const updated = num(r.time_updated)
    const busy = num(r.time_busy)
    const idle = num(r.time_idle)
    const quiet = nowMs - updated
    const isLive = busy > idle ? quiet < OPENCODE_BUSY_MS : !idle && quiet < OPENCODE_LIVE_MS
    const brief = String(r.title || r.id).replace(/\s+/g, ' ').trim()
    const tokens = num(r.tokens_input) + num(r.tokens_output) + num(r.tokens_reasoning) + num(r.tokens_cache_read)
    const info: CodexInfo = {
      review: false,
      tool: 'opencode',
      isLast: true,
      brief: brief.slice(0, 600),
      commands: 0,
      failed: 0,
      recent: [],
      ...(tokens ? { tokens, cachedTokens: num(r.tokens_cache_read), outputTokens: num(r.tokens_output) } : {}),
    }
    return [{
      id: `opencode-${r.id}`,
      type: OPENCODE_TYPE,
      description: brief.slice(0, 120),
      model: modelName(r.model),
      status: isLive ? ('running' as const) : ('done' as const),
      startedAt: Math.max(num(r.time_created), since) || updated,
      ...(isLive ? { lastAt: updated, busy: true } : { endedAt: updated }),
      contextTokens: 0,
      contextMax: 1,
      tokens: 0,
      costUsd: 0,
      steps: 0,
      round: 1,
      codex: info,
    }]
  }).sort((a, b) => a.startedAt - b.startedAt)
}
