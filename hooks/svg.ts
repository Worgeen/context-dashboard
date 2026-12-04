import type { Group, Snapshot } from '../types'
import { GROUPS, fmtTokens, limitName, marksFor, percentOf, shorten, zoneOf } from './zones'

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

const ZONE_HEX = {
  warming: '#5B8DEF',
  good: '#22C55E',
  sweet: '#16A34A',
  stretch: '#F59E0B',
  dumb: '#EF4444',
} as const

const ZONE_LABEL = {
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

/** The whole panel as one SVG document, `width` CSS pixels wide. */
export function panelSvg(s: Snapshot, width: number): { source: string; height: number; alt: string } {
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

  // Subagents: each with its own context bar.
  const agents = s.agents.filter(a => a.tokens > 0 || a.status === 'running' || a.status === 'pending')
  if (agents.length > 0) {
    y += 24
    const running = agents.filter(a => a.status === 'running' || a.status === 'pending' || a.status === 'waiting').length
    parts.push(`<text class="label" x="${PAD}" y="${y}" font-size="11" font-weight="600" letter-spacing="0.6">SUBAGENTES · ${running} RODANDO</text>`)
    for (const a of agents) {
      y += 20
      const pct = percentOf(a.tokens, a.window)
      const az = zoneOf(a.tokens, a.window)
      parts.push(
        `<circle cx="${PAD + 4}" cy="${y - 4}" r="3.5" fill="${ZONE_HEX[az]}"${a.status === 'running' ? '' : ' fill-opacity="0.45"'}/>` +
          `<text class="body" x="${PAD + 13}" y="${y}" font-size="12">${esc(shorten(`${a.type} · ${a.description}`, Math.max(12, Math.floor(inner / 7) - 10)))}</text>` +
          `<text class="muted" x="${W - PAD}" y="${y}" font-size="12" text-anchor="end" font-variant-numeric="tabular-nums">${fmtTokens(a.tokens)}${pct !== undefined ? ` · ${pct}%` : ''}</text>`,
      )
      y += 7
      parts.push(gaugeBar(PAD + 13, y, inner - 13, 5, a.window ? a.tokens / a.window : 0, 'curve'))
    }
    if (main.subagentTokens > 0) {
      y += 20
      parts.push(`<text class="muted" x="${PAD}" y="${y}" font-size="11.5">Resultados deles no contexto principal: ${fmtTokens(main.subagentTokens)}</text>`)
    }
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

  const height = y + 10
  const defs =
    `<linearGradient id="curve" x1="${PAD}" y1="0" x2="${PAD + inner}" y2="0" gradientUnits="userSpaceOnUse">${curveStops(window)}</linearGradient>` +
    `<linearGradient id="limit" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#22C55E"/><stop offset="60%" stop-color="#F59E0B"/><stop offset="100%" stop-color="#EF4444"/></linearGradient>`

  return {
    height,
    alt: `Contexto ${fmtTokens(tokens)} de ${fmtTokens(window)} tokens, ${ZONE_LABEL[zone]}.`,
    source: wrap(W, height, defs, parts.join('')),
  }
}

function where(tokens: number, window: number, compactAt: number | undefined): string {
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
    `.strong{fill:#1F2328}.body{fill:#3B3F46}.muted{fill:#6E7781}.label{fill:#8C959F}.track{fill:#000;fill-opacity:.07}.gap{fill:#fff}` +
    `@media (prefers-color-scheme: dark){.strong{fill:#F3F4F6}.body{fill:#D1D5DB}.muted{fill:#9CA3AF}.label{fill:#8B949E}.track{fill:#fff;fill-opacity:.09}.gap{fill:#1E1E1E}}` +
    `text{dominant-baseline:auto}` +
    `</style>` +
    `<defs>${defs}</defs>` +
    body +
    `</svg>`
  )
}
