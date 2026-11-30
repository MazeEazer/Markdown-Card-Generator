import { isMap, isScalar, isSeq } from 'yaml'
import { z } from 'zod'
import type { BlockFieldNode, BlockNode, FrontmatterNode, FrontmatterField } from '../ast.ts'
import { yamlFields, yamlValue } from '../frontmatter.ts'
import { AMENITY_ALIASES, AMENITY_KEYS } from '../schema/amenities.ts'
import { enumOptions, unwrap } from '../schema/fields.ts'
import { BLOCKS, type BlockName } from '../schema/blocks.ts'
import { CONTACT_ALIASES, CONTACT_NAMES, contactsSchema, FRONTMATTER_ALIASES, frontmatterSchema, linkSchema } from '../schema/frontmatter.ts'
import { suggest } from '../suggest.ts'
import type { Diagnostic, DiagnosticFix, Range } from '../types.ts'
import { checkItemDetail } from './blockDetails.ts'
import { lineAt } from '../position.ts'
import { didYouMean, type TextField } from './helpers.ts'

/** Похоже на адрес сайта без https:// — `example.ru`, `t.me/ivan`. */
const BARE_DOMAIN = /^[\w-]+(\.[\w-]+)+(\/\S*)?$/

function explain(key: string, value: unknown, schema: z.ZodType): { message: string; fix?: DiagnosticFix } {
  const inner = unwrap(schema)
  const options = enumOptions(inner)

  if (options) {
    const shown = typeof value === 'string' ? value : JSON.stringify(value)
    const normalized = typeof value === 'string' ? value.split('#')[0].trim().toLowerCase() : ''
    const message = `Значение «${shown}» не подходит для поля «${key}».`
    if (options.includes(normalized)) {
      return { message: `${message} Нужно писать маленькими буквами: ${normalized}`, fix: didYouMean(normalized).fix }
    }
    // primary называет способ связи — понимаем «tg», «ватсап» и т.п.
    const suggestion = suggest(normalized, options, key === 'primary' ? CONTACT_ALIASES : {})
    if (suggestion) {
      const { hint, fix } = didYouMean(suggestion)
      return { message: `${message} ${hint}`, fix }
    }
    return { message: `${message} Можно: ${options.join(', ')}` }
  }
  if (typeof value === 'object') {
    return { message: `Поле «${key}» должно быть одной строкой текста` }
  }
  if (inner instanceof z.ZodURL) {
    const text = String(value)
    return {
      message: `Ссылка в поле «${key}» должна начинаться с https://`,
      fix: BARE_DOMAIN.test(text) ? { label: `Заменить на https://${text}`, replace: `https://${text}` } : undefined,
    }
  }
  if (inner instanceof z.ZodEmail) {
    return { message: `Адрес почты в поле «${key}» записан с ошибкой — нужен вид name@example.ru` }
  }
  return { message: `Значение поля «${key}» не подходит: ${(inner.description ?? '').toLowerCase()}` }
}

function checkValue(key: string, value: unknown, schema: z.ZodType | undefined, range: Range | null): Diagnostic[] {
  if (!schema || !range || value === undefined || value === '') return []
  if (schema.safeParse(value).success) return []
  return [{ ...range, severity: 'warning', code: 'invalid-value', ...explain(key, value, schema) }]
}

/** Поле элемента блока, которого нет в схеме. Частый случай — продолжение текста, начавшееся со «слова:». */
function unknownBlockField(field: BlockFieldNode, previous: boolean, text: string, block: string, known: string[]): Diagnostic {
  const base = { ...field.keyRange, severity: 'warning' as const, code: 'unknown-field' }
  const lineText = text.slice(field.keyRange.from, lineAt(text, field.keyRange.from).to)

  const suggestion = suggest(field.key, known)
  if (suggestion) {
    const { hint, fix } = didYouMean(suggestion)
    return { ...base, message: `Неизвестное поле «${field.key}» в блоке :::${block}. ${hint}`, fix }
  }

  if (previous) {
    const startsWithLink = /^https?:\/\//i.test(lineText)
    return {
      ...base,
      message: startsWithLink
        ? 'Ссылка в начале строки читается как поле и пропадёт с сайта. Перенесите её в конец предыдущей строки'
        : `Строка «${lineText}» читается как неизвестное поле «${field.key}» — этот текст пропадёт с сайта. Если это продолжение предыдущего текста, присоедините строку к нему. Возможные поля: ${known.join(', ')}`,
    }
  }

  return {
    ...base,
    message: `Неизвестное поле «${field.key}» в блоке :::${block} — оно не попадёт на сайт. Возможные поля: ${known.join(', ')}`,
  }
}

export interface CheckedFields {
  root: Map<string, TextField>
  contacts: Map<string, TextField>
}

function checkYamlFields(
  pairs: FrontmatterField[], offset: number, schema: z.ZodObject, where: string, fields: CheckedFields, aliases?: Record<string, string>,
): Diagnostic[] {
  const shape = schema.shape as Record<string, z.ZodType>
  const known = Object.keys(shape)
  const root = schema === frontmatterSchema
  const map = root ? fields.root : schema === contactsSchema ? fields.contacts : null

  return pairs.flatMap((pair): Diagnostic[] => {
    const scalar = isScalar(pair.node) ? yamlValue(pair.node) : undefined
    if (map && pair.valueRange && scalar !== undefined && typeof scalar !== 'object') {
      const text = String(scalar).trim()
      if (text) map.set(pair.key, { value: text, valueRange: pair.valueRange })
    }

    if (!Object.hasOwn(shape, pair.key)) {
      const base = { ...pair.keyRange, severity: 'warning' as const, code: 'unknown-field' }
      const suggestion = suggest(pair.key, known, aliases)
      if (suggestion) {
        const { hint, fix } = didYouMean(suggestion)
        return [{ ...base, message: `Неизвестное поле «${pair.key}» ${where}. ${hint}`, fix }]
      }
      const contact = root ? suggest(pair.key, CONTACT_NAMES, CONTACT_ALIASES) : null
      const message = contact
        ? `Мессенджеры и соцсети пишутся внутри contacts, например:\ncontacts:\n  ${contact}: …`
        : `Неизвестное поле «${pair.key}» ${where} — оно не попадёт на сайт. Возможные поля: ${known.join(', ')}`
      return [{ ...base, message }]
    }
    if (!pair.valueRange || (root && pair.key === 'accent')) return []
    if (root && pair.key === 'contacts' && isMap(pair.node)) {
      return checkYamlFields(yamlFields(pair.node, offset), offset, contactsSchema, 'в contacts', fields, CONTACT_ALIASES)
    }
    if (root && pair.key === 'links' && isSeq(pair.node)) {
      return pair.node.items.flatMap((link) => checkYamlFields(yamlFields(link, offset), offset, linkSchema, 'в ссылке', fields))
    }
    if (root && (pair.key === 'links' || pair.key === 'contacts')) {
      return [{
        ...pair.valueRange, severity: 'warning', code: 'invalid-value',
        message: pair.key === 'contacts'
          ? 'Контакты пишутся списком с новой строки, например:\ncontacts:\n  telegram: barber_ivan'
          : 'Ссылки пишутся списком: каждая с новой строки, начиная с «- label: …»',
      }]
    }
    return checkValue(pair.key, isScalar(pair.node) ? scalar : yamlValue(pair.node), shape[pair.key], pair.valueRange)
  })
}

export function checkBlockFields(block: BlockNode, text: string, serviceTitles: Set<string>): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  if (!Object.hasOwn(BLOCKS, block.name)) return []
  const schema = BLOCKS[block.name as BlockName].item
  if (!schema) return []
  const duplicates = block.name === 'services' ? serviceTitles : new Set<string>()
  const shape = schema.shape as Record<string, z.ZodType>
  const keys = Object.keys(shape)
  const required = keys.filter((key) => !(shape[key] instanceof z.ZodOptional))
  for (const element of block.items) {
    const seen = new Set<string>()
    for (const [index, field] of element.fields.entries()) {
      const key = field.key
      if (!Object.hasOwn(shape, key)) {
        diagnostics.push(unknownBlockField(field, index > 0, text, block.name, keys))
        continue
      }
      const repeated = seen.has(key)
      if (repeated) {
        diagnostics.push({
          ...field.keyRange, severity: 'warning', code: 'duplicate-field',
          message: `Поле «${key}» уже есть в этом элементе — первое значение пропадёт. Если это следующий элемент, отделите его пустой строкой`,
        })
      }
      seen.add(key)
      if (block.name === 'amenities' && key === 'key') {
        if (field.value && !shape[key].safeParse(field.value).success) {
          const suggestion = suggest(field.value, AMENITY_KEYS, AMENITY_ALIASES)
          const { hint, fix } = suggestion ? didYouMean(suggestion) : { hint: `Можно: ${AMENITY_KEYS.join(', ')}`, fix: undefined }
          diagnostics.push({
            ...field.valueRange, severity: 'error', code: 'amenity-unknown-key',
            message: `Неизвестное удобство «${field.value}». ${hint}`, fix,
          })
          continue
        }
      } else {
        diagnostics.push(...checkValue(key, field.value, shape[key], field.valueRange))
      }
      const detail = !repeated && checkItemDetail(block.name, field, duplicates)
      if (detail) diagnostics.push(detail)
    }
    for (const range of element.stray) {
      diagnostics.push({
        ...range, severity: 'warning', code: 'stray-text',
        message: `Текст без названия поля не попадёт на сайт. Начните строку с поля, например «${keys[0]}: …»`,
      })
    }
    if (!element.fields.length) continue
    for (const key of required) {
      if (seen.has(key)) continue
      diagnostics.push({
        ...lineAt(text, element.from), severity: 'warning', code: 'missing-item-field',
        message: `В элементе блока :::${block.name} нет поля «${key}» (${(shape[key].description ?? '').toLowerCase()})`,
      })
    }
  }
  return diagnostics
}

export function checkHeaderFields(frontmatter: FrontmatterNode | null): { fields: CheckedFields; diagnostics: Diagnostic[] } {
  const fields = { root: new Map<string, TextField>(), contacts: new Map<string, TextField>() }
  const header = frontmatter && !frontmatter.yaml.errors.length
    ? checkYamlFields(frontmatter.fields, frontmatter.yamlFrom, frontmatterSchema, 'в шапке', fields, FRONTMATTER_ALIASES)
    : []
  return { fields, diagnostics: header }
}
