export type Zone = 'warming' | 'good' | 'sweet' | 'stretch' | 'dumb'

export type Group = 'system' | 'tools' | 'mcp' | 'memory' | 'skills' | 'messages'

export type GroupTokens = { group: Group; tokens: number }

export type MainContext = {
  /** Input tokens of the last response; absent before the first one. */
  tokens?: number
  window: number
  percent?: number
  compactAt?: number
  /** Used tokens by legend group, in drawing order. */
  groups: GroupTokens[]
  /** Tokens the main context spends on Agent calls and their results. */
  subagentTokens: number
}

export type SubagentRow = {
  id: string
  type: string
  description: string
  status: string
  tokens: number
  window?: number
  outputTokens: number
  costUsd?: number
  startTime: number
  /** Model id of its last request, else of its definition. */
  model?: string
  /** Effort of its last request, else its definition's; absent = the session's. */
  effort?: string
  /** The agent that started it; absent = the orchestrator (main loop). */
  parentId?: string
  /** What it is doing now: its latest progress summary, else its task description. */
  label?: string
  /** Tokens its requests processed in all: input, cache and output. */
  totalTokens?: number
}

/** What the last model step of one loop reported. Key `main` = the orchestrator. */
export type LoopStat = {
  model?: string
  effort?: string
  tokens: number
  /** Tokens processed by all its steps since the mod loaded: input, cache and output. */
  total?: number
  /** Output tokens of all its steps since the mod loaded: the work it produced. */
  output?: number
  at: number
}

/** One workflow run: its name and the loop that started it. */
export type WorkflowRun = { runId: string; name: string; parentId?: string; at: number }

/** One agent a workflow script started; the agent list does not name these. */
export type WorkflowAgent = { id: string; runId: string; description: string; parentId?: string; index: number; at: number }

/** A subagent recorded when it started, kept after the engine drops it from its list. */
export type SeenAgent = {
  id: string
  type: string
  description: string
  model?: string
  parentId?: string
  startTime: number
  at: number
}

/** How an agent's run ended; `running` while it has not. */
export type AgentStatus = 'running' | 'completed' | 'failed' | 'stopped'

/** An agent's end, from `agent.report`, or guessed when it left the list without one. */
export type AgentEnd = { status: 'completed' | 'failed' | 'stopped'; text: string; at: number }

/** The agents started while others still ran, from the first spawn after none ran. */
export type Batch = { id: number; startedAt: number; ids: string[] }

/** A finished agent kept for the RECENTES list (this session only). */
export type HistoryRow = {
  id: string
  batchId: number
  type: string
  description: string
  parentId?: string
  /** Model id; absent = inherited from its parent. */
  model?: string
  effort?: string
  status: AgentStatus
  startTime: number
  durationMs?: number
  tokens: number
  window?: number
  /** Tokens processed in all, for the ranking. */
  total?: number
  /** Output tokens it generated. */
  output?: number
  /** Estimated cost, where the engine kept one. */
  costUsd?: number
  /** First ~80 characters of its final report. */
  report?: string
  at: number
}

export type Tracking = {
  seen?: Record<string, SeenAgent>
  ends?: Record<string, AgentEnd>
  /** The batch the live section shows. */
  batch?: Batch
  batchSeq?: number
  /** Finished agents of earlier batches, newest first, at most ~20. */
  history?: HistoryRow[]
  loops: Record<string, LoopStat>
  runs: Record<string, WorkflowRun>
  wfAgents: Record<string, WorkflowAgent>
  /** The person's last prompt, first line: what the orchestrator works on. */
  lastPrompt?: string
}

/** One card of the context tree. */
export type TreeNode = {
  kind: 'main' | 'agent' | 'workflow'
  id: string
  title: string
  /** What it is doing now, drawn larger than the model line. */
  task?: string
  model?: string
  effort?: string
  tokens: number
  window?: number
  isActive: boolean
  /** Drawn as one line and a thin bar (finished, or past the full-card budget). */
  compact?: boolean
  /** Tokens processed in all, for the ranking. */
  total?: number
  /** Output tokens it generated. */
  output?: number
  /** Estimated cost, where the engine keeps one for it. */
  costUsd?: number
  status?: AgentStatus
  durationMs?: number
  report?: string
  /** Seconds left before a finished row leaves the live section (keep setting). */
  countdown?: number
  parentId?: string
  startTime?: number
  children: TreeNode[]
}

/** View toggles of the pane. `tick` only forces a redraw for countdowns. */
export type View = { recentOpen: boolean; tick: number }

/** The RESUMO block: the whole session's agents (live and RECENTES). */
export type Summary = {
  agents: number
  running: number
  /** Sum of each agent's context (its window use). */
  windows: number
  /** Sum of each agent's output tokens. */
  generated: number
  /** Agents at or over the subagent limit. */
  over: number
  /** The subagent limit in tokens. */
  limit: number
  /** The orchestrator's context now. */
  orchestrator: number
}

export type RankRow = { id: string; name: string; model?: string; total: number; costUsd?: number; isActive: boolean }

export type Limit = { kind: string; percentUsed: number; resetsAt?: string }

export type Snapshot = {
  at: number
  main: MainContext | null
  agents: SubagentRow[]
  limits: Limit[]
  costUsd?: number
}

declare module 'claude-code' {
  interface PluginState {
    'context-dashboard': { snapshot: Shaped<Snapshot>; tracking: Shaped<Tracking>; view: Shaped<View> }
  }
}
