import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'vite'
import { stampGenerationRun } from '../src/document/generation/journal.ts'
import { ModelNotReachedError } from '../src/document/generation/generate.ts'
import { parseDsl } from '../src/document/dsl.ts'
import { convertStoredDsl } from './legacy/siteDsl.ts'
import { handleGenerate } from '../supabase/functions/generate-site/handler.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const live = process.argv.includes('--live')
const port = Number(process.env.MD_CARD_DEMO_PORT ?? 4174)
const origin = 'http://127.0.0.1:' + port
const user = { id: '11111111-1111-4111-8111-111111111111', email: 'local@example.invalid' }
const session = { access_token: 'offline-access', refresh_token: 'offline-refresh', expires_at: Math.floor(Date.now()/1000)+86400, user }
const [sample, tea] = Array.from(readFileSync(root + 'docs/DSL.md', 'utf8').matchAll(/~~~~markdown\n([\s\S]*?)~~~~/g), ([, source]) => source)
const fixture = {
  id: '22222222-2222-4222-8222-222222222222', name: parseDsl(sample).document.name,
  user_id: user.id, dsl: sample, theme: 'auto',
  created_at: new Date().toISOString(), updated_at: new Date().toISOString(), public_url: null,
}
const db = new DatabaseSync(process.env.MD_CARD_DEMO_DB ?? root + 'demo-db.local')
db.exec('CREATE TABLE IF NOT EXISTS sites (id TEXT PRIMARY KEY, dsl TEXT NOT NULL, payload TEXT NOT NULL)')
const save = (site) => db.prepare('INSERT INTO sites VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET dsl=excluded.dsl,payload=excluded.payload')
  .run(site.id, site.dsl, JSON.stringify(site))
const get = (id) => {
  const row = db.prepare('SELECT payload FROM sites WHERE id=?').get(id)
  return row && JSON.parse(row.payload)
}
if (!get(fixture.id)) save(fixture)

const archived = root + 'experiments/results/md-card-3-release/raw/02-r1-'
const hasArchive = !live && existsSync(archived + 'input.txt') && existsSync(archived + 'gigachat-1.md')
const description = live ? '' : hasArchive ? readFileSync(archived + 'input.txt', 'utf8').trim() :
  readFileSync(root + 'docs/DEMO_PROMPTS.md', 'utf8').split('~~~text\n').at(-1).split('\n~~~')[0]
const raw = live ? '' : hasArchive ?
  convertStoredDsl({ dsl: readFileSync(archived + 'gigachat-1.md', 'utf8'), document: null, markdown: null, sourceFormat: 'yaml-dsl' }) : tea
function askLive(...args) {
  return new Promise((resolve, reject) => {
    const child = spawn('deno', ['run', '--quiet', '--env-file=.env.tatnet.local',
      '--allow-env=GIGACHAT_AUTH_KEY,GIGACHAT_SCOPE,GIGACHAT_CA_CERT_B64',
      '--allow-read=certs/russian_trusted_ca_bundle.pem',
      '--allow-net=ngw.devices.sberbank.ru:9443,api.giga.chat:443', 'scripts/demo-gigachat.ts'],
    { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] })
    let output = ''
    child.stdout.on('data', (chunk) => { output += chunk })
    const unavailable = (message) => reject(new ModelNotReachedError(message, 'unavailable'))
    child.stdin.on('error', (error) => unavailable(error.message))
    child.on('error', (error) => unavailable(error.message))
    child.on('close', (code) => {
      if (code !== 0) return unavailable('Локальный адаптер Deno завершился с ошибкой.')
      try {
        const { reply, error } = JSON.parse(output)
        if (!error) return resolve(reply)
        if (error.reason) return reject(new ModelNotReachedError(error.message, error.reason))
        reject(new Error(error.message))
      } catch {
        unavailable('Некорректный ответ локального адаптера Deno.')
      }
    })
    child.stdin.end(JSON.stringify(args))
  })
}
const published = new Map()
const runs = new Map()
async function read(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString())
}

const vite = await createServer({
  root, envDir: false,
  define: {
    'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(origin),
    'import.meta.env.VITE_SUPABASE_ANON_KEY': '"offline-anon"',
    'import.meta.env.VITE_TATNET_GENERATE_URL': JSON.stringify(origin + '/local/generate'),
    'import.meta.env.VITE_TATNET_PUBLISH_URL': JSON.stringify(origin + '/local/publish'),
  },
  server: { host: '127.0.0.1', port, strictPort: true, ws: false },
  plugins: [{
    name: 'md-card-local-fixtures',
    transformIndexHtml() {
      return [{ tag: 'script', injectTo: 'head-prepend',
        children: 'localStorage.setItem("sb-127-auth-token", ' + JSON.stringify(JSON.stringify(session)) + ')' }]
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, origin)
        const json = (body, status = 200) => {
          res.writeHead(status, { 'content-type': 'application/json;charset=utf-8' })
          res.end(JSON.stringify(body))
        }
        try {
          if (url.pathname === '/auth/v1/user') return json(user)
          if (url.pathname === '/auth/v1/logout') return json({})
          if (url.pathname === '/rest/v1/generation_runs') return json(runs.get(url.searchParams.get('run_id')?.slice(3)) ?? null)
          if (url.pathname === '/rest/v1/sites') {
            const id = url.searchParams.get('id')?.slice(3)
            if (req.method === 'GET') {
              const sites = id ? [get(id)].filter(Boolean)
                : db.prepare('SELECT payload FROM sites ORDER BY rowid DESC').all().map(({ payload }) => JSON.parse(payload))
              return json(sites)
            }
            if (req.method === 'DELETE') {
              db.prepare('DELETE FROM sites WHERE id=?').run(id)
              return json({ id })
            }
            const values = await read(req)
            if (req.method === 'POST') {
              const site = { ...fixture, ...values, id: values.id ?? crypto.randomUUID() }
              if (get(site.id)) return json({ code: '23505', message: 'Сайт уже существует' }, 409)
              await save(site)
              return json(site, 201)
            }
            const site = await get(id)
            if (!site) return json({ message: 'Сайт отсутствует' }, 404)
            Object.assign(site, values)
            await save(site)
            return json(site)
          }
          if (url.pathname === '/local/demo') return json({ mode: live ? 'live' : 'replay', description, siteName: live ? undefined : parseDsl(raw).document.name })
          if (url.pathname === '/local/generate') {
            const values = await read(req)
            if (!live && values.description?.trim() !== description) return json({error: 'Для демонстрации используйте описание со страницы /local/demo'}, 400)
            const response = await handleGenerate(new Request(url, { method: 'POST', headers: req.headers, body: JSON.stringify(values) }), {
              getUserId: async () => user.id, siteBelongsToUser: async () => true, countRuns: async () => 0,
              insertLogs: async (run) => { runs.set(run.run_id, stampGenerationRun(run)) },
              askGigaChat: live ? askLive : async () => ({ text: raw }), params: {}, dailyLimit: 20, unlimitedUsers: new Set(),
            })
            return json(await response.json(), response.status)
          }
          if (url.pathname === '/local/publish') {
            const { siteId, html } = await read(req)
            const site = await get(siteId)
            if (!site) return json({ error: 'Сайт отсутствует' }, 404)
            published.set(siteId, html)
            site.public_url = origin + '/local/site/' + siteId
            await save(site)
            return json({ url: site.public_url })
          }
          if (url.pathname.startsWith('/local/site/')) {
            const html = published.get(url.pathname.split('/').at(-1))
            if (!html) return json({ error: 'Сайт отсутствует' }, 404)
            res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' })
            return res.end(html)
          }
          next()
        } catch (error) {
          json({ message: error.message }, 500)
        }
      })
    },
  }],
})
await vite.listen()
console.log(origin + '/?create=ai' + (live ? ' — GigaChat' : ' — архивный ответ, описание в /local/demo'))
