// Sessions of the Gemini CLI as panel cards. The CLI writes each one to `~/.gemini/tmp/<project>/chats/session-*.jsonl`:
// a header line, then one line per message (and `$set` lines that update the header).
import type { AgentRun, CodexInfo } from '../types'

export const GEMINI_TYPE = 'gemini:session'
/** A session written to within this long is still working. */
export const GEMINI_LIVE_MS = 90_000

const time = (v: unknown): number | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : Number.NaN
  return Number.isFinite(t) ? t : undefined
}
const text = (v: unknown): string => {
  const raw = typeof v === 'string' ? v : Array.isArray(v) ? v.map(p => (typeof p?.text === 'string' ? p.text : '')).join(' ') : ''
  return raw.replace(/<\/?[a-z][\w-]*>/gi, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim()
}
const args = (v: unknown): string => {
  const raw = typeof v === 'string' ? v : JSON.stringify(v ?? '')
  return raw.replace(/[{}"']/g, '').replace(/\s+/g, ' ').slice(0, 70)
}

type Num = number | undefined
const num = (v: unknown): Num => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/**
 * `head`: the header line and the first user message (they can be far apart); `tail`: its end, whose first line may be cut. The tokens
 * are those of the last request, not a sum: the file is too big to read whole. A session resumed after the panel started
 * counts from `since`: its own start may be months ago.
 */
export const geminiRun = (head: string, tail: string, mtimeMs: number, nowMs: number, since = 0): AgentRun | null => {
  let startedAt: number | undefined
  let id = ''
  let brief = ''
  const lines = (s: string) => s.split('\n').flatMap(l => { try { return [JSON.parse(l)] } catch { return [] } })
  for (const d of lines(head)) {
    if (typeof d.sessionId === 'string' && !id) {
      id = d.sessionId
      startedAt = Math.max(time(d.startTime) ?? 0, since) || undefined
      if (d.kind && d.kind !== 'main') return null
    }
    if (!brief && d.type === 'user') brief = text(d.content)
  }
  if (!id) return null
  let model = ''
  let usage: Record<string, unknown> | undefined
  let note = ''
  let commands = 0
  let failed = 0
  const recent: string[] = []
  for (const d of lines(tail)) {
    if (d.type === 'gemini' && typeof d.model === 'string' && d.model) model = d.model
    if (d.type === 'gemini' && d.tokens) usage = d.tokens
    if (d.type === 'gemini' && text(d.content)) note = text(d.content)
    if (d.type === 'gemini' && Array.isArray(d.toolCalls))
      for (const t of d.toolCalls) {
        commands++
        if (t?.status && t.status !== 'success') failed++
        const at = Math.max(0, Math.round(((time(t?.timestamp) ?? time(d.timestamp) ?? mtimeMs) - (startedAt ?? mtimeMs)) / 1000))
        recent.push(`+${Math.floor(at / 60)}:${String(at % 60).padStart(2, '0')} ${t?.status && t.status !== 'success' ? '✗ ' : ''}${String(t?.name ?? 'tool')}${t?.args ? ` ${args(t.args)}` : ''}`.slice(0, 110))
      }
  }
  const isLive = nowMs - mtimeMs < GEMINI_LIVE_MS
  const info: CodexInfo = {
    review: false,
    tool: 'gemini',
    isLast: true,
    brief: (brief || id).slice(0, 600),
    ...(isLive ? (note ? { note: note.slice(0, 400) } : {}) : note ? { answer: note.slice(0, 700) } : {}),
    commands,
    failed,
    recent: recent.slice(-6),
    ...(num(usage?.total) !== undefined ? { tokens: num(usage?.total) } : {}),
    ...(num(usage?.cached) !== undefined ? { cachedTokens: num(usage?.cached) } : {}),
    ...(num(usage?.output) !== undefined ? { outputTokens: num(usage?.output) } : {}),
  }
  return {
    id: `gemini-${id}`,
    type: GEMINI_TYPE,
    description: (brief || id).slice(0, 120),
    model: model || 'Gemini',
    status: 'done',
    startedAt: startedAt ?? mtimeMs,
    ...(isLive ? { lastAt: mtimeMs, busy: true } : { endedAt: mtimeMs }),
    contextTokens: 0,
    contextMax: 1,
    tokens: 0,
    costUsd: 0,
    steps: 0,
    round: 1,
    codex: info,
    ...(isLive ? { status: 'running' as const } : {}),
  }
}
