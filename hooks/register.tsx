import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { MainContext, Snapshot, SubagentRow } from '../types'
import {
  GROUPS,
  ZONE,
  agentToolTokens,
  fmtTokens,
  limitName,
  sumGroups,
  whereLine,
  zoneOf,
} from './zones'
import { panelSvg } from './svg'

const PANE = 'context-dashboard'
const TITLE = 'Contexto'
const AGENT_TICK_MS = 5000

const EMPTY: Snapshot = { at: 0, main: null, agents: [], limits: [] }
// Change the tag when Snapshot's fields change: it drops what an older version stored.
const snapshot = atom({ plugin: 'context-dashboard', key: 'snapshot' } as const, EMPTY, {
  shape: 'snapshot-3',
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
    .slice(0, 6)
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

const isActive = (a: SubagentRow) => a.status === 'running' || a.status === 'pending' || a.status === 'waiting'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'context-dashboard',
      description: 'Abre o painel de contexto (zonas, subagentes, limites)',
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

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const s = await read($, snapshot)
    const columns = e.props.bodyColumns ?? e.viewport?.columns ?? 44

    // The desktop app draws SVG: one crisp panel with rounded gradient bars.
    if (e.surface === 'desktop') {
      const { Svg } = $.ui.resolve(e)
      const width = Math.max(260, Math.min(520, Math.round(columns * 7.6)))
      const panel = panelSvg(s, width)
      return <Svg source={panel.source} alt={panel.alt} width={width} height={panel.height} />
    }

    // Other surfaces: a short text version.
    const { Box, Text, Progress } = $.ui.resolve(e)
    const main = s.main
    if (!main || main.tokens === undefined) return <Text dimColor>Aguardando a próxima resposta do Claude…</Text>
    const zone = ZONE[zoneOf(main.tokens, main.window)]
    return (
      <Box flexDirection="column" gap={1}>
        <Progress
          label={`${fmtTokens(main.tokens)} / ${fmtTokens(main.window)} · ${zone.label}`}
          value={Math.min(1, main.tokens / main.window)}
          color={zone.color}
        />
        <Text dimColor>{whereLine(main.tokens, main.window)}</Text>
        <Text dimColor>
          {main.groups.map(g => `${GROUPS[g.group].label} ${fmtTokens(g.tokens)}`).join(' · ')}
        </Text>
        {s.limits.length > 0 && (
          <Text dimColor>{s.limits.map(l => `${limitName(l.kind)} ${Math.round(l.percentUsed)}%`).join(' · ')}</Text>
        )}
      </Box>
    )
  })
}
