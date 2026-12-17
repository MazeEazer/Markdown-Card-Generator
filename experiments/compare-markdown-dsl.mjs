import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve, relative, join } from 'node:path'
import { createServer } from 'vite'
import { rolldown } from 'rolldown'
import { buildSystemPrompt } from '../src/document/generation/prompt.ts'

const [mode, directory, pairedProtocol] = process.argv.slice(2)
if (!directory || !['prepare', 'render'].includes(mode)) throw new Error('node experiments/compare-markdown-dsl.mjs prepare|render DIRECTORY')
const output = resolve(directory)
const baseline = '8f0ce2b01ba946759f5a4583302f0295f57cbc55'
if (mode === 'prepare') {
  mkdirSync(output, { mode: 0o700 })
  const bundle = await rolldown({
    input: resolve('src/document/generation/generate.ts'),
    platform: 'node',
    plugins: [{
      name: 'frozen-baseline',
      load(id) {
        const path = relative(process.cwd(), id)
        if (!path.startsWith('src/document/')) return
        const code = execFileSync('git', ['show', baseline + ':' + path], { encoding: 'utf8' })
        return path.endsWith('/generate.ts') ? code + '\nexport { decodeModelDsl, buildSystemPrompt }; export { serializeDsl } from "../dsl.ts";' : code
      },
    }],
  })
  await bundle.write({ file: join(output, 'baseline.mjs'), format: 'esm' })
  await bundle.close()
  const stock = await import(join(output, 'baseline.mjs'))
  const prompts = { yaml: stock.buildSystemPrompt(), markdown: buildSystemPrompt() }
  const hashes = Object.fromEntries(Object.entries(prompts).map(([name, value]) => [name, createHash('sha256').update(value).digest('hex')]))
  if (!hashes.yaml.startsWith('acc134ca1acc')) throw new Error('Изменилась база сравнения.')
  const blocks = (path) => Array.from(readFileSync(path, 'utf8').matchAll(/^~~~text\n([\s\S]*?)\n~~~$/gm), ([, description]) => description)
  const protocol = pairedProtocol ?? 'experiments/MARKDOWN_DSL_PROTOCOL_2026-12-17.md'
  const descriptions = pairedProtocol ? blocks(protocol) : [...blocks('docs/DEMO_PROMPTS.md'), ...blocks(protocol)]
  if (descriptions.length !== 12 || descriptions.some((item) => item.length < 10 || item.length > 3000)) throw new Error('Проверьте выборку.')
  const candidate = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const protocolHash = createHash('sha256').update(readFileSync(protocol)).digest('hex')
  const manifest = { baseline, candidate, protocolHash, prompts, hashes, descriptions, model: stock.DEFAULT_MODEL, params: stock.GENERATION_PARAMS }
  writeFileSync(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ hashes, descriptions: descriptions.length, model: manifest.model }))
} else {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  try {
    const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
    const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
    for (const name of readdirSync(output).filter((name) => /^\d+-(yaml|markdown)\.json$/.test(name))) {
      const { result, dsl } = JSON.parse(readFileSync(join(output, name), 'utf8'))
      if (!result.document) continue
      writeFileSync(join(output, name.replace(/\.json$/, '.md')), dsl, { mode: 0o600 })
      writeFileSync(join(output, name.replace(/\.json$/, '.html')), exportHtml(result.document, resolveTheme(result.document)).html, { mode: 0o600 })
    }
  } finally {
    await vite.close()
  }
}
