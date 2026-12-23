// Cards for Copilot CLI, Qwen Code, Lumo Code and LM Studio. Shapes follow their published sources.
import type { AgentRun } from '../types'
import { cliRun, oneLine, time } from './cli'

type Line = Record<string, any>
const lines = (s: string): Line[] => s.split('\n').flatMap(l => { try { const v = JSON.parse(l); return v && typeof v === 'object' ? [v] : [] } catch { return [] } })
const sum = (...v: unknown[]): number => v.reduce<number>((a, b) => a + (typeof b === 'number' && Number.isFinite(b) ? b : 0), 0)
type At = { mtimeMs: number; nowMs: number; since: number }

/** `head`: session.start and the first user.message; `tail`: the end of events.jsonl. */
export const copilotRun = (head: string, tail: string, at: At): AgentRun | null => {
  const first = lines(head)
  const start = first.find(e => e.type === 'session.start')?.data
  if (typeof start?.sessionId !== 'string') return null
  let model = start.selectedModel
  let isOver = false
  for (const e of lines(tail)) {
    model = e.data?.newModel ?? e.data?.model ?? model
    if (e.type === 'assistant.turn_end' || e.type === 'session.shutdown') isOver = true
    else if (e.type === 'user.message' || e.type === 'assistant.turn_start') isOver = false
  }
  return cliRun({
    tool: 'copilot', id: start.sessionId, brief: oneLine(first.find(e => e.type === 'user.message')?.data?.content) || start.sessionId,
    model: typeof model === 'string' ? model : 'Copilot', startedAt: time(start.startTime), isOver, ...at,
  })
}

const partsText = (m: Line | undefined): string => oneLine((m?.parts ?? []).map((p: Line) => (typeof p?.text === 'string' ? p.text : '')).join(' '))

/** `head`: the first user record; `tail`: the end of the chat file. */
export const qwenRun = (head: string, tail: string, at: At): AgentRun | null => {
  const first = lines(head).find(r => r.type === 'user' && !r.subtype)
  if (typeof first?.sessionId !== 'string') return null
  const rows = lines(tail)
  const answers = rows.filter(r => r.type === 'assistant')
  const last = rows.filter(r => r.type !== 'system').at(-1)
  return cliRun({
    tool: 'qwen', id: first.sessionId, brief: partsText(first.message) || first.sessionId,
    model: answers.at(-1)?.model ?? 'Qwen', startedAt: time(first.timestamp), tokens: answers.at(-1)?.usageMetadata?.totalTokenCount,
    isOver: last?.type === 'assistant' && !last.message?.parts?.some((p: Line) => p?.functionCall), ...at,
  })
}

/** `head`: the session record and the first user record; `tail`: the end of the session file. */
export const lumoRun = (head: string, tail: string, at: At): AgentRun | null => {
  const first = lines(head)
  const session = first.find(r => r.kind === 'session')
  const id = session?.body?.session_id
  if (typeof id !== 'string') return null
  const rows = lines(tail)
  const last = rows.filter(r => ['user', 'assistant', 'tool_result', 'interrupted', 'error'].includes(r.kind)).at(-1)
  const usage = rows.filter(r => r.kind === 'assistant').at(-1)?.body?.usage
  return cliRun({
    tool: 'lumo', id, brief: oneLine(first.find(r => r.kind === 'user')?.body?.text) || id,
    model: rows.filter(r => r.kind === 'model').at(-1)?.body?.model ?? session?.body?.model ?? 'Lumo', startedAt: time(session?.ts),
    tokens: sum(usage?.prompt_tokens, usage?.completion_tokens),
    isOver: last?.kind === 'interrupted' || last?.kind === 'error' || (last?.kind === 'assistant' && !last.body?.tool_calls?.length), ...at,
  })
}

/** `out` is `lms ps --json`. A loaded model that is busy is a card; an idle one is not. */
export const lmsRuns = (out: string, nowMs: number, before: readonly AgentRun[] = []): AgentRun[] => {
  let rows: unknown
  try { rows = JSON.parse(out) } catch { return [] }
  if (!Array.isArray(rows)) return []
  return rows.flatMap((r: Line) => {
    if (typeof r?.identifier !== 'string' || !r.status || r.status === 'idle') return []
    const id = `lmstudio-${r.identifier}`
    const run = cliRun({ tool: 'lmstudio', id: r.identifier, brief: oneLine(r.displayName) || r.identifier, model: String(r.modelKey ?? 'LM Studio'), startedAt: before.find(a => a.id === id)?.startedAt ?? nowMs, mtimeMs: nowMs, nowMs, since: 0, isOver: false })
    return [run]
  })
}
