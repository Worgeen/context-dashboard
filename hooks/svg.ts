import type { Group, HistoryRow, RankRow, Snapshot, Summary, TreeNode } from '../types'
import { STATUS_HEX, STATUS_MARK, countsLine, fmtDuration, recentGroups, statusCounts, summaryHeadline, summaryTiles } from './tree'
import {
  AGENT_RULES,
  GROUPS,
  effortLabel,
  fmtTokens,
  isOverLimit,
  limitName,
  marksFor,
  modelLabel,
  nodeZone,
  percentOf,
  shorten,
  zoneOf,
} from './zones'

// Raw colors: an SVG does not know the person's theme. Text and track colors
// follow light or dark mode through the CSS media query in the style block.
export const GROUP_HEX: Record<Group, string> = {
  system: '#8B8FA3',
  tools: '#5B8DEF',
  mcp: '#A06CD5',
  memory: '#E0B341',
  skills: '#3FB8AF',
  messages: '#E8875B',
}

export const ZONE_HEX = {
  warming: '#5B8DEF',
  good: '#22C55E',
  sweet: '#16A34A',
  stretch: '#F59E0B',
  dumb: '#EF4444',
} as const

export const ZONE_LABEL = {
  warming: 'Aquecendo',
  good: 'Bom',
  sweet: 'Ponto ideal',
  stretch: 'No limite',
  dumb: 'Zona ruim',
} as const

const PAD = 4
const FONT = `system-ui, -apple-system, 'Segoe UI', Inter, sans-serif`

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const clamp01 = (n: number) => Math.max(0, Math.min(1, n))

/** A rounded track with a gradient fill up to `share` (0..1). */
function gaugeBar(x: number, y: number, w: number, h: number, share: number, gradientId: string): string {
  const r = h / 2
  const fill = clamp01(share) * w
  return (
    `<rect class="track" x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/>` +
    (fill > 0
      ? `<clipPath id="c-${gradientId}-${y}"><rect x="${x}" y="${y}" width="${Math.max(fill, h)}" height="${h}" rx="${r}"/></clipPath>` +
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#${gradientId})" clip-path="url(#c-${gradientId}-${y})"/>`
      : '')
  )
}

/** The gradient stops for the context curve: green, then amber, then red. */
function curveStops(window: number): string {
  const m = marksFor(window)
  const at = (t: number) => `${((t / window) * 100).toFixed(1)}%`
  return (
    `<stop offset="0%" stop-color="#22C55E"/>` +
    `<stop offset="${at(m.sweetTo)}" stop-color="#22C55E"/>` +
    `<stop offset="${at(m.stretchTo)}" stop-color="#F59E0B"/>` +
    `<stop offset="${at(Math.min(window, m.stretchTo * 1.25))}" stop-color="#EF4444"/>` +
    `<stop offset="100%" stop-color="#EF4444"/>`
  )
}

/** A subagent bar's stops: green to 80% of the limit, amber at the limit, red after. */
function agentStops(window: number, limit: number): string {
  const at = (t: number) => `${(Math.max(0, Math.min(1, t / window)) * 100).toFixed(1)}%`
  return (
    `<stop offset="0%" stop-color="#22C55E"/>` +
    `<stop offset="${at(limit * AGENT_RULES.nearShare)}" stop-color="#22C55E"/>` +
    `<stop offset="${at(limit)}" stop-color="#F59E0B"/>` +
    `<stop offset="${at(limit * 1.1)}" stop-color="#EF4444"/>` +
    `<stop offset="100%" stop-color="#EF4444"/>`
  )
}

const RED = '#EF4444'

/** What the tree drawing needs: the subagent limit and the bar gradients it used. */
type DrawCtx = { limit: number; grads: Map<string, string> }

/** The gradient id for a row's bar: the orchestrator's curve, or a subagent one per window. */
function barGradient(ctx: DrawCtx, n: TreeNode, win: number): string {
  if (n.kind === 'main') return 'curvebb'
  const id = `ag-${win}`
  if (!ctx.grads.has(id)) {
    ctx.grads.set(id, `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="0">${agentStops(win, ctx.limit)}</linearGradient>`)
  }
  return id
}

/** Where the mark on a row's bar goes, in tokens: the 400K peak for the orchestrator, the limit for a subagent. */
function barMark(n: TreeNode, win: number, limit: number): number {
  return n.kind === 'main' ? marksFor(win).peak : limit
}

/** RESUMO: the headline and five tiles. Returns the y under it. */
function summaryBlock(parts: string[], sum: Summary, inner: number, y: number): number {
  y += 26
  parts.push(`<text class="label" x="${PAD}" y="${y}" font-size="11" font-weight="600" letter-spacing="0.6">RESUMO</text>`)
  y += 18
  parts.push(`<text class="body" x="${PAD}" y="${y}" font-size="12.5" font-weight="500">${esc(summaryHeadline(sum))}</text>`)
  const tiles = summaryTiles(sum)
  const cols = inner >= 500 ? 5 : 3
  const gap = 6
  const tw = (inner - gap * (cols - 1)) / cols
  const th = 44
  y += 10
  tiles.forEach((t, i) => {
    const tx = PAD + (i % cols) * (tw + gap)
    const ty = y + Math.floor(i / cols) * (th + gap)
    const box = t.alarm
      ? `<rect x="${tx}" y="${ty}" width="${tw}" height="${th}" rx="8" fill="${RED}" fill-opacity="0.12" stroke="${RED}" stroke-opacity="0.5"/>`
      : `<rect class="card" x="${tx}" y="${ty}" width="${tw}" height="${th}" rx="8"/>`
    const valueFill = t.alarm ? `fill="${RED}"` : 'class="strong"'
    const labelFill = t.alarm ? `fill="${RED}"` : 'class="muted"'
    parts.push(
      box +
        `<text ${valueFill} x="${tx + 9}" y="${ty + 20}" font-size="16" font-weight="650" font-variant-numeric="tabular-nums">${esc(t.value)}</text>` +
        `<text ${labelFill} x="${tx + 9}" y="${ty + 35}" font-size="10">${esc(shorten(t.label, Math.floor((tw - 14) / 5.4)))}</text>`,
    )
  })
  const rows = Math.ceil(tiles.length / cols)
  return y + rows * th + (rows - 1) * gap - 6
}

/** The whole panel as one SVG document, `width` CSS pixels wide. */
export function panelSvg(
  s: Snapshot,
  width: number,
  tree: TreeNode | null = null,
  ranking: RankRow[] = [],
  limit: number = AGENT_RULES.defaultLimit,
  summary: Summary | null = null,
): { source: string; height: number; alt: string } {
  const ctx: DrawCtx = { limit, grads: new Map() }
  const main = s.main
  const W = Math.round(width)
  const inner = W - PAD * 2
  const parts: string[] = []
  let y = 0

  if (!main || main.tokens === undefined) {
    const h = 40
    return {
      height: h,
      alt: 'Aguardando a primeira leitura do contexto',
      source: wrap(W, h, '', `<text class="muted" x="${PAD}" y="24" font-size="13">Aguardando a próxima resposta do Claude…</text>`),
    }
  }

  const tokens = main.tokens
  const window = main.window
  const zone = zoneOf(tokens, window)
  const m = marksFor(window)

  // Headline: big number, window, zone pill.
  y += 30
  parts.push(
    `<text class="strong" x="${PAD}" y="${y}" font-size="28" font-weight="650" letter-spacing="-0.5">${fmtTokens(tokens)}</text>`,
  )
  const numW = fmtTokens(tokens).length * 16 + 6
  parts.push(`<text class="muted" x="${PAD + numW}" y="${y}" font-size="14">/ ${fmtTokens(window)}</text>`)
  const pill = ZONE_LABEL[zone]
  const pillW = pill.length * 7 + 18
  parts.push(
    `<rect x="${W - PAD - pillW}" y="${y - 19}" width="${pillW}" height="22" rx="11" fill="${ZONE_HEX[zone]}" fill-opacity="0.16"/>` +
      `<circle cx="${W - PAD - pillW + 11}" cy="${y - 8}" r="3.5" fill="${ZONE_HEX[zone]}"/>` +
      `<text x="${W - PAD - pillW + 19}" y="${y - 4}" font-size="11.5" font-weight="600" fill="${ZONE_HEX[zone]}">${pill}</text>`,
  )

  // Context gauge with the sweet-spot band and the 450K mark.
  y += 16
  const gx = PAD
  const gh = 12
  const band = (t: number) => gx + (t / window) * inner
  parts.push(
    `<rect x="${band(m.sweetFrom)}" y="${y - 3}" width="${band(m.sweetTo) - band(m.sweetFrom)}" height="${gh + 6}" rx="4" fill="#22C55E" fill-opacity="0.14"/>`,
  )
  parts.push(gaugeBar(gx, y, inner, gh, tokens / window, 'curve'))
  parts.push(
    `<line x1="${band(m.stretchTo)}" y1="${y - 3}" x2="${band(m.stretchTo)}" y2="${y + gh + 3}" stroke="#EF4444" stroke-width="1.5" stroke-linecap="round" opacity="0.7"/>`,
  )
  y += gh + 15
  parts.push(
    `<text class="muted" x="${gx}" y="${y}" font-size="10.5">0</text>` +
      `<text class="muted" x="${(band(m.sweetFrom) + band(m.sweetTo)) / 2}" y="${y}" font-size="10.5" text-anchor="middle">ideal ${fmtTokens(m.sweetFrom)}–${fmtTokens(m.sweetTo)}</text>` +
      `<text class="muted" x="${W - PAD}" y="${y}" font-size="10.5" text-anchor="end">${fmtTokens(window)}</text>`,
  )
  y += 16
  parts.push(`<text class="body" x="${PAD}" y="${y}" font-size="12">${esc(where(tokens, window, main.compactAt))}</text>`)

  // Stacked bar: what fills the used part.
  const used = main.groups.reduce((n, g) => n + g.tokens, 0)
  if (used > 0) {
    y += 26
    parts.push(`<text class="label" x="${PAD}" y="${y}" font-size="11" font-weight="600" letter-spacing="0.6">O QUE OCUPA</text>`)
    y += 10
    const sh = 14
    parts.push(`<clipPath id="stack"><rect x="${PAD}" y="${y}" width="${inner}" height="${sh}" rx="${sh / 2}"/></clipPath>`)
    let x = PAD
    const segs: string[] = []
    main.groups.forEach((g, i) => {
      const w = (g.tokens / used) * inner
      const isLast = i === main.groups.length - 1
      segs.push(`<rect x="${x}" y="${y}" width="${Math.max(0, isLast ? w : w - 2)}" height="${sh}" fill="${GROUP_HEX[g.group]}"/>`)
      x += w
    })
    parts.push(`<g clip-path="url(#stack)">${segs.join('')}</g>`)
    y += sh + 6
    // Legend in two columns.
    const colW = inner / 2
    main.groups.forEach((g, i) => {
      const cx = PAD + (i % 2) * colW
      const cy = y + 14 + Math.floor(i / 2) * 18
      parts.push(
        `<circle cx="${cx + 4}" cy="${cy - 4}" r="4" fill="${GROUP_HEX[g.group]}"/>` +
          `<text class="body" x="${cx + 13}" y="${cy}" font-size="12">${GROUPS[g.group].label}</text>` +
          `<text class="muted" x="${cx + colW - 10}" y="${cy}" font-size="12" text-anchor="end" font-variant-numeric="tabular-nums">${fmtTokens(g.tokens)}</text>`,
      )
    })
    y += 14 + Math.ceil(main.groups.length / 2) * 18 - 4
  }

  // Rate limits and cost.
  if (s.limits.length > 0 || s.costUsd !== undefined) {
    y += 26
    parts.push(`<text class="label" x="${PAD}" y="${y}" font-size="11" font-weight="600" letter-spacing="0.6">LIMITES</text>`)
    if (s.costUsd !== undefined) {
      parts.push(`<text class="muted" x="${W - PAD}" y="${y}" font-size="11.5" text-anchor="end">~$${s.costUsd.toFixed(2)} nessa sessão</text>`)
    }
    for (const l of s.limits) {
      y += 20
      const p = Math.round(l.percentUsed)
      parts.push(
        `<text class="body" x="${PAD}" y="${y}" font-size="12">${esc(limitName(l.kind))}</text>` +
          `<text class="muted" x="${W - PAD}" y="${y}" font-size="12" text-anchor="end" font-variant-numeric="tabular-nums">${p}%</text>`,
      )
      parts.push(gaugeBar(PAD + 30, y - 8, inner - 70, 6, p / 100, 'limit'))
    }
  }

  // Ranking: every loop by tokens processed, the most first.
  if (ranking.length > 1) {
    y += 26
    const sum = ranking.reduce((n, r) => n + r.total, 0)
    const max = ranking[0]?.total ?? 1
    parts.push(
      `<text class="label" x="${PAD}" y="${y}" font-size="11" font-weight="600" letter-spacing="0.6">RANKING DE CONSUMO</text>` +
        `<text class="muted" x="${W - PAD}" y="${y}" font-size="11.5" text-anchor="end">total ${fmtTokens(sum)} tokens</text>`,
    )
    ranking.slice(0, 8).forEach((r, i) => {
      y += 22
      const value = `${fmtTokens(r.total)}${r.costUsd !== undefined ? ` · ~${r.costUsd.toFixed(2)}` : ''}`
      const op = r.isActive ? '' : ' opacity="0.6"'
      parts.push(
        `<g${op}>` +
          `<text class="muted" x="${PAD}" y="${y}" font-size="11.5" font-variant-numeric="tabular-nums">${i + 1}</text>` +
          `<text class="body" x="${PAD + 16}" y="${y}" font-size="12">${esc(shorten(`${r.name} · ${modelLabel(r.model)}`, Math.max(10, Math.floor((inner - 16 - value.length * 6.6) / 6.6))))}</text>` +
          `<text class="muted" x="${W - PAD}" y="${y}" font-size="11.5" text-anchor="end" font-variant-numeric="tabular-nums">${value}</text>` +
          `</g>`,
      )
      y += 6
      const bw = inner - 16
      const fw = Math.max(5, (r.total / max) * bw)
      parts.push(
        `<rect class="track" x="${PAD + 16}" y="${y}" width="${bw}" height="5" rx="2.5"/>` +
          `<rect x="${PAD + 16}" y="${y}" width="${fw}" height="5" rx="2.5" fill="#E8875B"${r.isActive ? '' : ' fill-opacity="0.6"'}/>`,
      )
    })
    y += 4
  }

  // RESUMO: the session's agents in one line and five tiles.
  if (summary && summary.agents > 0) y = summaryBlock(parts, summary, inner, y)

  // Context tree: orchestrator, subagents (nested) and workflow groups.
  if (tree && tree.children.length > 0) {
    y += 26
    parts.push(`<text class="label" x="${PAD}" y="${y}" font-size="11" font-weight="600" letter-spacing="0.6">SUBAGENTES · ${esc(countsLine(statusCounts(tree)))}</text>`)
    y = drawNode(parts, ctx, tree, PAD, inner, y + 10) - 4
    if (main.subagentTokens > 0) {
      y += 20
      parts.push(`<text class="muted" x="${PAD}" y="${y}" font-size="11.5">Resultados dos subagentes no contexto principal: ${fmtTokens(main.subagentTokens)}</text>`)
    }
  }

  const height = y + 10
  const defs =
    `<linearGradient id="curve" x1="${PAD}" y1="0" x2="${PAD + inner}" y2="0" gradientUnits="userSpaceOnUse">${curveStops(window)}</linearGradient>` +
    `<linearGradient id="curvebb" x1="0" y1="0" x2="1" y2="0">${curveStops(window)}</linearGradient>` +
    `<linearGradient id="limit" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#22C55E"/><stop offset="60%" stop-color="#F59E0B"/><stop offset="100%" stop-color="#EF4444"/></linearGradient>` +
    [...ctx.grads.values()].join('')

  return {
    height,
    alt: `Contexto ${fmtTokens(tokens)} de ${fmtTokens(window)} tokens, ${ZONE_LABEL[zone]}.`,
    source: wrap(W, height, defs, parts.join('')),
  }
}

export function where(tokens: number, window: number, compactAt: number | undefined): string {
  const m = marksFor(window)
  let text: string
  if (tokens < m.sweetFrom) text = `${fmtTokens(m.sweetFrom - tokens)} até o ponto ideal`
  else if (tokens < m.sweetTo) text = `No ponto ideal · faltam ${fmtTokens(m.stretchTo - tokens)} até ${fmtTokens(m.stretchTo)}`
  else if (tokens < m.stretchTo) text = `Passou do pico · faltam ${fmtTokens(m.stretchTo - tokens)} · planeje um /compact`
  else text = `${fmtTokens(tokens - m.stretchTo)} além de ${fmtTokens(m.stretchTo)} · /compact ou nova sessão`
  return compactAt ? `${text} · compacta em ${fmtTokens(compactAt)}` : text
}

function wrap(w: number, h: number, defs: string, body: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="${FONT}">` +
    `<style>` +
    `.strong{fill:#1F2328}.body{fill:#3B3F46}.muted{fill:#6E7781}.label{fill:#8C959F}.track{fill:#000;fill-opacity:.07}.card{fill:#000;fill-opacity:.025;stroke:#000;stroke-opacity:.09}.group{fill:#000;fill-opacity:.035;stroke:#000;stroke-opacity:.08}.conn{stroke:#000;stroke-opacity:.18;fill:none}.icon{fill:#000;fill-opacity:.06}.peak{stroke:#1F2328;stroke-opacity:.55}.gap{fill:#fff}` +
    `@media (prefers-color-scheme: dark){.strong{fill:#F3F4F6}.body{fill:#D1D5DB}.muted{fill:#9CA3AF}.label{fill:#8B949E}.track{fill:#fff;fill-opacity:.09}.card{fill:#fff;fill-opacity:.035;stroke:#fff;stroke-opacity:.1}.group{fill:#fff;fill-opacity:.03;stroke:#fff;stroke-opacity:.09}.conn{stroke:#fff;stroke-opacity:.2;fill:none}.icon{fill:#fff;fill-opacity:.08}.peak{stroke:#F3F4F6;stroke-opacity:.6}.gap{fill:#1E1E1E}}` +
    `text{dominant-baseline:auto}` +
    `</style>` +
    `<defs>${defs}</defs>` +
    body +
    `</svg>`
  )
}

const CARD_H = 70
const TASK_H = 18
const GAP = 8
const INDENT = 18

const COMPACT_H = 54

const cardH = (n: TreeNode) => (n.compact ? COMPACT_H : CARD_H + (n.task ? TASK_H : 0))

/** A finished agent, or one past the full-card budget: one line and a thin bar. */
function compactCard(parts: string[], ctx: DrawCtx, n: TreeNode, x: number, w: number, y: number): void {
  const win = n.window ?? 200_000
  const color = ZONE_HEX[nodeZone(n.kind, n.tokens, win, ctx.limit)]
  const pct = percentOf(n.tokens, win)
  const isOver = n.kind === 'agent' && isOverLimit(n.tokens, ctx.limit)
  // Tokens first (red when over the limit), then output, model and time.
  const lead = `${fmtTokens(n.tokens)}${pct !== undefined ? ` ${pct}%` : ''}`
  const rest = `${outOf(n)} · ${modelLabel(n.model)} ${effortLabel(n.effort)}${tailOf(n)}`
  const leadSvg = isOver ? `<tspan fill="${RED}" font-weight="700">${esc(lead)}</tspan>` : esc(lead)
  const name = n.task ? `${n.title} · ${n.task}` : n.title
  const room = Math.max(8, Math.floor((w - 36) / 6.6))
  const dim = n.isActive ? '' : ' opacity="0.6"'
  const bx = x + 26
  const bw = w - 36
  const mark = barMark(n, win, ctx.limit)
  const px = bx + Math.min(1, mark / win) * bw
  parts.push(
    `<g${dim}>` +
      `<rect class="card" x="${x}" y="${y}" width="${w}" height="${COMPACT_H}" rx="9"/>` +
      markSvg(n, x + 14, y + 15, color) +
      `<text class="body" x="${bx}" y="${y + 19}" font-size="12" font-weight="500">${esc(shorten(name, room))}</text>` +
      `<text class="muted" x="${bx}" y="${y + 34}" font-size="11" font-variant-numeric="tabular-nums">${leadSvg}${esc(shorten(rest, Math.max(4, Math.floor(bw / 5.8) - lead.length)))}</text>` +
      gaugeBar(bx, y + 42, bw, 4, n.tokens / win, barGradient(ctx, n, win)) +
      (mark > win ? '' : `<line x1="${px}" y1="${y + 39}" x2="${px}" y2="${y + 49}" class="peak" stroke-width="1.2" stroke-linecap="round"/>`) +
      `</g>`,
  )
}

/** " · ↑10.7K" for the output an agent generated; empty when unknown. */
function outOf(n: { output?: number }): string {
  return n.output ? ` · ↑${fmtTokens(n.output)}` : ''
}

/** The mark before an agent: a dot in its zone color while running, then ✓ ✗ ■. */
function markSvg(n: TreeNode, cx: number, cy: number, zoneColor: string): string {
  const st = n.status ?? 'running'
  if (n.kind !== 'agent' || st === 'running') return `<circle cx="${cx}" cy="${cy}" r="4" fill="${zoneColor}"/>`
  return `<text x="${cx}" y="${cy + 4}" font-size="11.5" font-weight="700" text-anchor="middle" fill="${STATUS_HEX[st]}">${STATUS_MARK[st]}</text>`
}

/** Duration and countdown of a finished agent: " · 12s · some em 40s". */
function tailOf(n: TreeNode): string {
  if (n.kind !== 'agent' || n.status === 'running' || n.status === undefined) return ''
  return ` · ${fmtDuration(n.durationMs)}${n.countdown !== undefined ? ` · some em ${n.countdown}s` : ''}`
}

const ICON: Record<TreeNode['kind'], string> = { main: '◆', agent: '●', workflow: '≡' }

/** One card: icon, title, tokens on the right, model line, bar with the peak mark. */
function card(parts: string[], ctx: DrawCtx, n: TreeNode, x: number, w: number, y: number): void {
  const win = n.window ?? 200_000
  const zone = nodeZone(n.kind, n.tokens, win, ctx.limit)
  const color = ZONE_HEX[zone]
  const pct = percentOf(n.tokens, win)
  const isOver = n.kind === 'agent' && isOverLimit(n.tokens, ctx.limit)
  const rightFill = isOver ? `fill="${RED}" font-weight="700"` : 'class="muted"'
  const right = `${fmtTokens(n.tokens)} / ${fmtTokens(win)}${pct !== undefined ? ` · ${pct}%` : ''}`
  const titleRoom = Math.max(8, Math.floor((w - 40 - right.length * 6.6) / 6.8))
  const dim = n.isActive ? '' : ' opacity="0.55"'
  const t = n.task ? TASK_H : 0
  parts.push(
    `<g${dim}>` +
      `<rect class="card" x="${x}" y="${y}" width="${w}" height="${cardH(n)}" rx="10"/>` +
      `<rect class="icon" x="${x + 9}" y="${y + 9}" width="18" height="18" rx="5"/>` +
      `<text x="${x + 18}" y="${y + 22}" font-size="10" text-anchor="middle" fill="${color}">${ICON[n.kind]}</text>` +
      `<text class="strong" x="${x + 34}" y="${y + 22}" font-size="12.5" font-weight="600">${esc(shorten(n.title, titleRoom))}</text>` +
      `<text ${rightFill} x="${x + w - 10}" y="${y + 22}" font-size="11.5" text-anchor="end" font-variant-numeric="tabular-nums">${right}</text>` +
      (n.task
        ? `<text class="body" x="${x + 10}" y="${y + 42}" font-size="13" font-weight="500">${esc(shorten(n.task, Math.max(10, Math.floor((w - 20) / 7))))}</text>`
        : '') +
      `<text class="muted" x="${x + (n.task ? 10 : 34)}" y="${y + 38 + t}" font-size="10.5">${esc(`${modelLabel(n.model)} · esforço ${effortLabel(n.effort)}${n.output ? ` · ↑${fmtTokens(n.output)} gerados` : ''}`)}</text>`,
  )
  const bx = x + 10
  const bw = w - 20
  const by = y + 47 + t
  const mark = barMark(n, win, ctx.limit)
  const px = bx + Math.min(1, mark / win) * bw
  parts.push(gaugeBar(bx, by, bw, 6, n.tokens / win, barGradient(ctx, n, win)))
  parts.push(
    (mark > win
      ? ''
      : `<line x1="${px}" y1="${by - 3}" x2="${px}" y2="${by + 9}" class="peak" stroke-width="1.5" stroke-linecap="round"/>` +
        `<text class="muted" x="${px}" y="${by + 19}" font-size="9" text-anchor="middle">${fmtTokens(mark)}</text>`) +
      `</g>`,
  )
}

/** Draws a node and its children; returns the y under the last one. */
function drawNode(parts: string[], ctx: DrawCtx, n: TreeNode, x: number, w: number, y: number): number {
  if (n.kind === 'workflow') {
    const slot = parts.length
    parts.push('')
    parts.push(
      `<text x="${x + 12}" y="${y + 19}" font-size="11" fill="#5B8DEF">≡</text>` +
        `<text x="${x + 24}" y="${y + 19}" font-size="12" font-weight="600" fill="#5B8DEF">workflow · ${esc(shorten(n.title, Math.floor((w - 40) / 7)))}</text>`,
    )
    let cy = y + 30
    for (const c of n.children) cy = drawNode(parts, ctx, c, x + 10, w - 20, cy) + GAP
    const bottom = Math.max(cy, y + 36)
    parts[slot] = `<rect class="group" x="${x}" y="${y}" width="${w}" height="${bottom - y}" rx="12"/>`
    return bottom
  }
  if (n.compact) compactCard(parts, ctx, n, x, w, y)
  else card(parts, ctx, n, x, w, y)
  let cy = y + cardH(n) + GAP
  const stubs: number[] = []
  for (const c of n.children) {
    stubs.push(cy + (c.kind === 'workflow' ? 18 : 18))
    cy = drawNode(parts, ctx, c, x + INDENT, w - INDENT, cy) + GAP
  }
  if (stubs.length > 0) {
    const lx = x + 9
    const last = stubs[stubs.length - 1] ?? cy
    const path = [`M${lx} ${y + cardH(n)}`, `V${last - 6}`, `Q${lx} ${last} ${lx + 6} ${last}`, `H${x + INDENT}`]
    for (const sy of stubs.slice(0, -1)) path.push(`M${lx} ${sy}`, `H${x + INDENT}`)
    parts.push(`<path class="conn" d="${path.join(' ')}" stroke-width="1.2"/>`)
  }
  return cy - GAP
}

/** RECENTES: finished agents by batch, newest first, children under their parent. */
export function recentSvg(rows: HistoryRow[], width: number, limit: number = AGENT_RULES.defaultLimit): { source: string; height: number; alt: string } {
  const W = Math.round(width)
  const inner = W - PAD * 2
  const parts: string[] = []
  let y = 4
  for (const g of recentGroups(rows)) {
    y += 16
    parts.push(`<text class="label" x="${PAD}" y="${y}" font-size="10.5" font-weight="600" letter-spacing="0.5">LOTE #${g.batchId} · ${g.rows.length} ${g.rows.length === 1 ? 'AGENTE' : 'AGENTES'}</text>`)
    for (const { row, depth } of g.rows) {
      y += 20
      const st = row.status === 'running' ? 'completed' : row.status
      const x = PAD + depth * 16
      const pct = percentOf(row.tokens, row.window ?? 200_000)
      const lead = `${modelLabel(row.model)} · `
      const tok = `${fmtTokens(row.tokens)}${pct !== undefined ? ` ${pct}%` : ''}`
      const tail = `${outOf(row)} · ${fmtDuration(row.durationMs)}`
      const right = lead + tok + tail
      const tokSvg = isOverLimit(row.tokens, limit) ? `<tspan fill="${RED}" font-weight="700">${esc(tok)}</tspan>` : esc(tok)
      const name = row.description ? `${row.type} · ${row.description}` : row.type
      const room = Math.max(8, Math.floor((inner - (x - PAD) - 18 - right.length * 6.2) / 6.6))
      if (depth > 0) parts.push(`<path class="conn" d="M${x - 10} ${y - 14} V${y - 4} H${x - 3}" stroke-width="1.2"/>`)
      parts.push(
        `<text x="${x + 5}" y="${y}" font-size="11.5" font-weight="700" text-anchor="middle" fill="${STATUS_HEX[st]}">${STATUS_MARK[st]}</text>` +
          `<text class="body" x="${x + 16}" y="${y}" font-size="12">${esc(shorten(name, room))}</text>` +
          `<text class="muted" x="${W - PAD}" y="${y}" font-size="11" text-anchor="end" font-variant-numeric="tabular-nums">${esc(lead)}${tokSvg}${esc(tail)}</text>`,
      )
      if (row.report) {
        y += 15
        parts.push(`<text class="muted" x="${x + 16}" y="${y}" font-size="10.5" font-style="italic">${esc(shorten(`“${row.report}”`, Math.floor((inner - (x - PAD) - 16) / 6)))}</text>`)
      }
    }
    y += 6
  }
  const height = y + 8
  return { height, alt: `Recentes: ${rows.length} agentes concluídos`, source: wrap(W, height, '', parts.join('')) }
}
