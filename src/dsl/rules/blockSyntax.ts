import { FENCE_OPEN } from '../parser.ts'
import { BLOCK_ALIASES, BLOCK_NAMES, BLOCKS } from '../schema/blocks.ts'
import { suggest } from '../suggest.ts'
import type { Diagnostic } from '../types.ts'
import type { Rule } from '../validate.ts'
import { didYouMean } from './helpers.ts'

const HEADING = /^##(\s|$)/

export const blockSyntaxRule: Rule = ({ text, ast }) => {
  const diagnostics: Diagnostic[] = ast.invalidHeadings.map((range) => ({
    ...range, severity: 'warning', code: 'heading-no-space',
    message: 'Это не заголовок раздела: после ## нужен пробел',
    fix: { label: 'Добавить пробел', replace: ' ', from: range.from + 2, to: range.from + 2 },
  }))

  for (const section of ast.sections) {
    for (const block of section.blocks) {
      if (!Object.hasOwn(BLOCKS, block.name)) {
        const suggestion = suggest(block.name, BLOCK_NAMES, BLOCK_ALIASES)
        diagnostics.push({
          ...block.nameRange, severity: 'error', code: 'unknown-block',
          message: suggestion
            ? `Неизвестный блок :::${block.name}. Возможно, вы имели в виду «:::${suggestion}»?`
            : `Неизвестный блок :::${block.name} — он покажется как обычный текст. Доступные блоки: ${AVAILABLE}`,
          fix: suggestion ? didYouMean(suggestion).fix : undefined,
        })
      }
      const { lines } = block

      if (!block.closeRange) {
        // Закрываем перед первым «проглоченным» заголовком, иначе — в конце документа
        const heading = block.name === 'code' ? undefined : lines.find((line) => HEADING.test(line.text))
        const at = heading ? heading.from : text.length
        const replace = heading ? ':::\n' : text.endsWith('\n') ? ':::\n' : '\n:::'
        diagnostics.push({
          ...block.openRange,
          severity: 'error',
          code: 'unclosed-fence',
          message: `Блок :::${block.name} не закрыт — всё, что ниже, попадёт в него. Добавьте строку ::: в конце блока`,
          fix: { label: 'Закрыть блок', replace, from: at, to: at },
        })
      }

      if (block.name === 'code') continue
      for (const line of lines) {
        if (!FENCE_OPEN.test(line.text)) continue
        diagnostics.push({
          from: line.from,
          to: line.from + line.text.trimEnd().length,
          severity: 'error',
          code: 'nested-fence',
          message: `Новый блок начинается внутри :::${block.name} — похоже, предыдущий блок не закрыт строкой :::`,
          fix: { label: 'Закрыть предыдущий блок', replace: ':::\n', from: line.from, to: line.from },
        })
      }
    }
  }

  return diagnostics
}
const AVAILABLE = BLOCK_NAMES.map((name) => `:::${name} (${BLOCKS[name].label.toLowerCase()})`).join(', ')
