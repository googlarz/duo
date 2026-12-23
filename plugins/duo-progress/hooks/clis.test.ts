import { expect, test } from 'claude-code/testing'
import { statusSvg } from './register'
import { vibeRun } from './vibe'
import { copilotRun, lmsRuns, lumoRun, qwenRun } from './others'

const NOW = 1_000_000_000_000
const meta = JSON.stringify({ session_id: 'v1', title: 'Fix the build', config: { active_model: 'mistral-medium' }, stats: { session_total_llm_tokens: 1200 } })

test('vibe: a session runs until its final answer', () => {
  const busy = vibeRun(meta, '{"role":"assistant","tool_calls":[{}]}', NOW - 1000, NOW)!
  expect(busy.status).toBe('running')
  expect(busy.model).toBe('mistral-medium')
  expect(busy.codex?.tokens).toBe(1200)
  expect(vibeRun(meta, 'cut{\n{"role":"assistant","content":"done"}', NOW - 1000, NOW)!.status).toBe('done')
  expect(vibeRun(meta, '{"role":"user"}', NOW - 100_000, NOW)!.status).toBe('done')
  expect(vibeRun('nonsense', '', NOW, NOW)).toBeNull()
})

test('status: every installed CLI shows its mark, and bars are green', () => {
  const have = ['gemini', 'opencode', 'vibe', 'copilot', 'qwen', 'ollama', 'lmstudio', 'lumo']
  const s = statusSvg(900, [], 0, 'Big job', 0, [{ kind: 'codex', label: 'Codex 7d', percentUsed: 30 } as never], NOW, '', '', null, [], have).source
  for (const name of ['Codex', 'Gemini', 'OpenCode', 'Mistral Vibe', 'Copilot', 'Qwen', 'Ollama', 'LM Studio', 'Lumo']) expect(s).toContain(`<title>${name}</title>`)
  expect(s).toContain('fill="#3FB68B"')
  expect(s).not.toContain('fill="#9B8AF5"')
  // A narrow pane drops idle marks instead of running over its edge.
  expect(statusSvg(150, [], 0, 'Big job', 0, [], NOW, '', '', null, [], have).source).not.toContain('<title>Lumo</title>')
})

const at = { mtimeMs: NOW - 1000, nowMs: NOW, since: 0 }
const L = (...v: object[]) => v.map(x => JSON.stringify(x)).join('\n')

test('copilot, qwen, lumo: the first prompt names the card and a finished turn ends it', () => {
  const cHead = L({ type: 'session.start', data: { sessionId: 'c', selectedModel: 'gpt' } }, { type: 'user.message', data: { content: 'Fix it' } })
  expect(copilotRun(cHead, L({ type: 'assistant.turn_start', data: {} }), at)!.status).toBe('running')
  expect(copilotRun(cHead, L({ type: 'assistant.turn_end', data: {} }), at)!.description).toBe('Fix it')
  expect(copilotRun(cHead, L({ type: 'assistant.turn_end', data: {} }), at)!.status).toBe('done')
  const qHead = L({ type: 'user', sessionId: 'q', message: { parts: [{ text: 'Explain' }] } })
  expect(qwenRun(qHead, qHead, at)!.status).toBe('running')
  expect(qwenRun(qHead, L({ type: 'assistant', model: 'qwen3', message: { parts: [{ text: 'ok' }] } }), at)!.status).toBe('done')
  const uHead = L({ kind: 'session', ts: NOW - 5000, body: { session_id: 'u', model: 'lumo' } }, { kind: 'user', body: { text: 'Hi' } })
  expect(lumoRun(uHead, L({ kind: 'assistant', body: { tool_calls: [{}] } }), at)!.status).toBe('running')
  expect(lumoRun(uHead, L({ kind: 'assistant', body: { text: 'x' } }), at)!.status).toBe('done')
  expect(copilotRun('', '', at)).toBeNull()
})

test('lmstudio: only a busy model is a card', () => {
  const out = JSON.stringify([{ identifier: 'a', status: 'idle' }, { identifier: 'b', status: 'generating', modelKey: 'm' }])
  expect(lmsRuns(out, NOW).map(r => r.id)).toEqual(['lmstudio-b'])
  expect(lmsRuns('no', NOW)).toEqual([])
})
