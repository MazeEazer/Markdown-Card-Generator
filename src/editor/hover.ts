// Справка при наведении: описание блока (`:::services`) или поля (`price:`) из схемы DSL.
import { type Extension, Facet, type Text } from '@codemirror/state'
import { hoverTooltip } from '@codemirror/view'
import { z } from 'zod'
import { enumOptions, unwrap } from '../dsl/schema/fields'
import { type BlockDefinition, BLOCKS, type BlockName } from '../dsl/schema/blocks'
import { contactsSchema, frontmatterSchema, linkSchema } from '../dsl/schema/frontmatter'
import { FENCE_OPEN } from '../dsl/parser'
import { blockDefinition, canonical, fieldMeta, lineContext, parentKey } from './context'

/** Кому сообщить, что справка показана: (блок или ключ поля, вид) — для журнала событий. */
export const hoverListener = Facet.define<(code: string, kind: 'block' | 'field') => void>()

interface HoverField {
  key: string
  required: boolean
  description: string
}

interface HoverInfo {
  /** Диапазон слова, над которым справка */
  from: number
  to: number
  title: string
  /** Абзацы описания */
  lines: string[]
  /** Поля блока — для справки по блоку */
  fields?: HoverField[]
  /** Что под курсором — для журнала: имя блока или ключ поля */
  code: string
  kind: 'block' | 'field'
}

/** Ключ в строке: отступ, необязательный «- » (элемент списка), ключ до двоеточия. */
const KEY_LINE = /^(\s*)(-\s+)?([A-Za-zА-Яа-яЁё][\wА-Яа-яЁё-]*)\s*:/

const isRequired = (schema: z.ZodType) => !(schema instanceof z.ZodOptional)

/** Поля объекта схемы для справки по блоку, без устаревших. */
function describeFields(schema: z.ZodObject): HoverField[] {
  return Object.entries(schema.shape as Record<string, z.ZodType>)
    .filter(([, field]) => !fieldMeta(field).deprecated)
    .map(([key, field]) => ({ key, required: isRequired(field), description: fieldMeta(field).description ?? '' }))
}

function blockInfo(name: BlockName, from: number, to: number): HoverInfo {
  const block: BlockDefinition = BLOCKS[name]
  const lines = [block.description]
  if (block.body) lines.push(block.body)
  return {
    from,
    to,
    title: `:::${name} — ${block.label}`,
    lines,
    fields: block.item ? describeFields(block.item) : undefined,
    code: name,
    kind: 'block',
  }
}

function fieldInfo(key: string, schema: z.ZodType, from: number, to: number): HoverInfo {
  const meta = fieldMeta(schema)
  const lines = [meta.description ?? '']
  // У тем, видов бизнеса и иконок варианты уже перечислены в описании (как в промпте, src/dsl/prompt.ts)
  const options = enumOptions(schema)
  if (options && !meta.description?.includes(options[0])) lines.push(`Значения: ${options.join(', ')}`)
  const example = meta.examples?.[0]
  if (example !== undefined && !options && !(unwrap(schema) instanceof z.ZodObject)) lines.push(`Пример: ${example}`)
  if (meta.deprecated) lines.push('Устаревшее поле — лучше не использовать.')
  return { from, to, title: `${key} — ${isRequired(schema) ? 'обязательное' : 'необязательное'} поле`, lines, code: key, kind: 'field' }
}

function schemaField(schema: z.ZodObject | null | undefined, key: string): z.ZodType | undefined {
  return schema && Object.hasOwn(schema.shape, key) ? schema.shape[key] : undefined
}

/** Справка для позиции `pos` текста `text`; null — справки нет (обычный текст, неизвестное слово). */
export function hoverInfoAt(text: string | Text, pos: number): HoverInfo | null {
  const { doc, line, state } = lineContext(text, pos)
  const column = pos - line.from

  if (state.zone !== 'frontmatter' && state.block === null) {
    const fence = line.text.match(FENCE_OPEN)
    if (!fence) return null
    const nameEnd = line.text.indexOf(fence[1], 3) + fence[1].length
    if (column > nameEnd || !blockDefinition(fence[1])) return null
    return blockInfo(fence[1] as BlockName, line.from, line.from + nameEnd)
  }

  const match = line.text.match(KEY_LINE)
  if (!match) return null
  const [, indent, dash = '', key] = match
  const keyStart = indent.length + dash.length
  const keyEnd = keyStart + key.length
  if (column < keyStart || column > keyEnd) return null
  const from = line.from + keyStart
  const to = line.from + keyEnd

  if (state.zone === 'frontmatter') {
    const parent = indent ? parentKey(doc, line.number) : null
    const schema = !indent ? frontmatterSchema : parent === 'contacts' ? contactsSchema : parent === 'links' ? linkSchema : undefined
    const field = schemaField(schema, indent ? key : canonical(key))
    return field ? fieldInfo(key, field, from, to) : null
  }

  // Поля элемента блока пишутся без отступа (как FIELD_LINE в src/dsl/sections.ts)
  const block = blockDefinition(state.block)
  const schema = !indent && !dash ? schemaField(block?.item, key) : undefined
  return schema ? fieldInfo(key, schema, from, to) : null
}

function render(info: HoverInfo): HTMLElement {
  const dom = document.createElement('div')
  dom.className = 'cm-dsl-hover'
  const title = document.createElement('div')
  title.className = 'cm-dsl-hover-title'
  title.textContent = info.title
  dom.append(title)
  for (const text of info.lines) {
    const p = document.createElement('p')
    p.textContent = text
    dom.append(p)
  }
  if (info.fields?.length) {
    const list = document.createElement('ul')
    for (const field of info.fields) {
      const item = document.createElement('li')
      const key = document.createElement('code')
      key.textContent = field.key
      item.append(key, `${field.required ? ' (обязательно)' : ''} — ${field.description}`)
      list.append(item)
    }
    const heading = document.createElement('p')
    heading.textContent = 'Поля элемента:'
    dom.append(heading, list)
  }
  return dom
}

export function dslHover(): Extension {
  return hoverTooltip((view, pos) => {
    const info = hoverInfoAt(view.state.doc, pos)
    if (!info) return null
    return {
      pos: info.from,
      end: info.to,
      above: true,
      create: (view) => {
        for (const listener of view.state.facet(hoverListener)) listener(info.code, info.kind)
        return { dom: render(info) }
      },
    }
  })
}
