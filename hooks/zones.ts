import type { Group, GroupTokens, Zone } from '../types'

// Quality over context is a curve: little context = not warmed up yet,
// best near 400K (the sweet spot), still fine up to 450K, worse after that.
// Numbers are for a 1M window and scale down for smaller windows.
// Change them to tune the dashboard.
export const RULES = {
  referenceWindow: 1_000_000,
  goodFrom: 200_000,
  sweetFrom: 360_000,
  sweetTo: 420_000,
  stretchTo: 450_000,
  /** The peak of the curve, marked on subagent bars. */
  peak: 400_000,
} as const

function scaled(tokens: number, window: number): number {
  return Math.round((tokens * Math.min(window, RULES.referenceWindow)) / RULES.referenceWindow)
}

export type Marks = { goodFrom: number; sweetFrom: number; sweetTo: number; stretchTo: number; peak: number }

/** The zone limits in tokens for a window. */
export function marksFor(window: number): Marks {
  return {
    goodFrom: scaled(RULES.goodFrom, window),
    sweetFrom: scaled(RULES.sweetFrom, window),
    sweetTo: scaled(RULES.sweetTo, window),
    stretchTo: scaled(RULES.stretchTo, window),
    peak: scaled(RULES.peak, window),
  }
}

export function zoneOf(tokens: number | undefined, window: number | undefined): Zone {
  if (tokens === undefined || !window) return 'warming'
  const m = marksFor(window)
  if (tokens >= m.stretchTo) return 'dumb'
  if (tokens >= m.sweetTo) return 'stretch'
  if (tokens >= m.sweetFrom) return 'sweet'
  if (tokens >= m.goodFrom) return 'good'
  return 'warming'
}

// Subagents follow another rule: less context is better. Green below the
// limit (setting `limiteSubagente`, default 300K), amber from 80% of it,
// red at or over it. No "Aquecendo": a small subagent is the goal.
export const AGENT_RULES = {
  defaultLimit: 300_000,
  /** Share of the limit where amber starts. */
  nearShare: 0.8,
} as const

/** The subagent limit in tokens from the setting (thousands of tokens). */
export function agentLimitFrom(setting: unknown): number {
  const k = Number(setting)
  return Number.isFinite(k) && k > 0 ? Math.round(k * 1000) : AGENT_RULES.defaultLimit
}

export function agentZone(tokens: number | undefined, limit: number): Zone {
  if (tokens === undefined) return 'good'
  if (tokens >= limit) return 'dumb'
  if (tokens >= limit * AGENT_RULES.nearShare) return 'stretch'
  return 'good'
}

export function isOverLimit(tokens: number | undefined, limit: number): boolean {
  return (tokens ?? 0) >= limit
}

/** The zone of a tree row: the orchestrator's curve, or the subagent rule. */
export function nodeZone(kind: string, tokens: number, window: number, limit: number): Zone {
  return kind === 'main' ? zoneOf(tokens, window) : agentZone(tokens, limit)
}

/** One short line on where the context stands on the curve. */
export function whereLine(tokens: number, window: number): string {
  const m = marksFor(window)
  if (tokens < m.sweetFrom)
    return `${fmtTokens(m.sweetFrom - tokens)} até o ponto ideal (${fmtTokens(m.sweetFrom)}–${fmtTokens(m.sweetTo)})`
  if (tokens < m.sweetTo) return `No ponto ideal · faltam ${fmtTokens(m.stretchTo - tokens)} até ${fmtTokens(m.stretchTo)}`
  if (tokens < m.stretchTo) return `Passou do pico · faltam ${fmtTokens(m.stretchTo - tokens)} · planeje um /compact`
  return `${fmtTokens(tokens - m.stretchTo)} além de ${fmtTokens(m.stretchTo)} · /compact ou nova sessão`
}

/** `claude-opus-5-5` → `Opus 5.5`; another id as it is. */
export function modelLabel(id: string | undefined): string {
  if (!id) return 'herdado'
  const m = /claude-([a-z]+)-(\d+)(?:-(\d{1,2})(?!\d))?(?:-\d{6,})?/.exec(id)
  if (!m || !m[1] || !m[2]) return id
  const name = m[1].charAt(0).toUpperCase() + m[1].slice(1)
  return m[3] ? `${name} ${m[2]}.${m[3]}` : `${name} ${m[2]}`
}

const EFFORT_PT: Record<string, string> = { low: 'baixo', medium: 'médio', high: 'alto', xhigh: 'extra alto', max: 'máximo' }

export function effortLabel(effort: string | undefined): string {
  if (!effort) return 'da sessão'
  return EFFORT_PT[effort] ?? effort
}

export function percentOf(tokens: number, window: number | undefined): number | undefined {
  if (!window) return undefined
  return Math.round((tokens / window) * 100)
}

export const ZONE: Record<Zone, { label: string; color: string }> = {
  warming: { label: 'AQUECENDO', color: 'suggestion' },
  good: { label: 'BOM', color: 'success' },
  sweet: { label: 'PONTO IDEAL', color: 'success' },
  stretch: { label: 'NO LIMITE', color: 'warning' },
  dumb: { label: 'ZONA RUIM', color: 'error' },
}

export const GROUPS: Record<Group, { label: string; color: string }> = {
  system: { label: 'Sistema', color: 'subtle' },
  tools: { label: 'Ferramentas', color: 'suggestion' },
  mcp: { label: 'MCP', color: 'merged' },
  memory: { label: 'Memória', color: 'warning' },
  skills: { label: 'Skills', color: 'ide' },
  messages: { label: 'Mensagens', color: 'claude' },
}

const GROUP_ORDER: Group[] = ['system', 'tools', 'mcp', 'memory', 'skills', 'messages']

/** Which legend group a /context category belongs to; undefined = not drawn. */
export function groupOf(id: string | undefined, name: string): Group | undefined {
  switch (id) {
    case 'system_prompt':
      return 'system'
    case 'system_tools':
      return 'tools'
    case 'mcp_tools':
    case 'mcp_instructions':
      return 'mcp'
    case 'memory_files':
      return 'memory'
    case 'skills':
    case 'custom_agents':
      return 'skills'
    case 'messages':
      return 'messages'
    case undefined:
      return /message/i.test(name) ? 'messages' : 'system'
    default:
      return undefined
  }
}

export function sumGroups(
  rows: readonly { id?: string; name: string; tokens: number; kind: string }[],
): GroupTokens[] {
  const totals = new Map<Group, number>()
  for (const row of rows) {
    if (row.kind !== 'used') continue
    const group = groupOf(row.id, row.name)
    if (!group) continue
    totals.set(group, (totals.get(group) ?? 0) + row.tokens)
  }
  return GROUP_ORDER.filter(g => (totals.get(g) ?? 0) > 0).map(g => ({ group: g, tokens: totals.get(g) ?? 0 }))
}

export type Cell = { kind: 'used'; group: Group } | { kind: 'free'; band: 'normal' | 'sweet' | 'past' }

/**
 * A 10 by 10 matrix, one cell per 1% of the window: used cells by group
 * (largest remainder, scaled to `tokens`), then free cells, marked inside
 * the sweet spot and past the stretch limit.
 */
export function buildMatrix(groups: readonly GroupTokens[], tokens: number, window: number, size = 100): Cell[] {
  const cellTokens = window / size
  const usedCells = Math.min(size, Math.round(tokens / cellTokens))
  const sum = groups.reduce((n, g) => n + g.tokens, 0)
  const cells: Cell[] = []
  if (sum > 0 && usedCells > 0) {
    const shares = groups.map(g => (g.tokens / sum) * usedCells)
    const counts = shares.map(Math.floor)
    let left = usedCells - counts.reduce((n, c) => n + c, 0)
    const order = shares.map((s, i) => ({ i, r: s - Math.floor(s) })).sort((a, b) => b.r - a.r)
    for (const { i } of order) {
      if (left <= 0) break
      counts[i] = (counts[i] ?? 0) + 1
      left--
    }
    groups.forEach((g, i) => {
      for (let k = 0; k < (counts[i] ?? 0); k++) cells.push({ kind: 'used', group: g.group })
    })
  }
  const m = marksFor(window)
  const sweetStart = Math.floor(m.sweetFrom / cellTokens)
  const sweetEnd = Math.ceil(m.sweetTo / cellTokens)
  const pastStart = Math.ceil(m.stretchTo / cellTokens)
  while (cells.length < size) {
    const i = cells.length
    cells.push({ kind: 'free', band: i >= pastStart ? 'past' : i >= sweetStart && i < sweetEnd ? 'sweet' : 'normal' })
  }
  return cells
}

export function fmtTokens(n: number | undefined): string {
  if (n === undefined) return '?'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}K`
  return String(n)
}

/** Tokens the main context spends on the Agent tool: its calls and results. */
export function agentToolTokens(
  byTool: readonly { name: string; callTokens: number; resultTokens: number }[],
): number {
  return byTool
    .filter(t => t.name === 'Agent' || t.name === 'Task')
    .reduce((sum, t) => sum + t.callTokens + t.resultTokens, 0)
}

export function limitName(kind: string): string {
  if (kind === 'five_hour') return '5h'
  if (kind === 'seven_day') return '7d'
  return kind.replace(/_/g, ' ')
}

/** A text bar such as ▰▰▱▱▱ for a percent. */
export function bar(percent: number, width = 5): string {
  const full = Math.max(0, Math.min(width, Math.round((percent / 100) * width)))
  return '▰'.repeat(full) + '▱'.repeat(width - full)
}

export function shorten(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, Math.max(1, max - 1))}…` : one
}
