import type { AgentStatus, HistoryRow, RankRow, Snapshot, SubagentRow, Summary, Tracking, TreeNode } from '../types'
import { fmtTokens, isOverLimit } from './zones'

const ACTIVE = new Set(['running', 'pending', 'waiting'])
/** A workflow agent counts as running while its last step is this recent. */
const WF_ACTIVE_MS = 60_000
/** A spawned agent not yet in the agent list counts as running this long. */
const JUST_SPAWNED_MS = 15_000
const DEFAULT_WINDOW = 200_000
/** How many running agents get a full card; the others get a compact row. */
const FULL_CARDS = 4
/** How many finished agents RECENTES keeps. */
export const KEEP_HISTORY = 20

/** Context the request was answered over: uncached, cache-read and cache-written input. */
export function contextTokens(u: {
  input_tokens: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}): number {
  return u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
}

/**
 * A workflow agent's window is not reported. Learn it from a loop that runs the
 * same model and does report one (the orchestrator, a listed subagent); else 200K.
 */
function windowFor(model: string | undefined, known: Map<string, number>): number {
  return (model && known.get(model)) || DEFAULT_WINDOW
}

function knownWindows(s: Snapshot, t: Tracking): Map<string, number> {
  const known = new Map<string, number>()
  const mainModel = t.loops.main?.model
  if (mainModel && s.main) known.set(mainModel, s.main.window)
  for (const a of s.agents) if (a.model && a.window && !known.has(a.model)) known.set(a.model, a.window)
  return known
}

/** The status the agent list reports, as one of ours. */
function listStatus(status: string): AgentStatus {
  if (ACTIVE.has(status)) return 'running'
  if (status === 'failed') return 'failed'
  if (status === 'killed' || status === 'stopped' || status === 'cancelled') return 'stopped'
  return 'completed'
}

/**
 * How the agent stands now. `agent.report` wins; else the agent list; else a
 * guess: a workflow agent runs while it steps, and an agent that left the list
 * without a report (teammate, remote, workflow) is taken as done.
 */
export function statusOf(id: string, t: Tracking, live: Map<string, SubagentRow>, now: number): AgentStatus {
  const end = t.ends?.[id]
  if (end) return end.status
  const row = live.get(id)
  if (row) return listStatus(row.status)
  const wf = t.wfAgents[id]
  if (wf) {
    const loop = t.loops[id]
    return (loop ? now - loop.at : now - wf.at) < WF_ACTIVE_MS ? 'running' : 'completed'
  }
  const seen = t.seen?.[id]
  if (seen && now - seen.startTime < JUST_SPAWNED_MS) return 'running'
  return 'completed'
}

/** When the agent ended: its report, else its last model step. */
function endAt(id: string, t: Tracking, start: number): number {
  return t.ends?.[id]?.at ?? t.loops[id]?.at ?? start
}

/** One agent's row for RECENTES, from whatever the mod kept of it. */
export function historyRow(id: string, batchId: number, s: Snapshot, t: Tracking, now: number): HistoryRow {
  const live = new Map(s.agents.map(a => [a.id, a]))
  const a = live.get(id)
  const seen = t.seen?.[id]
  const wf = t.wfAgents[id]
  const loop = t.loops[id]
  // Same clock as the end times ($.clock.now); the agent list's startTime is another clock.
  const start = seen?.startTime ?? wf?.at ?? a?.startTime ?? now
  const status = statusOf(id, t, live, now)
  return {
    id,
    batchId,
    type: a?.type ?? seen?.type ?? (wf ? `agente ${wf.index}` : 'agente'),
    description: a?.label || a?.description || seen?.description || wf?.description || '',
    parentId: a?.parentId ?? seen?.parentId ?? wf?.parentId,
    model: a?.model ?? seen?.model ?? loop?.model,
    effort: a?.effort ?? loop?.effort,
    status,
    startTime: start,
    durationMs: status === 'running' ? undefined : Math.max(0, endAt(id, t, start) - start),
    tokens: a?.tokens || loop?.tokens || 0,
    window: a?.window ?? windowFor(a?.model ?? seen?.model ?? loop?.model, knownWindows(s, t)),
    total: a?.totalTokens || loop?.total,
    output: a?.outputTokens || loop?.output || undefined,
    costUsd: a?.costUsd,
    report: t.ends?.[id]?.text || undefined,
    at: now,
  }
}

/** True while any agent of the current batch still runs. */
export function batchRunning(s: Snapshot, t: Tracking, now: number): boolean {
  const live = new Map(s.agents.map(a => [a.id, a]))
  return (t.batch?.ids ?? []).some(id => statusOf(id, t, live, now) === 'running')
}

/**
 * Adds a spawned agent to the current batch, or, when nothing of that batch
 * runs, moves the batch to the history and starts a new one with it.
 */
/** A spawn this soon after the batch's last start or end still joins it ("parallel" calls can start seconds apart). */
const BATCH_GRACE_MS = 30_000

function lastActivity(t: Tracking): number {
  let last = t.batch?.startedAt ?? 0
  for (const id of t.batch?.ids ?? []) {
    const at = Math.max(t.ends?.[id]?.at ?? 0, t.loops[id]?.at ?? 0, t.seen?.[id]?.startTime ?? 0, t.wfAgents[id]?.at ?? 0)
    if (at > last) last = at
  }
  return last
}

export function joinBatch(t: Tracking, s: Snapshot, agentId: string, now: number): Tracking {
  if (t.batch && (t.batch.ids.includes(agentId) || batchRunning(s, t, now) || now - lastActivity(t) < BATCH_GRACE_MS)) {
    return t.batch.ids.includes(agentId) ? t : { ...t, batch: { ...t.batch, ids: [...t.batch.ids, agentId] } }
  }
  const old = t.batch
  const archived = old ? old.ids.map(id => historyRow(id, old.id, s, t, now)).reverse() : []
  const id = (t.batchSeq ?? 0) + 1
  return {
    ...t,
    batchSeq: id,
    batch: { id, startedAt: now, ids: [agentId] },
    history: [...archived, ...(t.history ?? [])].slice(0, KEEP_HISTORY),
  }
}

export type Built = {
  root: TreeNode
  /** Finished agents for RECENTES, newest batch first; includes rows the keep setting moved out. */
  recent: HistoryRow[]
}

/**
 * The orchestrator and the current batch: its subagents (nested by who started
 * whom) and each workflow run as a group holding its agents. `keepMs` > 0 moves
 * a finished row out of the live section that long after it ended.
 */
export function buildTree(s: Snapshot, t: Tracking, now: number, keepMs = 0): Built | null {
  const main = s.main
  if (!main || main.tokens === undefined) return null
  const mainLoop = t.loops.main
  const known = knownWindows(s, t)
  const root: TreeNode = {
    kind: 'main',
    id: 'main',
    title: 'orquestrador',
    task: t.lastPrompt,
    total: mainLoop?.total,
    output: mainLoop?.output,
    costUsd:
      s.costUsd !== undefined
        ? Math.max(0, s.costUsd - s.agents.reduce((n, a) => n + (a.costUsd ?? 0), 0))
        : undefined,
    model: mainLoop?.model,
    effort: mainLoop?.effort,
    tokens: main.tokens,
    window: main.window,
    isActive: true,
    status: 'running',
    children: [],
  }
  const byId = new Map<string, TreeNode>([['main', root]])
  const parentOf = new Map<string, string | undefined>()
  const live = new Map(s.agents.map(a => [a.id, a]))
  const inBatch = new Set(t.batch?.ids ?? [])
  const archived = new Set((t.history ?? []).map(h => h.id))
  const expired: HistoryRow[] = []

  // Agents of the current batch, plus running listed agents the mod never saw start.
  const ids = new Set<string>()
  for (const id of inBatch) if (!t.wfAgents[id]) ids.add(id)
  for (const a of s.agents) if (!archived.has(a.id) && !t.wfAgents[a.id] && ACTIVE.has(a.status)) ids.add(a.id)

  const agentNode = (id: string): TreeNode | null => {
    const h = historyRow(id, t.batch?.id ?? 0, s, t, now)
    const isRunning = h.status === 'running'
    let countdown: number | undefined
    if (!isRunning && keepMs > 0 && inBatch.has(id)) {
      const left = endAt(id, t, h.startTime) + keepMs - now
      if (left <= 0) {
        expired.push(h)
        return null
      }
      countdown = Math.ceil(left / 1000)
    }
    return {
      kind: 'agent',
      id,
      title: h.type,
      task: h.description || undefined,
      total: h.total,
      output: h.output,
      costUsd: h.costUsd,
      model: h.model,
      effort: h.effort,
      tokens: h.tokens,
      window: h.window,
      isActive: isRunning,
      status: h.status,
      durationMs: isRunning ? Math.max(0, now - h.startTime) : h.durationMs,
      report: h.report,
      countdown,
      parentId: h.parentId,
      startTime: h.startTime,
      children: [],
    }
  }

  const nodes = [...ids].map(agentNode).filter((n): n is TreeNode => n !== null)
  for (const n of nodes.sort((x, y) => (x.startTime ?? 0) - (y.startTime ?? 0))) {
    byId.set(n.id, n)
    parentOf.set(n.id, n.parentId)
  }

  // Workflow agents of this batch, grouped by their run.
  const wfAgents = Object.values(t.wfAgents)
    .filter(w => inBatch.has(w.id))
    .sort((x, y) => x.index - y.index || x.at - y.at)
  for (const w of wfAgents) {
    const n = agentNode(w.id)
    if (!n) continue
    n.title = `agente ${w.index}`
    n.window = windowFor(n.model, known)
    byId.set(w.id, n)
    const parentIsWfAgent = w.parentId !== undefined && t.wfAgents[w.parentId]?.runId === w.runId
    parentOf.set(w.id, parentIsWfAgent ? w.parentId : `wf:${w.runId}`)
    if (!byId.has(`wf:${w.runId}`)) {
      const run = t.runs[w.runId]
      byId.set(`wf:${w.runId}`, { kind: 'workflow', id: `wf:${w.runId}`, title: run?.name ?? 'workflow', tokens: 0, isActive: false, children: [] })
      parentOf.set(`wf:${w.runId}`, run?.parentId ?? w.parentId)
    }
  }
  // A run started in this batch whose agents have not spawned yet.
  for (const r of Object.values(t.runs)) {
    if (!t.batch || r.at < t.batch.startedAt || byId.has(`wf:${r.runId}`)) continue
    byId.set(`wf:${r.runId}`, { kind: 'workflow', id: `wf:${r.runId}`, title: r.name, tokens: 0, isActive: false, children: [] })
    parentOf.set(`wf:${r.runId}`, r.parentId)
  }

  for (const [id, node] of byId) {
    if (id === 'main') continue
    const parentId = parentOf.get(id)
    const parent = (parentId && parentId !== id && byId.get(parentId)) || root
    parent.children.push(node)
  }

  // A workflow group is active while any agent in it is.
  const markActive = (n: TreeNode): boolean => {
    const childActive = n.children.map(markActive).some(Boolean)
    if (n.kind === 'workflow') n.isActive = childActive
    return n.isActive || childActive
  }
  markActive(root)

  // Full cards for the orchestrator and the first running agents; the rest compact.
  let fullLeft = FULL_CARDS
  for (const { node } of flatten(root)) {
    if (node.kind !== 'agent') continue
    if (node.isActive && fullLeft > 0) fullLeft--
    else node.compact = true
  }

  const recent = [...expired.reverse(), ...(t.history ?? [])].slice(0, KEEP_HISTORY)
  return { root, recent }
}

/** Counts of the live section's agents by status. */
export function statusCounts(root: TreeNode): Record<AgentStatus, number> {
  const c: Record<AgentStatus, number> = { running: 0, completed: 0, failed: 0, stopped: 0 }
  for (const { node } of flatten(root)) if (node.kind === 'agent') c[node.status ?? 'completed']++
  return c
}

/** "1 rodando · 2 concluídos", leaving out the zero ones (running always shown). */
export function countsLine(c: Record<AgentStatus, number>): string {
  const parts = [`${c.running} rodando`]
  if (c.completed) parts.push(`${c.completed} ${c.completed === 1 ? 'concluído' : 'concluídos'}`)
  if (c.failed) parts.push(`${c.failed} ${c.failed === 1 ? 'falhou' : 'falharam'}`)
  if (c.stopped) parts.push(`${c.stopped} ${c.stopped === 1 ? 'parado' : 'parados'}`)
  return parts.join(' · ')
}

/**
 * The RESUMO numbers: every agent of the session (the live tree plus RECENTES),
 * their summed context and output, and how many reached the subagent limit.
 */
export function summaryOf(root: TreeNode, recent: HistoryRow[], limit: number): Summary {
  const seen = new Set<string>()
  const sum: Summary = { agents: 0, running: 0, windows: 0, generated: 0, over: 0, limit, orchestrator: root.tokens }
  const add = (id: string, tokens: number, output: number | undefined, isRunning: boolean) => {
    if (seen.has(id)) return
    seen.add(id)
    sum.agents++
    if (isRunning) sum.running++
    sum.windows += tokens
    sum.generated += output ?? 0
    if (isOverLimit(tokens, limit)) sum.over++
  }
  for (const { node: n } of flatten(root)) if (n.kind === 'agent') add(n.id, n.tokens, n.output, n.status === 'running')
  for (const h of recent) add(h.id, h.tokens, h.output, false)
  return sum
}

/** "12 agentes · 1.4M tokens · orquestrador 386K". */
export function summaryHeadline(s: Summary): string {
  return `${s.agents} ${s.agents === 1 ? 'agente' : 'agentes'} · ${fmtTokens(s.windows)} tokens · orquestrador ${fmtTokens(s.orchestrator)}`
}

/** The five RESUMO tiles: value and label. */
export function summaryTiles(s: Summary): { value: string; label: string; alarm?: boolean }[] {
  return [
    { value: String(s.agents), label: s.agents === 1 ? 'agente' : 'agentes' },
    { value: String(s.running), label: 'rodando' },
    { value: fmtTokens(s.windows), label: 'Σ janelas' },
    { value: fmtTokens(s.generated), label: 'Σ gerados' },
    { value: String(s.over), label: `passaram de ${fmtTokens(s.limit)}`, alarm: s.over > 0 },
  ]
}

/** RECENTES rows grouped by batch, newest batch first, children under their parent. */
export function recentGroups(rows: HistoryRow[]): { batchId: number; rows: { row: HistoryRow; depth: number }[] }[] {
  const groups: { batchId: number; rows: HistoryRow[] }[] = []
  for (const r of rows) {
    const g = groups.find(x => x.batchId === r.batchId)
    if (g) g.rows.push(r)
    else groups.push({ batchId: r.batchId, rows: [r] })
  }
  return groups.map(g => {
    const ids = new Set(g.rows.map(r => r.id))
    const out: { row: HistoryRow; depth: number }[] = []
    const walk = (parent: string | undefined, depth: number) => {
      for (const r of g.rows
        .filter(r => (parent === undefined ? !r.parentId || !ids.has(r.parentId) : r.parentId === parent))
        .sort((a, b) => a.startTime - b.startTime)) {
        out.push({ row: r, depth })
        walk(r.id, depth + 1)
      }
    }
    walk(undefined, 0)
    return { batchId: g.batchId, rows: out }
  })
}

/**
 * Every loop of the session by tokens processed, the most first: the live
 * tree plus the agents in RECENTES. Each number is that loop's own requests,
 * so a parent's total never holds its children's.
 */
export function rankAll(root: TreeNode, recent: HistoryRow[] = []): RankRow[] {
  const inTree = new Set<string>()
  const rows: RankRow[] = []
  for (const { node: n } of flatten(root)) {
    if (n.kind === 'workflow') continue
    inTree.add(n.id)
    if ((n.total ?? 0) <= 0) continue
    rows.push({
      id: n.id,
      name: n.kind === 'main' ? 'orquestrador' : n.task ? `${n.title} · ${n.task}` : n.title,
      model: n.model,
      total: n.total ?? 0,
      costUsd: n.costUsd,
      isActive: n.isActive,
    })
  }
  for (const h of recent) {
    if (inTree.has(h.id) || (h.total ?? 0) <= 0) continue
    rows.push({
      id: h.id,
      name: h.description ? `${h.type} · ${h.description}` : h.type,
      model: h.model,
      total: h.total ?? 0,
      costUsd: h.costUsd,
      isActive: false,
    })
  }
  return rows.sort((a, b) => b.total - a.total)
}

/** Walks the tree depth-first with each node's depth. */
export function flatten(root: TreeNode): { node: TreeNode; depth: number; isLast: boolean; trail: boolean[] }[] {
  const out: { node: TreeNode; depth: number; isLast: boolean; trail: boolean[] }[] = []
  const walk = (n: TreeNode, depth: number, isLast: boolean, trail: boolean[]) => {
    out.push({ node: n, depth, isLast, trail })
    n.children.forEach((c, i) => walk(c, depth + 1, i === n.children.length - 1, [...trail, !isLast]))
  }
  walk(root, 0, true, [])
  return out
}

/** Marks and colors for each status. */
export const STATUS_MARK: Record<AgentStatus, string> = { running: '●', completed: '✓', failed: '✗', stopped: '■' }
export const STATUS_HEX: Record<Exclude<AgentStatus, 'running'>, string> = {
  completed: '#22C55E',
  failed: '#EF4444',
  stopped: '#8B8FA3',
}

/** 850 ms → "0,9s"; 75 s → "1m15s". */
export function fmtDuration(ms: number | undefined): string {
  if (ms === undefined) return ''
  const s = ms / 1000
  if (s < 10) return `${s.toFixed(1).replace('.', ',')}s`
  if (s < 60) return `${Math.round(s)}s`
  const m = Math.floor(s / 60)
  return `${m}m${String(Math.round(s % 60)).padStart(2, '0')}s`
}
