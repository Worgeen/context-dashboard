import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { GroupTokens, MainContext, Snapshot, SubagentRow, Tracking, View } from '../types'
import { GROUP_HEX, ZONE_HEX, ZONE_LABEL, panelSvg, recentSvg, where } from './svg'
import {
  STATUS_HEX,
  STATUS_MARK,
  buildTree,
  contextTokens,
  countsLine,
  flatten,
  fmtDuration,
  joinBatch,
  rankAll,
  recentGroups,
  statusCounts,
  summaryHeadline,
  summaryOf,
  summaryTiles,
} from './tree'
import { LIMIT_STOPS, RANK_STOPS, agentStops, curveStops, fit, gauge, scaleLine, stacked } from './tui'
import type { Run } from './tui'
import {
  GROUPS,
  ZONE,
  agentLimitFrom,
  agentToolTokens,
  effortLabel,
  fmtTokens,
  isOverLimit,
  limitName,
  marksFor,
  modelLabel,
  nodeZone,
  percentOf,
  sumGroups,
  zoneOf,
} from './zones'

const PANE = 'context-dashboard'
const TITLE = 'Contexto'
const AGENT_TICK_MS = 5000
const KEEP_RUNS = 20
const KEEP_WF_AGENTS = 60

const EMPTY: Snapshot = { at: 0, main: null, agents: [], limits: [] }
// Change a tag when its value's fields change: it drops what an older version stored.
const snapshot = atom({ plugin: 'context-dashboard', key: 'snapshot' } as const, EMPTY, {
  shape: 'snapshot-7',
})
const EMPTY_TRACKING: Tracking = { loops: {}, runs: {}, wfAgents: {} }
const tracking = atom({ plugin: 'context-dashboard', key: 'tracking' } as const, EMPTY_TRACKING, {
  shape: 'tracking-6',
})
const view = atom({ plugin: 'context-dashboard', key: 'view' } as const, { recentOpen: false, tick: 0 } as View, {
  shape: 'view-1',
})

type Usage = Awaited<ReturnType<EngineInterface['session']['usage']>>

async function readMain($: EngineInterface): Promise<{ main: MainContext; usage: Usage }> {
  let usage: Usage
  try {
    usage = await $.session.usage({ breakdown: 'summary' })
  } catch {
    usage = await $.session.usage()
  }
  const context = usage.context
  const breakdown = context.breakdown
  const main: MainContext = {
    tokens: context.tokens,
    window: context.window,
    percent: context.percent,
    compactAt: breakdown?.autoCompactThreshold,
    groups: sumGroups(breakdown?.categories ?? []),
    subagentTokens: agentToolTokens(breakdown?.messageBreakdown?.toolCallsByType ?? []),
  }
  return { main, usage }
}

async function readAgents($: EngineInterface): Promise<SubagentRow[]> {
  const list = await $.agent.list()
  return list
    .filter(agent => agent.kind === 'local_agent')
    .sort((a, b) => b.startTime - a.startTime)
    .slice(0, 20)
    .map(agent => ({
      id: agent.id,
      type: agent.type,
      description: agent.description,
      status: agent.status,
      tokens: agent.tokenCount,
      window: agent.contextWindowSize,
      outputTokens: (agent.usage ?? []).reduce((n, u) => n + u.output_tokens, 0),
      costUsd: agent.cost?.usd,
      startTime: agent.startTime,
      model: agent.lastRequest?.model ?? agent.model,
      effort:
        agent.lastRequest?.effort !== undefined
          ? String(agent.lastRequest.effort)
          : agent.effort !== undefined
            ? String(agent.effort)
            : undefined,
      parentId: agent.parentId,
      label: agent.label,
      totalTokens: (agent.usage ?? []).reduce(
        (n, u) => n + u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens + u.output_tokens,
        0,
      ),
    }))
}

function showStatus($: EngineInterface, main: MainContext | null): void {
  if (!main || main.tokens === undefined) return
  const zone = zoneOf(main.tokens, main.window)
  $.ui.status(`ctx ${fmtTokens(main.tokens)} · ${ZONE[zone].label.toLowerCase()}`)
}

async function refreshAll($: EngineInterface): Promise<void> {
  const [{ main, usage }, agents] = await Promise.all([readMain($), readAgents($)])
  const at = await $.clock.now()
  await update($, snapshot, () => ({
    at,
    main,
    agents,
    limits: usage.rateLimits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })),
    costUsd: usage.cost?.usd,
  }))
  showStatus($, main)
}

async function refreshAgents($: EngineInterface): Promise<void> {
  const agents = await readAgents($)
  const prev = await read($, snapshot)
  const isSame =
    agents.length === prev.agents.length &&
    agents.every(
      (a, i) => a.id === prev.agents[i]?.id && a.tokens === prev.agents[i]?.tokens && a.status === prev.agents[i]?.status,
    )
  if (isSame) return
  const at = await $.clock.now()
  await update($, snapshot, s => ({ ...s, at, agents }))
}

/** Packs RESUMO tiles ("6 agentes", "2 passaram de 300K"…) into lines of at most `width` cells. */
function tileLines<T extends { value: string; label: string }>(tiles: T[], width: number): T[][] {
  const lines: T[][] = []
  let used = 0
  for (const t of tiles) {
    const w = t.value.length + 1 + t.label.length + 2
    const last = lines[lines.length - 1]
    if (last && used + w <= width + 2) {
      last.push(t)
      used += w
    } else {
      lines.push([t])
      used = w
    }
  }
  return lines
}

/** Keeps the newest `keep` entries of a record by their `at`. */
function newest<T extends { at: number }>(rec: Record<string, T>, keep: number): Record<string, T> {
  const entries = Object.entries(rec)
  if (entries.length <= keep) return rec
  return Object.fromEntries(entries.sort((a, b) => b[1].at - a[1].at).slice(0, keep))
}

type Spawned = {
  agentId: string
  type: string
  description: string
  model?: string
  parentId?: string
  workflow?: { runId: string; agentIndex: number }
}

async function recordSpawn($: EngineInterface, x: Spawned): Promise<void> {
  const at = await $.clock.now()
  const agents = await readAgents($).catch(() => undefined)
  const s = await read($, snapshot)
  const wf = x.workflow
  await update($, tracking, t => {
    const t1: Tracking = {
      ...t,
      seen: wf
        ? t.seen
        : newest(
            { ...(t.seen ?? {}), [x.agentId]: { id: x.agentId, type: x.type, description: x.description, model: x.model, parentId: x.parentId, startTime: at, at } },
            KEEP_WF_AGENTS,
          ),
      wfAgents: wf
        ? newest(
            { ...t.wfAgents, [x.agentId]: { id: x.agentId, runId: wf.runId, description: x.description, parentId: x.parentId, index: wf.agentIndex, at } },
            KEEP_WF_AGENTS,
          )
        : t.wfAgents,
    }
    return joinBatch(t1, agents ? { ...s, agents } : s, x.agentId, at)
  })
}

async function recordReport(
  $: EngineInterface,
  agentId: string,
  status: 'completed' | 'failed' | 'stopped',
  report: string,
  keepMs: number,
): Promise<void> {
  const at = await $.clock.now()
  const text = report.replace(/\s+/g, ' ').trim().slice(0, 80)
  await update($, tracking, t => ({
    ...t,
    ends: newest({ ...(t.ends ?? {}), [agentId]: { status, text, at } }, KEEP_WF_AGENTS),
  }))
  startCountdown($, keepMs)
}

let countdown: Timer | undefined

/** Redraws each second while a finished row counts down; stops when none does. */
function startCountdown($: EngineInterface, keepMs: number): void {
  if (keepMs <= 0 || countdown) return
  countdown = $.clock.every(1000, () => {
    void tickCountdown($, keepMs).catch(() => undefined)
  })
}

async function tickCountdown($: EngineInterface, keepMs: number): Promise<void> {
  const s = await read($, snapshot)
  const t = await read($, tracking)
  const now = await $.clock.now()
  const built = buildTree(s, t, now, keepMs)
  const counting = built ? flatten(built.root).some(r => r.node.countdown !== undefined) : false
  if (!counting) {
    countdown?.cancel()
    countdown = undefined
  }
  await update($, view, v => ({ ...v, tick: v.tick + 1 }))
}

export const register: Register = (on, options) => {
  // Optional: keep a finished row this many seconds, then move it to RECENTES.
  const keepSeconds = Math.max(0, Number(options.keepSeconds ?? 0) || 0)
  const keepMs = keepSeconds * 1000
  // Subagent limit in thousands of tokens (default 300): red at or over it.
  const limit = agentLimitFrom(options.limiteSubagente)

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'context-dashboard',
      description: 'Abre o painel de contexto (zonas, subagentes, workflows, limites)',
    })
    void $.ui.open({ id: PANE, title: TITLE })
    void refreshAll($).catch(() => undefined)
    $.clock.every(AGENT_TICK_MS, () => {
      void refreshAgents($).catch(() => undefined)
    })
    return next(e)
  })

  on('command.run', { command: 'context-dashboard' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    await refreshAll($)
    return { text: 'Painel de contexto aberto.' }
  })

  // After each main-thread turn the engine measures the session again.
  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    await refreshAll($).catch(() => undefined)
    return result
  })

  // The orchestrator's task: the person's last prompt, first line.
  on('prompt.submit', async ($, e, next) => {
    const first = e.text.split(/\r?\n/).find(line => line.trim().length > 0)?.trim()
    // Skip commands and engine notices sent as prompts (<task-notification>, <system-reminder>…).
    if (first && !e.isMeta && !first.startsWith('/') && !first.startsWith('<')) {
      void update($, tracking, t => ({ ...t, lastPrompt: first.slice(0, 160) })).catch(() => undefined)
    }
    return next(e)
  })

  // Every model step of every loop (orchestrator, subagents, workflow agents):
  // its model, effort and the context it was answered over.
  on('turn.step', async function* ($, e, next) {
    const r = yield* next(e)
    const usage = r?.usage
    if (usage) {
      const key = e.agentId ?? 'main'
      const at = await $.clock.now()
      const tokens = contextTokens(usage)
      void update($, tracking, t => ({
        ...t,
        loops: {
          ...t.loops,
          [key]: {
            model: e.model,
            effort: e.effort !== undefined ? String(e.effort) : undefined,
            tokens,
            total: (t.loops[key]?.total ?? 0) + tokens + usage.output_tokens,
            output: (t.loops[key]?.output ?? 0) + usage.output_tokens,
            at,
          },
        },
      })).catch(() => undefined)
    }
    return r
  })

  // Record every agent when it starts: workflow agents are not in the agent
  // list, and a short subagent can leave the list before the next poll.
  // Record every agent when it starts (workflow agents are not in the agent
  // list, and a short subagent can leave it before the next poll), then batch it.
  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    const agentId = (r as { agentId?: string }).agentId
    if (agentId) {
      void recordSpawn($, {
        agentId,
        type: e.subagentType,
        description: e.description,
        model: (r as { model?: string }).model ?? e.model,
        parentId: e.parentAgentId,
        workflow: e.workflow,
      }).catch(() => undefined)
    }
    return r
  })

  // How each agent ended, and the start of its report. Watch only: the report passes on unchanged.
  on('agent.report', ($, e, next) => {
    void recordReport($, e.agentId, e.status, e.text, keepMs).catch(() => undefined)
    return next(e)
  })

  // The Workflow tool answers the run's id and the script's name.
  on('tool.call', { tool: 'Workflow' }, async ($, e, next) => {
    const r = await next(e)
    const result = (r as { result?: unknown }).result as { runId?: string; workflowName?: string } | undefined
    const runId = result?.runId
    if (runId) {
      const at = await $.clock.now()
      const run = { runId, name: result?.workflowName ?? 'workflow', parentId: e.agentId, at }
      void update($, tracking, t => ({ ...t, runs: newest({ ...t.runs, [runId]: run }, KEEP_RUNS) })).catch(
        () => undefined,
      )
    }
    return r
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const s = await read($, snapshot)
    const t = await read($, tracking)
    const now = await $.clock.now()
    const v = await read($, view)
    const built = buildTree(s, t, now, keepMs)
    const tree = built?.root ?? null
    const recent = built?.recent ?? []
    const ranking = tree ? rankAll(tree, recent) : []
    const summary = tree ? summaryOf(tree, recent, limit) : null
    const toggleRecent = () => update($, view, x => ({ ...x, recentOpen: !x.recentOpen }))
    const recentLabel = `${v.recentOpen ? '▾' : '▸'} RECENTES · ${recent.length}`
    const columns = e.props.bodyColumns ?? e.viewport?.columns ?? 44

    // The desktop app draws SVG: one crisp panel with rounded gradient bars.
    if (e.surface === 'desktop') {
      const { Svg, Box, Button } = $.ui.resolve(e)
      const width = Math.max(280, Math.min(560, Math.round(columns * 7.6)))
      const panel = panelSvg(s, width, tree, ranking, limit, summary)
      const list = v.recentOpen && recent.length > 0 ? recentSvg(recent, width, limit) : null
      return (
        <Box flexDirection="column">
          <Svg source={panel.source} alt={panel.alt} width={width} height={panel.height} />
          {recent.length > 0 && <Button key="recentes" label={recentLabel} hotkey="r" plain onPress={toggleRecent} />}
          {list && <Svg source={list.source} alt={list.alt} width={width} height={list.height} />}
        </Box>
      )
    }

    // Terminal and other surfaces: the same panel, drawn with colored line bars.
    const { Box, Text, Button } = $.ui.resolve(e)
    const main = s.main
    if (!main || main.tokens === undefined) return <Text dimColor>Aguardando a próxima resposta do Claude…</Text>

    const W = Math.max(28, Math.min(64, columns - 1))
    const tokens = main.tokens
    const window = main.window
    const zone = zoneOf(tokens, window)
    const marks = marksFor(window)
    const bar = (runs: Run[]) => (
      <Box flexDirection="row">
        {runs.map(r => (
          <Text color={r.color}>{r.text}</Text>
        ))}
      </Box>
    )
    const label = (text: string) => (
      <Text dimColor bold>
        {text}
      </Text>
    )

    const used = main.groups.reduce((n, g) => n + g.tokens, 0)
    const half = Math.floor(W / 2)
    const legendRows: GroupTokens[][] = []
    for (let i = 0; i < main.groups.length; i += 2) legendRows.push(main.groups.slice(i, i + 2))
    const legendItem = (g: GroupTokens, isLeft: boolean) => {
      const cell = isLeft ? half - 2 : W - half
      const value = fmtTokens(g.tokens)
      return (
        <Box flexDirection="row" marginRight={isLeft ? 2 : 0}>
          <Text color={GROUP_HEX[g.group]}>● </Text>
          <Text dimColor>{fit(GROUPS[g.group].label, Math.max(4, cell - value.length - 3))}</Text>
          <Text> {value}</Text>
        </Box>
      )
    }

    const header = `${fmtTokens(tokens)} / ${fmtTokens(window)}`
    const pill = `● ${ZONE_LABEL[zone]}`
    const rows = tree && tree.children.length > 0 ? flatten(tree) : []
    const rankTotal = ranking.reduce((n, r) => n + r.total, 0)
    const rankMax = ranking[0]?.total ?? 1
    const counts = tree ? countsLine(statusCounts(tree)) : ''
    // The mark before a row: zone color while running, then ✓ ✗ ■.
    const markOf = (node: { kind: string; status?: keyof typeof STATUS_MARK; tokens: number; window?: number }) => {
      const st = node.status ?? 'running'
      const color = ZONE_HEX[nodeZone(node.kind, node.tokens, node.window ?? 200_000, limit)]
      if (node.kind === 'main') return { text: '◆', color }
      if (st === 'running') return { text: STATUS_MARK.running, color }
      return { text: STATUS_MARK[st], color: STATUS_HEX[st] }
    }
    // A row's bar: the orchestrator's curve with the 400K peak, or the subagent rule with the limit mark.
    const rowBar = (kind: string, tokens: number, win: number, width: number) =>
      kind === 'main'
        ? gauge(tokens / win, width, { stops: curveStops(win), mark: marksFor(win).peak / win })
        : gauge(tokens / win, width, { stops: agentStops(win, limit), mark: limit <= win ? limit / win : undefined })
    const RED = '#EF4444'
    const out = (n?: number) => (n ? ` ↑${fmtTokens(n)}` : '')
    const recentRows = recentGroups(recent)

    return (
      <Box flexDirection="column">
        <Box flexDirection="row">
          <Text bold>{fmtTokens(tokens)}</Text>
          <Text dimColor>{` / ${fmtTokens(window)}`}</Text>
          <Text>{' '.repeat(Math.max(1, W - header.length - pill.length))}</Text>
          <Text color={ZONE_HEX[zone]} bold>
            {pill}
          </Text>
        </Box>

        <Box marginTop={1} flexDirection="column">
          {bar(
            gauge(tokens / window, W, {
              stops: curveStops(window),
              band: [marks.sweetFrom / window, marks.sweetTo / window],
              mark: marks.stretchTo / window,
            }),
          )}
          <Text dimColor>
            {scaleLine(W, window, '0', `ideal ${fmtTokens(marks.sweetFrom)}–${fmtTokens(marks.sweetTo)}`, fmtTokens(window))}
          </Text>
          <Text dimColor>{where(tokens, window, main.compactAt)}</Text>
        </Box>

        {used > 0 && (
          <Box marginTop={1} flexDirection="column">
            {label('O QUE OCUPA')}
            {bar(stacked(main.groups, W))}
            {legendRows.map(row => (
              <Box flexDirection="row">
                {row[0] && legendItem(row[0], true)}
                {row[1] && legendItem(row[1], false)}
              </Box>
            ))}
          </Box>
        )}

        {(s.limits.length > 0 || s.costUsd !== undefined) && (
          <Box marginTop={1} flexDirection="column">
            <Box flexDirection="row">
              {label('LIMITES')}
              {s.costUsd !== undefined && (
                <Text dimColor>{fit(`~$${s.costUsd.toFixed(2)} nessa sessão`, W - 7, 'right')}</Text>
              )}
            </Box>
            {s.limits.map(l => {
              const p = Math.round(l.percentUsed)
              return (
                <Box flexDirection="row">
                  <Text dimColor>{fit(limitName(l.kind), 3)}</Text>
                  {bar(gauge(p / 100, W - 8, { stops: LIMIT_STOPS }))}
                  <Text>{fit(`${p}%`, 5, 'right')}</Text>
                </Box>
              )
            })}
          </Box>
        )}
        {ranking.length > 1 && (
          <Box marginTop={1} flexDirection="column">
            <Box flexDirection="row">
              {label('RANKING DE CONSUMO')}
              <Text dimColor>{fit(`total ${fmtTokens(rankTotal)}`, W - 18, 'right')}</Text>
            </Box>
            {ranking.slice(0, 8).map((r, i) => {
              const value = `${fmtTokens(r.total)}${r.costUsd !== undefined ? ` ~${r.costUsd.toFixed(2)}` : ''}`
              return (
                <Box flexDirection="column">
                  <Box flexDirection="row">
                    <Text dimColor>{`${i + 1}. `}</Text>
                    <Text dimColor={!r.isActive}>{fit(`${r.name} · ${modelLabel(r.model)}`, Math.max(6, W - value.length - 4))}</Text>
                    <Text> {value}</Text>
                  </Box>
                  <Box flexDirection="row">
                    <Text>{'   '}</Text>
                    {bar(gauge(r.total / rankMax, W - 3, { stops: RANK_STOPS }))}
                  </Box>
                </Box>
              )
            })}
          </Box>
        )}

        {summary && summary.agents > 0 && (
          <Box marginTop={1} flexDirection="column">
            {label('RESUMO')}
            <Text>{fit(summaryHeadline(summary), W)}</Text>
            {tileLines(summaryTiles(summary), W).map(line => (
              <Box flexDirection="row">
                {line.map(t => (
                  <Box flexDirection="row" marginRight={2}>
                    <Text bold color={t.alarm ? RED : undefined}>{t.value}</Text>
                    <Text color={t.alarm ? RED : undefined} dimColor={!t.alarm}>{` ${t.label}`}</Text>
                  </Box>
                ))}
              </Box>
            ))}
          </Box>
        )}

        {rows.length > 0 && (
          <Box marginTop={1} flexDirection="column">
            {label(`SUBAGENTES · ${counts}`)}
            {rows.map(({ node, depth, isLast, trail }) => {
              // Tree guides: │ for open ancestors, ├─ / └─ before the node.
              const guide =
                depth === 0 ? '' : trail.slice(1).map(open => (open ? '│ ' : '  ')).join('') + (isLast ? '└─' : '├─')
              const pad = depth === 0 ? '' : trail.slice(1).map(open => (open ? '│ ' : '  ')).join('') + (isLast ? '  ' : '│ ')
              const inner = Math.max(12, W - guide.length - 1)
              if (node.kind === 'workflow') {
                return (
                  <Box flexDirection="row">
                    <Text dimColor>{guide}</Text>
                    <Text color="#5B8DEF" bold>
                      {fit(` ≡ workflow · ${node.title}`, inner)}
                    </Text>
                  </Box>
                )
              }
              const win = node.window ?? 200_000
              const pct = percentOf(node.tokens, win)
              const value = `${fmtTokens(node.tokens)}/${fmtTokens(win)}${pct !== undefined ? ` ${pct}%` : ''}`
              const mk = markOf(node)
              const icon = mk.text
              const tail = node.kind === 'agent' && node.status !== 'running'
                ? ` · ${fmtDuration(node.durationMs)}${node.countdown !== undefined ? ` · some em ${node.countdown}s` : ''}`
                : ''
              const isOver = node.kind === 'agent' && isOverLimit(node.tokens, limit)
              if (node.compact) {
                // Tokens first (red when over the limit), then output, model and time.
                const lead = `${fmtTokens(node.tokens)}${pct !== undefined ? ` ${pct}%` : ''}`
                const meta = `${out(node.output)} · ${modelLabel(node.model)} ${effortLabel(node.effort)}${tail}`
                const name = node.task ? `${node.title} · ${node.task}` : node.title
                return (
                  <Box flexDirection="column">
                    <Box flexDirection="row">
                      <Text dimColor>{guide}</Text>
                      <Text color={mk.color}>
                        {` ${icon} `}
                      </Text>
                      <Text dimColor={!node.isActive}>{fit(name, Math.max(6, inner - 3))}</Text>
                    </Box>
                    <Box flexDirection="row">
                      <Text dimColor>{`${pad}   `}</Text>
                      <Text color={isOver ? RED : undefined} bold={isOver} dimColor={!isOver}>
                        {lead}
                      </Text>
                      <Text dimColor>{fit(meta, Math.max(4, inner - 3 - lead.length))}</Text>
                    </Box>
                    <Box flexDirection="row">
                      <Text dimColor>{`${pad}   `}</Text>
                      {bar(rowBar(node.kind, node.tokens, win, Math.max(8, inner - 3)))}
                    </Box>
                  </Box>
                )
              }
              return (
                <Box flexDirection="column">
                  <Box flexDirection="row">
                    <Text dimColor>{guide}</Text>
                    <Text color={mk.color}>
                      {` ${icon} `}
                    </Text>
                    <Text bold={node.kind === 'main'} dimColor={!node.isActive}>
                      {fit(node.title, Math.max(6, inner - value.length - 4))}
                    </Text>
                    <Text color={isOver ? RED : undefined} bold={isOver} dimColor={!isOver}>
                      {` ${value}`}
                    </Text>
                  </Box>
                  {node.task && (
                    <Box flexDirection="row">
                      <Text dimColor>{pad}</Text>
                      <Text dimColor={!node.isActive}>{fit(`   ${node.task}`, inner)}</Text>
                    </Box>
                  )}
                  <Box flexDirection="row">
                    <Text dimColor>{pad}</Text>
                    <Text dimColor>
                      {fit(`   ${modelLabel(node.model)} · esforço ${effortLabel(node.effort)}${node.output ? ` · ↑${fmtTokens(node.output)} gerados` : ''}`, inner)}
                    </Text>
                  </Box>
                  <Box flexDirection="row">
                    <Text dimColor>{`${pad}   `}</Text>
                    {bar(rowBar(node.kind, node.tokens, win, Math.max(8, inner - 3)))}
                  </Box>
                </Box>
              )
            })}
            {main.subagentTokens > 0 && (
              <Text dimColor>{`Resultados dos subagentes no contexto principal: ${fmtTokens(main.subagentTokens)}`}</Text>
            )}
          </Box>
        )}

        {recent.length > 0 && (
          <Box marginTop={1} flexDirection="column">
            <Button key="recentes" label={recentLabel} hotkey="r" plain onPress={toggleRecent} />
            {v.recentOpen &&
              recentRows.map(g => (
                <Box flexDirection="column" marginTop={1}>
                  <Text dimColor>{fit(`lote #${g.batchId} · ${g.rows.length} ${g.rows.length === 1 ? 'agente' : 'agentes'}`, W)}</Text>
                  {g.rows.map(({ row, depth }) => {
                    const st = row.status === 'running' ? 'completed' : row.status
                    const indent = depth > 0 ? `${'  '.repeat(depth - 1)}└ ` : ''
                    const pct = percentOf(row.tokens, row.window ?? 200_000)
                    const tok = `${fmtTokens(row.tokens)}${pct !== undefined ? ` ${pct}%` : ''}`
                    const tail = `${out(row.output)} · ${fmtDuration(row.durationMs)}`
                    const lead = ` ${modelLabel(row.model)} · `
                    const over = isOverLimit(row.tokens, limit)
                    const name = row.description ? `${row.type} · ${row.description}` : row.type
                    const room = Math.max(6, W - indent.length - (lead + tok + tail).length - 3)
                    return (
                      <Box flexDirection="column">
                        <Box flexDirection="row">
                          <Text dimColor>{indent}</Text>
                          <Text color={STATUS_HEX[st]}>{`${STATUS_MARK[st]} `}</Text>
                          <Text>{fit(name, room)}</Text>
                          <Text dimColor>{lead}</Text>
                          <Text color={over ? RED : undefined} bold={over} dimColor={!over}>
                            {tok}
                          </Text>
                          <Text dimColor>{tail}</Text>
                        </Box>
                        {row.report && <Text dimColor>{fit(`${' '.repeat(indent.length + 2)}“${row.report}”`, W)}</Text>}
                      </Box>
                    )
                  })}
                </Box>
              ))}
          </Box>
        )}

      </Box>
    )
  })
}
