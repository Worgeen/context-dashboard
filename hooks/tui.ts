import type { GroupTokens } from '../types'
import { GROUP_HEX } from './svg'
import { AGENT_RULES, marksFor } from './zones'

// Terminal drawing: thin heavy-line bars (━) with a per-cell truecolor
// gradient and a half-cell leading edge (╸), the way TUI libraries do it.

export type Run = { text: string; color: string }

export const TUI = {
  track: '#3A3D41',
  sweetTrack: '#1F5136',
  mark: '#C2453F',
  green: '#22C55E',
  amber: '#F59E0B',
  red: '#EF4444',
} as const

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function mix(a: string, b: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(a)
  const [r2, g2, b2] = hexToRgb(b)
  const c = (x: number, y: number) => Math.round(x + (y - x) * t).toString(16).padStart(2, '0')
  return `#${c(r1, r2)}${c(g1, g2)}${c(b1, b2)}`
}

/** A color along stops [[position 0..1, hex], ...], positions ascending. */
export function colorAlong(stops: readonly (readonly [number, string])[], t: number): string {
  const first = stops[0]
  if (!first) return TUI.green
  if (t <= first[0]) return first[1]
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1]
    const b = stops[i]
    if (!a || !b) continue
    if (t <= b[0]) return mix(a[1], b[1], b[0] === a[0] ? 1 : (t - a[0]) / (b[0] - a[0]))
  }
  return stops[stops.length - 1]?.[1] ?? TUI.red
}

/** The context curve's stops: green to the end of the sweet spot, amber at the stretch limit, then red. */
export function curveStops(window: number): [number, string][] {
  const m = marksFor(window)
  return [
    [0, TUI.green],
    [m.sweetTo / window, TUI.green],
    [m.stretchTo / window, TUI.amber],
    [Math.min(1, (m.stretchTo * 1.25) / window), TUI.red],
    [1, TUI.red],
  ]
}

/** A subagent's stops: green to 80% of the limit, amber at the limit, red after. */
export function agentStops(window: number, limit: number): [number, string][] {
  const at = (t: number) => Math.max(0, Math.min(1, t / window))
  return [
    [0, TUI.green],
    [at(limit * AGENT_RULES.nearShare), TUI.green],
    [at(limit), TUI.amber],
    [at(limit * 1.1), TUI.red],
    [1, TUI.red],
  ]
}

export const RANK_STOPS: [number, string][] = [
  [0, '#F0A27E'],
  [1, '#E8875B'],
]

export const LIMIT_STOPS: [number, string][] = [
  [0, TUI.green],
  [0.6, TUI.amber],
  [1, TUI.red],
]

/** Joins neighbouring runs of one color, so a bar is a few Text elements. */
function merge(cells: Run[]): Run[] {
  const out: Run[] = []
  for (const cell of cells) {
    const last = out[out.length - 1]
    if (last && last.color === cell.color) last.text += cell.text
    else out.push({ ...cell })
  }
  return out
}

type GaugeOptions = {
  stops: readonly (readonly [number, string])[]
  /** Track cells to tint, as shares of the bar (the sweet spot). */
  band?: readonly [number, number]
  /** One mark on the track, as a share of the bar (the stretch limit). */
  mark?: number
}

/** A bar `width` cells wide filled to `share` (0..1). */
export function gauge(share: number, width: number, opts: GaugeOptions): Run[] {
  const fill = Math.max(0, Math.min(1, share)) * width
  const full = Math.floor(fill)
  const hasHalf = fill - full >= 0.5
  const markCell = opts.mark === undefined ? -1 : Math.min(width - 1, Math.round(opts.mark * width))
  const cells: Run[] = []
  for (let i = 0; i < width; i++) {
    const color = colorAlong(opts.stops, (i + 0.5) / width)
    if (i < full) cells.push({ text: '━', color })
    else if (i === full && hasHalf) cells.push({ text: '╸', color })
    else if (i === markCell) cells.push({ text: '┃', color: TUI.mark })
    else {
      const t = (i + 0.5) / width
      const inBand = opts.band !== undefined && t >= opts.band[0] && t <= opts.band[1]
      cells.push({ text: '━', color: inBand ? TUI.sweetTrack : TUI.track })
    }
  }
  return merge(cells)
}

/** The stacked bar: one colored segment per group, scaled to the used total. */
export function stacked(groups: readonly GroupTokens[], width: number): Run[] {
  const sum = groups.reduce((n, g) => n + g.tokens, 0)
  if (sum <= 0) return [{ text: '━'.repeat(width), color: TUI.track }]
  const shares = groups.map(g => (g.tokens / sum) * width)
  const counts = shares.map(s => Math.max(1, Math.floor(s)))
  let left = width - counts.reduce((n, c) => n + c, 0)
  const order = shares.map((s, i) => ({ i, r: s - Math.floor(s) })).sort((a, b) => b.r - a.r)
  for (const { i } of order) {
    if (left <= 0) break
    counts[i] = (counts[i] ?? 0) + 1
    left--
  }
  // Too many minimum cells: take the excess from the widest segment.
  while (left < 0) {
    const widest = counts.indexOf(Math.max(...counts))
    counts[widest] = (counts[widest] ?? 1) - 1
    left++
  }
  return groups.map((g, i) => ({ text: '━'.repeat(counts[i] ?? 0), color: GROUP_HEX[g.group] }))
}

/** The scale under the gauge: 0 at the left, the sweet-spot label over its band, the window at the right. */
export function scaleLine(width: number, window: number, left: string, middle: string, right: string): string {
  const m = marksFor(window)
  const center = Math.round(((m.sweetFrom + m.sweetTo) / 2 / window) * width)
  const line = Array.from({ length: width }, () => ' ')
  const put = (text: string, at: number) => {
    const start = Math.max(0, Math.min(width - text.length, at))
    for (let i = 0; i < text.length && start + i < width; i++) line[start + i] = text[i] ?? ' '
  }
  put(left, 0)
  put(right, width - right.length)
  put(middle, center - Math.floor(middle.length / 2))
  return line.join('').trimEnd()
}

/** A line with `text` centred under a mark at `share` of the bar. */
export function markLine(width: number, share: number, text: string): string {
  const at = Math.round(Math.max(0, Math.min(1, share)) * width)
  const start = Math.max(0, Math.min(width - text.length, at - Math.floor(text.length / 2)))
  return `${' '.repeat(start)}${text}`
}

/** Text padded or cut to exactly `n` cells. */
export function fit(text: string, n: number, align: 'left' | 'right' = 'left'): string {
  if (text.length > n) return n <= 1 ? text.slice(0, n) : `${text.slice(0, n - 1)}…`
  return align === 'left' ? text.padEnd(n) : text.padStart(n)
}
