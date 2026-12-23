export type Phase = 'plan' | 'design' | 'delegate' | 'review' | 'close'

export type PlannedTask = {
  title: string
  tier: string
  after: number[]
  /** The orchestrator's own reason for this tier, as it wrote it. */
  why?: string
  /** Set by the orchestrator: true once the task is accepted after review, false when it was returned for rework. */
  accepted?: boolean
  /** Which stage of the plan the task is in, from 1. Absent in state saved by older versions: stage 1. */
  stage?: number
  /** The orchestrator's name for the stage, shown in its header. */
  stageLabel?: string
}

export type Flow = {
  title: string
  total: number
  done: number
  running: number
  phase: Phase
  isFinished: boolean
  tasks: PlannedTask[]
  /** When each stage first appeared (ms), stage 1 first: agents with no task join the stage whose time they started in. */
  stageAt?: number[]
  /** The orchestrator's one-sentence remark on the run (a skipped gate and why), shown under the title. */
  note?: string
  // A flow the panel made itself for agents started outside a duo flow: it counts them.
  isImplicit?: boolean
  // When it began (ms): it counts the agents started since.
  since?: number
}

export type AgentStatus = 'running' | 'done' | 'failed'

export type CliTool = 'gemini' | 'opencode' | 'vibe' | 'copilot' | 'qwen' | 'lumo' | 'lmstudio'

/** What only a Codex job has, for its Details. */
export type CodexInfo = {
  /** Set for another CLI's session; unset for Codex. */
  tool?: CliTool
  /** The tokens are those of the last request, not a sum. */
  isLast?: boolean
  review: boolean
  brief: string
  answer?: string
  /** The latest message Codex wrote while working. */
  note?: string
  isWrite?: boolean
  commands: number
  failed: number
  /** The latest actions, each with its time since the start. */
  recent: string[]
  tokens?: number
  cachedTokens?: number
  outputTokens?: number
  ctxPct?: number
  ctxMax?: number
  logFile?: string
}

export type AgentRun = {
  codex?: CodexInfo
  id: string
  agentId?: string
  type: string
  description: string
  model: string
  /** The main session's model, kept for a non-pipeline run that was given no model of its own (a fork too): the card says so. Dropped for good once the run reports another model. */
  mainModel?: string
  effort?: string
  status: AgentStatus
  startedAt: number
  endedAt?: number
  contextTokens: number
  contextMax: number
  tokens: number
  costUsd: number
  steps: number
  round: number
  /** Self-reported by the worker through the `step` tool. */
  stepDone?: number
  stepTotal?: number
  stepNote?: string
  /** Titles of the planned steps, if the worker gave them. */
  stepPlan?: string[]
  /** One entry per `step` call: `n` steps were done at time `at`, `note` is the step then in progress. */
  stepLog?: { n: number; note: string; at: number }[]
  /** Last sign of life: spawn, a model request, a step report or a tool call. */
  lastAt?: number
  /** A tool call is running: a long build is not a stall. Derived from `inFlight > 0`. */
  busy?: boolean
  /** Tool calls in flight now: parallel calls each add one, so the first to end does not clear `busy`. */
  inFlight?: number
  /** What the last tool call was doing, in a few words ("editing cart.py"). */
  action?: string
  /** Files the agent edited or wrote, as given. */
  files?: string[]
  /** When the agent last made a tool call or a model request, newest last (recent minutes only): the pulse on its card. */
  ticks?: number[]
  /** The last tool calls as a signature and whether the call failed, newest last: what the looping badge reads. No command text is kept. */
  calls?: { s: string; x?: boolean }[]
  /** The start of the agent's final answer. */
  result?: string
  /** The brief the agent was started with, clipped to 600 characters. */
  prompt?: string
  /** The agent's answer, clipped to 2000 characters. */
  answer?: string
  /** For a checker or reviewer: whether its answer opens with PASS or FAIL. */
  verdict?: 'pass' | 'fail'
}

export type Panel = {
  isDoneCollapsed: boolean
  /** When "Clean done" was last pressed: agents that had ended by then are not drawn. */
  cleanedAt?: number
  /** Grouped view only: the Finished list is open. Absent (closed) in state saved by older versions. */
  isFinishedOpen?: boolean
  /** Which body the panel draws: one row per agent or one per stage. Set when agents start or end, with a margin so it does not flip back and forth. */
  view?: 'detail' | 'grouped'
  autoOpenedFor: string
  /** Agent row ids whose details are expanded. Absent in state saved by older versions. */
  openIds?: string[]
  /** Stages the user opened (true) or closed (false) by hand; the others open and close by themselves. */
  stageOpen?: Record<string, boolean>
}

export type Limit = { kind: string; percentUsed: number; resetsAt?: string; label?: string }
export type RunBase = Partial<Record<'five_hour' | 'seven_day', number>> | null

declare module 'claude-code' {
  interface PluginState {
    'duo-progress': {
      flow: Flow | null
      agents: AgentRun[]
      codex: AgentRun[]
      codexUsage: Limit[]
      gemini: AgentRun[]
      opencode: AgentRun[]
      clis: AgentRun[]
      installed: string[]
      panelStart: number
      panel: Panel
      now: number
      limits: Limit[]
      runBase: RunBase
      closedAt: number | null
      cacheUntil: number | null
    }
  }
}
