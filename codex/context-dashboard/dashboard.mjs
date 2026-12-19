import { createReadStream } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { agentTree } from './tree.mjs'

const id = process.env.CODEX_THREAD_ID
if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id ?? '')) {
  throw new Error('Identificador da conversa indisponível.')
}
const userHome = path.join(homedir(), '.codex')
const sessions = path.join(process.env.CODEX_HOME || userHome, 'sessions')
const logs = (await readdir(sessions, { recursive: true })).filter(
  name => path.basename(name).startsWith('rollout-') && name.endsWith('.jsonl')
)
const files = logs.filter(name => name.endsWith('-' + id + '.jsonl'))
if (files.length !== 1) throw new Error('Registro da conversa ausente ou ambíguo.')
const relative = files[0]
const dateParts = path.dirname(relative).split(path.sep)
if (!/^\d{4}\/\d{2}\/\d{2}$/.test(dateParts.join('/'))) throw new Error('Data de sessão inválida.')
const lines = createInterface({ input: createReadStream(path.join(sessions, relative)), crlfDelay: Infinity })
let verified = false
let snapshot
let limits
for await (const line of lines) {
  if (!line.includes('"session_meta"') && !line.includes('"token_count"')) continue
  let event
  try { event = JSON.parse(line) } catch { continue } // O registro pode terminar em uma gravação parcial.
  if (event.type === 'session_meta' && !verified) {
    if (event.payload.id !== id) throw new Error('O identificador interno diverge da conversa.')
    verified = true
  }
  if (event.type === 'event_msg' && event.payload.type === 'token_count') {
    if (event.payload.info) snapshot = event
    if (event.payload.rate_limits?.limit_id === 'codex') limits = event.payload.rate_limits
  }
}
if (!verified || !snapshot) throw new Error('Sem medição confirmada para esta conversa.')
const info = snapshot.payload.info
const used = info.last_token_usage?.total_tokens
const capacity = info.model_context_window
if (!Number.isSafeInteger(used) || used < 0 || !Number.isSafeInteger(capacity) || capacity <= 0) {
  throw new Error('Medição de contexto incompleta.')
}
const percent = Math.round(1000 * used / capacity) / 10
const fmt = value => value.toLocaleString('pt-BR')
const bars = [limits?.primary, limits?.secondary].filter(
  limit => Number.isFinite(limit?.used_percent) && Number.isFinite(limit.window_minutes)
).map(limit => {
  const hours = limit.window_minutes / 60
  const label = hours % 24 === 0 ? fmt(hours / 24) + ' dias' : fmt(hours) + ' h'
  const value = Math.max(0, Math.min(100, limit.used_percent))
  return '<p>' + label + ' · ' + fmt(value) + '% usado</p><progress aria-label="' + label + '" max="100" value="' + value + '"></progress>'
})
const values = {
  tree: await agentTree(id, sessions, logs),
  id, used: fmt(used), capacity: fmt(capacity), percent: fmt(percent), width: Math.min(100, percent),
  output: Number.isFinite(info.total_token_usage?.output_tokens) ? fmt(info.total_token_usage.output_tokens) : '—',
  time: new Date(snapshot.timestamp).toLocaleString('pt-BR'), limits: bars.join('\n') || '<p>Indisponíveis</p>'
}
const template = await readFile(new URL('./panel.html', import.meta.url), 'utf8')
const html = template.replace(/{{(\w+)}}/g, (_, key) => values[key])
if (process.argv.includes('--fragment')) {
  process.stdout.write(html)
  process.exitCode = 0
} else {
const dir = path.join(userHome, 'visualizations', ...dateParts, id)
await mkdir(dir, { recursive: true })
const file = path.join(dir, 'context-dashboard-' + Date.now() + '.html')
await writeFile(file, html, { flag: 'wx' })
console.log(file.replaceAll(path.sep, '/'))
}
