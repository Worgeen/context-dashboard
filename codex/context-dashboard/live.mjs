import http from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const id = process.env.CODEX_THREAD_ID
if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id || '')) throw Error('Conversa sem identificador.')
const port = 20000 + createHash('sha256').update(id).digest().readUInt16BE() % 30000
const host = '127.0.0.1:' + port
const route = '/' + id
const url = 'http://' + host + route
if (process.argv.includes('--url')) {
  console.log(url)
  process.exit(0)
}
const page = await readFile(new URL('./live.html', import.meta.url))
const script = fileURLToPath(new URL('./dashboard.mjs', import.meta.url))
const run = promisify(execFile)
let pending
const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  if (req.headers.host !== host || req.method !== 'GET' || ![route, route+'/data'].includes(req.url)) {
    res.writeHead(404).end()
    return
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  if (req.url === route) {
    res.end(page)
    return
  }
  try {
    pending ??= run(process.execPath, [script, '--fragment'], { windowsHide: true, timeout: 15000 }).finally(() => { pending = undefined })
    res.end((await pending).stdout)
  } catch {
    res.writeHead(503).end('Aguardando a leitura da conversa…')
  }
})
server.on('error', async error => {
  if (error.code !== 'EADDRINUSE') throw error
  const response = await fetch(url)
  if (!response.ok || !(await response.text()).includes('id="dashboard-live"')) throw Error('Porta ocupada por outro processo.')
  console.log(url)
})
server.listen(port, '127.0.0.1', () => console.log(url))
