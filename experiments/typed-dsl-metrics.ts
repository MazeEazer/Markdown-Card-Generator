// Метрики прототипа: объём кода, EBNF и системного промпта. Сети нет.
import { readFileSync } from 'node:fs'
import { buildSystemPrompt, DSL_EXAMPLE } from '../src/document/generation/prompt.ts'
import { buildTypedSystemPrompt, TYPED_DSL_EXAMPLE } from './typed-prompt.ts'

const files = [
  'src/document/dsl.ts',
  'src/document/typedDsl.ts',
  'src/document/generation/normalize.ts',
  'src/document/generation/blocks.ts',
  'src/document/generation/decode.ts',
  'src/document/generation/generate.ts',
  'src/document/generation/prompt.ts',
]

function measure(path: string) {
  const source = readFileSync(path, 'utf8')
  const lines = source.split('\n')
  return {
    lines: lines.length - (source.endsWith('\n') ? 1 : 0),
    nonblank: lines.filter((line) => line.trim()).length,
    code: lines.filter((line) => line.trim() && !line.trim().startsWith('//')).length,
    bytes: Buffer.byteLength(source),
  }
}

const current = buildSystemPrompt()
const typed = buildTypedSystemPrompt()
console.log(JSON.stringify({
  code: Object.fromEntries(files.map((path) => [path, measure(path)])),
  prompt: {
    current: { chars: current.length, bytes: Buffer.byteLength(current), lines: current.split('\n').length },
    typed: { chars: typed.length, bytes: Buffer.byteLength(typed), lines: typed.split('\n').length },
    example: { current: DSL_EXAMPLE.length, typed: TYPED_DSL_EXAMPLE.length },
  },
}, null, 2))
