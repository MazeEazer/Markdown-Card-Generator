// Офлайн. Вход — logs.jsonl выгрузки Supabase; выход — пара результатов на каждый запуск.
import { readFileSync } from 'node:fs'
import { processResponse } from '../src/dsl/generate.ts'
import type { BusinessName } from '../src/dsl/schema/frontmatter.ts'

interface ModelLog {
  run_id: string
  stage: string
  attempt: number
  prompt: string
  business?: BusinessName | null
  output: string | null
  finish_reason: string | null
  pipeline_version: string
  prompt_base_version: string
}

const path = process.argv[2]
if (!path) throw new Error('Укажите путь к logs.jsonl')
for (const line of readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
  const row = JSON.parse(line) as ModelLog
  const output = row.output
  if (row.stage !== 'model' || !output || row.finish_reason === 'blacklist') continue
  const run = (checkPhrases: boolean) => {
    const result = processResponse(output, row.prompt, { business: row.business ?? undefined, checkPhrases })
    return result.autofix ?? { diagnostics: result.model.diagnostics }
  }
  const withPhrases = run(true)
  const withoutPhrases = run(false)
  if (JSON.stringify(withPhrases) === JSON.stringify(withoutPhrases)) continue
  console.log(JSON.stringify({
    runId: row.run_id, attempt: row.attempt, prompt: row.prompt,
    pipelineVersion: row.pipeline_version, promptVersion: row.prompt_base_version,
    withPhrases, withoutPhrases,
  }))
}
