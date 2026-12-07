import { markdown } from '../dsl.ts'
import { sectionSchema } from '../schema/document.ts'
import { validateSection } from '../validate.ts'
import { decodeModelDsl, repairModelDsl } from './decode.ts'
import { buildBlockPrompt } from './prompt.ts'

export type RepairStrategy = 'full' | 'single' | 'batch'

const types = new Set(['header', ...sectionSchema.options.map(({ shape }) => shape.type.value)])
const neutralHeader = ':::header\nname: "Проверка"\n:::\n\n'

function spans(source: string) {
  return markdown.parse(source).children.map((node) => {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (node.type !== 'containerDirective' || start === undefined || end === undefined || !types.has(node.name)) return null
    const raw = source.slice(start, end)
    const fence = /^:{3,}/.exec(raw)?.[0]
    if (!fence || !new RegExp(`\\r?\\n${fence}:*[ \\t]*$`).test(raw) ||
        node.children.some((child) => child.type === 'containerDirective' &&
          source.slice(child.position?.start.offset, child.position?.end.offset).startsWith(fence))) return null
    return { type: node.name, start, end, raw, line: node.position?.start.line ?? 1 }
  })
}

export function planBlockRepair(source: string, description: string, strategy: RepairStrategy) {
  if (strategy === 'full') return
  const original = markdown.parse(source).children
  const local = repairModelDsl(source)
  source = local?.source ?? source
  const blocks = spans(source)
  if (original.length !== blocks.length || original.some((node, index) =>
    node.type !== 'containerDirective' || node.name !== blocks[index]?.type)) return
  if (blocks[0]?.type !== 'header' || blocks.some((block, index) => !block || index > 0 && block.type === 'header')) return
  const targets = blocks.flatMap((block, index) => {
    if (!block) return []
    const decoded = decodeModelDsl(block.type === 'header' ? block.raw : neutralHeader + block.raw, description)
    const diagnostics = decoded.ok
      ? decoded.document.sections.flatMap((section) => validateSection(section).filter(({ severity }) => severity === 'error'))
      : decoded.diagnostics
    return diagnostics.length ? [{ ...block, index, line: original[index].position?.start.line ?? block.line, diagnostics }] : []
  })
  // «По одному» ограничено двумя исправлениями. Для большего числа нужен полный повтор.
  if (!targets.length || strategy === 'single' && targets.length > 2) return
  // По одному типу в пакетном ответе невозможно распознать перестановку.
  if (strategy === 'batch' && new Set(targets.map(({ type }) => type)).size !== targets.length) return
  const groups = strategy === 'single' ? targets.map((block) => [block]) : [targets]
  const context = blocks.map((block, index) => `№${index + 1} ${block?.type}`).join(', ')
  const header = blocks[0]
  const headerContext = targets.some(({ index }) => index === 0) ? '' : header.raw.slice(0, 1000)
  const contextLine = headerContext ? `\nШапка для контекста (не возвращай её):\n${headerContext}\n` : ''
  return {
    source,
    localCodes: local?.codes ?? [],
    groups: groups.map((group) => ({
      targets: group,
      system: buildBlockPrompt(group.map(({ type }) => type)),
      request: `Описание бизнеса:\n${description}\n\nПорядок блоков: ${context}\n${contextLine}\n` +
        group.map(({ index, line, raw, diagnostics, type }) => {
          const prefix = type === 'header' ? 0 : neutralHeader.split('\n').length - 1
          const messages = diagnostics.map(({ message }) =>
            message.replace(/^Строка (\d+):/, (_, n) => `Строка ${line + Number(n) - prefix - 1}:`))
          return `Блок №${index + 1}, строка ${line}:\n${raw}\nДиагностика: ${messages.join(' | ')}`
        }).join('\n\n'),
    })),
  }
}

export function readReplacements(output: string, targets: { type: string; start: number; end: number }[]) {
  const cleaned = output.trim()
  const repaired = repairModelDsl(cleaned)
  const source = repaired?.source ?? cleaned
  const blocks = spans(source)
  if (blocks.length !== targets.length || blocks.some((block, index) => !block || block.type !== targets[index].type)) return
  return { codes: repaired?.codes ?? [], changes: targets.map((target, index) => ({
    ...target, raw: blocks[index]!.raw,
  })) }
}

export function replaceBlocks(source: string, changes: { start: number; end: number; raw: string }[]) {
  for (const { start, end, raw } of [...changes].sort((a, b) => b.start - a.start)) {
    source = source.slice(0, start) + raw + source.slice(end)
  }
  return source
}
