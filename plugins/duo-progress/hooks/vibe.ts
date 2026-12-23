// Sessions of Mistral Vibe as panel cards. Each one is a folder in `~/.vibe/logs/session` with `meta.json` and `messages.jsonl`.
import type { AgentRun } from '../types'
import { cliRun, oneLine, time } from './cli'

export const VIBE_TYPE = 'vibe:session'

/** `meta` is meta.json; `tail` the end of messages.jsonl, whose first line may be cut. A final answer means the turn is over. */
export const vibeRun = (meta: string, tail: string, mtimeMs: number, nowMs: number, since = 0): AgentRun | null => {
  let m: Record<string, any>
  try { m = JSON.parse(meta) } catch { return null }
  if (typeof m?.session_id !== 'string' || m.parent_session_id) return null
  let last: Record<string, any> = {}
  for (const l of tail.split('\n')) { try { last = JSON.parse(l) } catch {} }
  const isOver = last.role === 'assistant' && !last.tool_calls?.length
  return cliRun({
    tool: 'vibe',
    id: m.session_id,
    brief: oneLine(m.title) || m.session_id,
    model: typeof m.config?.active_model === 'string' ? m.config.active_model : 'Vibe',
    startedAt: time(m.start_time),
    tokens: m.stats?.session_total_llm_tokens,
    mtimeMs, nowMs, since, isOver,
  })
}
