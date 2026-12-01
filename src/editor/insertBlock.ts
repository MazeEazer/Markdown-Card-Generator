// «Добавить блок»: поля формы по схеме блока → разметка → место вставки и проверка валидатором.
import { z } from 'zod'
import { enumOptions } from '../dsl/schema/fields'
import { type BlockDefinition, BLOCKS, type BlockName } from '../dsl/schema/blocks'
import { oneLine } from '../dsl/serialize'
import type { Diagnostic } from '../dsl/types'
import { validate } from '../dsl/validate'
import { fieldMeta, lineContext } from './context'
import { advanceLine } from './language'

export interface FormField {
  key: string
  /** Подпись по-русски — описание поля из схемы */
  label: string
  required: boolean
  /** Подсказка в пустом поле — пример из схемы */
  placeholder: string
  /** Допустимые значения (icon) — выпадающий список */
  options: string[] | null
  /** Длинный текст — многострочное поле */
  multiline: boolean
}

const MULTILINE_KEYS = new Set(['description', 'content', 'text'])

function formFields(schema: z.ZodObject): FormField[] {
  return Object.entries(schema.shape as Record<string, z.ZodType>)
    .filter(([, field]) => !fieldMeta(field).deprecated)
    .map(([key, field]) => {
      const meta = fieldMeta(field)
      return {
        key,
        label: meta.description ?? key,
        required: !(field instanceof z.ZodOptional),
        placeholder: String(meta.examples?.[0] ?? ''),
        options: enumOptions(field),
        multiline: MULTILINE_KEYS.has(key),
      }
    })
}

export interface BlockForm {
  name: BlockName
  label: string
  description: string
  /** Атрибуты строки открытия (`:::code lang="js"`) */
  attrs: FormField[]
  /** Поля одного элемента; null — у блока нет элементов */
  item: FormField[] | null
  /** Как называется элемент: «Услуга», «Отзыв» */
  itemLabel: string
  /** Многострочное содержимое (часы, код): подсказка = строки примера */
  body: { placeholder: string; hint: string } | null
  /** Пояснение для блоков, внутри которых ничего писать не нужно */
  note: string | null
}

/** Описание формы для блока — целиком из схемы. */
export function blockForm(name: BlockName): BlockForm {
  const block: BlockDefinition = BLOCKS[name]
  const exampleBody = block.bodyExample
  const hasBody = exampleBody !== undefined
  return {
    name,
    label: block.label,
    description: block.description,
    attrs: block.attrs ? formFields(block.attrs) : [],
    item: block.item ? formFields(block.item) : null,
    itemLabel: (block.item?.meta() as { description?: string } | undefined)?.description ?? 'Элемент',
    body: hasBody ? { placeholder: exampleBody, hint: block.body ?? '' } : null,
    note: hasBody ? null : (block.body ?? null),
  }
}

export interface BlockValues {
  heading: string
  attrs: Record<string, string>
  items: Record<string, string>[]
  body: string
}

export const emptyValues = (form: BlockForm): BlockValues => ({
  heading: form.label,
  attrs: {},
  items: form.item ? [{}] : [],
  body: '',
})

const filled = (item: Record<string, string>) => Object.values(item).some((value) => value.trim() !== '')

/** Разметка блока по значениям формы — по тем же правилам, что serialize: одна строка на поле, пустые не пишем. */
export function blockMarkup(form: BlockForm, values: BlockValues): string {
  const attrs = form.attrs
    .filter((field) => values.attrs[field.key]?.trim())
    .map((field) => ` ${field.key}="${oneLine(values.attrs[field.key]).replace(/"/g, "'")}"`)
    .join('')
  const lines = [`:::${form.name}${attrs}`]
  const fields = form.item
  if (fields) {
    const items = values.items.filter(filled).map((item) =>
      fields.filter((field) => item[field.key]?.trim()).map((field) => `${field.key}: ${oneLine(item[field.key])}`).join('\n'),
    )
    if (items.length) lines.push(items.join('\n\n'))
  } else if (form.body && values.body.trim()) {
    // Строки кода и часов сохраняем как есть, только без пустых краёв
    lines.push(values.body.replace(/^\s*\n|\n\s*$/g, ''))
  }
  lines.push(':::')
  const heading = oneLine(values.heading)
  return (heading ? `## ${heading}\n` : '') + lines.join('\n')
}

/** Что мешает вставить: пустые обязательные поля в заполненных элементах, пустой блок. Пустой список — можно. */
export function missingRequired(form: BlockForm, values: BlockValues): string[] {
  const fields = form.item
  if (fields) {
    const items = values.items.filter(filled)
    // У :::map поле одно и необязательное — пустой блок допустим
    if (items.length === 0 && fields.some((field) => field.required)) {
      return [`Заполните хотя бы один элемент «${form.itemLabel}»`]
    }
    return items.flatMap((item, index) =>
      fields.filter((field) => field.required && !item[field.key]?.trim())
        .map((field) => `${form.itemLabel} ${index + 1}: заполните «${field.label}»`),
    )
  }
  if (form.body && !values.body.trim()) return ['Заполните содержимое блока']
  return []
}

/** После текущей строки, либо после закрытия шапки или блока. */
export function insertionPoint(text: string, pos: number): number {
  const { doc, line, state } = lineContext(text, pos)
  advanceLine(line.text, state)
  for (let i = line.number + 1; state.zone === 'frontmatter' || state.block !== null; i++) {
    if (i > doc.lines) return doc.length
    const next = doc.line(i)
    if (advanceLine(next.text, state) === 'delimiter') return next.to
  }
  return line.to
}

export interface Insertion {
  from: number
  insert: string
  /** Где окажется начало блока — туда ставим курсор */
  blockStart: number
  blockEnd: number
}

/** Вставка с пустыми строками вокруг блока — чтобы он не слипся с соседним текстом. */
export function insertBlock(text: string, pos: number, markup: string): Insertion {
  const from = insertionPoint(text, pos)
  const before = text.slice(0, from)
  const after = text.slice(from)
  const prefix = before === '' || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
  const suffix = after === '' ? '\n' : after === '\n' || after.startsWith('\n\n') ? '' : '\n'
  const blockStart = from + prefix.length
  return { from, insert: prefix + markup + suffix, blockStart, blockEnd: blockStart + markup.length }
}

/** Замечания валидатора к вставляемому блоку — в настоящем документе, с его шапкой и соседями. */
export function blockProblems(text: string, { from, insert, blockStart, blockEnd }: Insertion): Diagnostic[] {
  const result = text.slice(0, from) + insert + text.slice(from)
  return validate(result).filter((d) => d.from >= blockStart && d.from < blockEnd)
}
