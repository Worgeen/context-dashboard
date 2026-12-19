import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import path from 'node:path'

const index = new Map()
async function* records(file) {
  const stream = createReadStream(file, { encoding: 'utf8' })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      try { yield JSON.parse(line) } catch { /* Última linha ainda em gravação. */ }
    }
  } finally {
    lines.close()
    stream.destroy()
  }
}

function escape(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

export async function agentTree(root, sessions, files) {
  index.clear()
  for (const relative of files) {
    const file = path.join(sessions, relative)
    for await (const event of records(file)) {
      const meta = event.payload
      const spawn = meta?.source?.subagent?.thread_spawn
      if (event.type === 'session_meta' && spawn && relative.endsWith('-' + meta.id + '.jsonl')) {
        const parent = spawn.parent_thread_id
        if (!index.has(parent)) index.set(parent, [])
        index.get(parent).push({ file, id: meta.id, name: spawn.agent_nickname || spawn.agent_path || meta.id })
      }
      break
    }
  }
  const seen = new Set([root])
  async function children(parent) {
    const rows = []
    for (const agent of index.get(parent) || []) {
      if (seen.has(agent.id)) continue
      seen.add(agent.id)
      let status = 'Criado'
      let tokens
      for await (const event of records(agent.file)) {
        if (event.type !== 'event_msg') continue
        const p = event.payload
        if (p.type === 'task_started') status = 'Em andamento no último registro'
        if (p.type === 'task_complete') status = 'Turno concluído'
        if (p.type === 'turn_aborted') status = 'Turno interrompido'
        if (p.type === 'token_count' && p.info) tokens = p.info.last_token_usage?.total_tokens
      }
      const usage = Number.isFinite(tokens) ? ' · ' + tokens.toLocaleString('pt-BR') + ' tokens' : ''
      rows.push('<li>' + escape(agent.name) + ' · ' + status + usage + await children(agent.id) + '</li>')
    }
    return rows.length ? '<ul>' + rows.join('') + '</ul>' : ''
  }
  return await children(root) || '<p>Nenhum subagente de tarefa registrado nesta conversa.</p>'
}
