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
}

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
    'context-dashboard': { snapshot: Shaped<Snapshot> }
  }
}
