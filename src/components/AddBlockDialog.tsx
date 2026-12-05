import { useState } from 'react'
import { z } from 'zod'
import { BLOCKS, BLOCK_NAMES, type BlockDefinition } from '../dsl/schema/blocks'
import { contactsSchema, frontmatterSchema, linkSchema } from '../dsl/schema/frontmatter'
import { formatHoursLine, parseHoursLine } from '../dsl/domain/hours'
import { parsePrice } from '../dsl/domain/price'
import { validateSection } from '../dsl/validate'
import { sectionSchema, type SectionJson } from '../dsl/schema/document'
import type { HoursRow } from '../dsl/domain/hours'

export const input = 'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-zinc-700 dark:bg-zinc-950 dark:scheme-dark'
export const button = 'rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800 disabled:opacity-40'
export const applyButton = 'rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700'
const days = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

type Fields = Record<string, string>

export function trimFields(values: Fields): Fields {
  const entries: [string, string][] = []
  for (const [key, value] of Object.entries(values)) {
    const trimmed = value.trim()
    if (trimmed) entries.push([key, trimmed])
  }
  return Object.fromEntries(entries)
}

const sectionNames = { text: 'Текст', table: 'Таблица', ...Object.fromEntries(BLOCK_NAMES.map((key) => [key, BLOCKS[key].label])) } as Record<SectionJson['type'], string>

function PriceInput({ value, change }: { value: string; change: (value: string) => void }) {
  const price = parsePrice(value)
  const range = value.split(/[–-]/)
  let mode = ''
  if (/^бесплатно/i.test(value)) mode = 'free'
  else if (/договор/i.test(value)) mode = 'negotiable'
  else if (range.length > 1) mode = 'range'
  else if (/^от /i.test(value)) mode = 'from'
  else if (value) mode = 'fixed'
  const from = price ? String(price.from) : range[0].replace(/^от /i, '').trim()
  const to = price?.to?.toString() ?? range[1] ?? ''
  function update(mode: string, from: string, to: string) {
    switch (mode) {
      case 'free': return change('бесплатно')
      case 'negotiable': return change('по договорённости')
      case 'range': return change(`${from}–${to}`)
      case 'from': return change(`от ${from}`)
      case 'fixed': return change(from || ' ')
      default: return change('')
    }
  }
  return <div className="space-y-1">
    <select aria-label="Формат цены" className={input} value={mode} onChange={(e) => update(e.target.value, from, to)}>
      <option value="">Без цены</option><option value="fixed">Фиксированная</option><option value="from">От суммы</option>
      <option value="range">Диапазон</option><option value="free">Бесплатно</option><option value="negotiable">По договорённости</option>
    </select>
    {['fixed', 'from', 'range'].includes(mode) && <input aria-label="Сумма" type="number" min="0" step="1" required className={input} value={from} onChange={(e) => update(mode, e.target.value, to)} />}
    {mode === 'range' && <input aria-label="Верхняя граница" type="number" min={from || '0'} step="1" required className={input} value={to} onChange={(e) => update(mode, from, e.target.value)} />}
  </div>
}

function SchemaFields({ schema, values, change, validate }: { schema: z.ZodObject; values: Fields; change: (values: Fields) => void; validate?: (key: string, value: string) => string | null }) {
  return <div className="space-y-2">{Object.entries(schema.shape).map(([key, field]) => {
    const element = field instanceof z.ZodOptional ? field.unwrap() : field
    const meta = element.meta()
    if (meta?.deprecated || element instanceof z.ZodObject || element instanceof z.ZodArray) return null
    const options = element instanceof z.ZodEnum ? element.options.filter((value) => typeof value === 'string') : null
    const value = values[key] ?? ''
    const label = key === 'theme' ? 'Тема оформления' : key === 'currency' ? 'Валюта' : meta?.description ?? key
    const example = Array.isArray(meta?.examples) ? meta.examples[0] : undefined
    const set = (next: string) => change({ ...values, [key]: next })
    const props = { value, className: input, required: !(field instanceof z.ZodOptional), onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => set(e.target.value) }
    const error = value.trim() && (validate?.(key, value.trim()) ??
      (!field.safeParse(value.trim()).success ? `Проверьте значение. Пример: ${String(example ?? label)}` : null))
    return <div key={key} className="text-sm">
      {key === 'price' ? <><div>Цена</div><PriceInput value={value} change={set} /></> : <label>
        <span className="block font-medium">{label}</span>
        {options ? <select {...props}><option value="">—</option>{options.map((option) => <option key={option}>{option}</option>)}</select>
          : ['description', 'content', 'text'].includes(key) ? <textarea {...props} rows={2} />
          : <input {...props} type={key === 'email' ? 'email' : ['phone', 'whatsapp'].includes(key) ? 'tel' : 'text'} placeholder={String(example ?? '')} />}
      </label>}
      {error && <p className="text-red-600">{error}</p>}
    </div>
  })}</div>
}

function ItemFields({ schema, items, change, label }: { schema: z.ZodObject; items: Fields[]; change: (items: Fields[]) => void; label: string }) {
  return <div className="space-y-2">
    {items.map((item, index) => <fieldset key={index} className="min-w-0 rounded-lg border border-zinc-200 p-3 dark:border-zinc-700">
      <legend>{label} {index + 1}</legend>
      <SchemaFields schema={schema} values={item} change={(next) => change(items.map((entry, i) => i === index ? next : entry))} />
      <button type="button" className={button + ' mt-2'} onClick={() => change(items.filter((_, i) => i !== index))}>Удалить</button>
    </fieldset>)}
    <button type="button" className={button} onClick={() => change([...items, {}])}>Добавить · {label}</button>
  </div>
}

function HoursFields({ rows, change }: { rows: HoursRow[]; change: (rows: HoursRow[]) => void }) {
  return <div className="space-y-2">
    {rows.map((row, index) => {
      const set = (patch: Partial<HoursRow>) => change(rows.map((entry, i) => i === index ? { ...row, ...patch } : entry))
      return <fieldset key={index} className="min-w-0 space-y-2 rounded-lg border border-zinc-200 p-2.5 dark:border-zinc-700">
        <legend>Расписание {index + 1}</legend>
        <div className="flex flex-wrap gap-1">{days.map((day, i) => {
          const selected = row.days.includes(i)
          return <button key={day} type="button" aria-pressed={selected}
            className="size-8 rounded-md border border-zinc-300 text-xs font-medium hover:bg-zinc-100 aria-pressed:border-indigo-600 aria-pressed:bg-indigo-600 aria-pressed:text-white dark:border-zinc-700 dark:hover:bg-zinc-800 dark:aria-pressed:border-indigo-500 dark:aria-pressed:bg-indigo-600"
            onClick={() => set({ days: selected ? row.days.filter((n) => n !== i) : [...row.days, i].sort() })}>{day}</button>
        })}</div>
        <select aria-label="Режим работы" className={input} value={row.closed ? 'closed' : row.allDay ? 'allDay' : 'interval'} onChange={(e) => set({ closed: e.target.value === 'closed', allDay: e.target.value === 'allDay' })}>
          <option value="interval">Часы работы</option><option value="closed">Выходной</option><option value="allDay">Круглосуточно</option>
        </select>
        {!row.closed && !row.allDay && <div className="flex gap-2">
          {(['open', 'close'] as const).map((field) => <div key={field}><label>{field === 'open' ? 'Открытие' : 'Закрытие'}
            <input type="time" className={input} value={row[field] === '24:00' ? '00:00' : row[field] ?? ''} required onChange={(e) => set({ [field]: e.target.value })} /></label>
            <label className="block"><input type="checkbox" checked={row[field] === '24:00'} onChange={(e) => set({ [field]: e.target.checked ? '24:00' : '00:00' })} /> 24:00</label>
          </div>)}
        </div>}
        <button type="button" className={button} onClick={() => change(rows.filter((_, i) => i !== index))}>Удалить</button>
      </fieldset>
    })}
    <button type="button" className={button} onClick={() => change([...rows, { days: [], open: '09:00', close: '18:00' }])}>Добавить расписание</button>
  </div>
}

function TableFields({ headers, rows, change }: { headers: string[]; rows: string[][]; change: (headers: string[], rows: string[][]) => void }) {
  return <div className="space-y-2 overflow-auto">
    {[headers, ...rows].map((row, i) => <div key={i} className="flex gap-1">
      {headers.map((_, j) => <div key={j} className="min-w-24">
        <input aria-label={i ? `Строка ${i}, столбец ${j + 1}` : `Столбец ${j + 1}`} className={input} value={row[j] ?? ''} onChange={(e) => {
          const next = headers.map((_, k) => k === j ? e.target.value : row[k] ?? '')
          if (i === 0) change(next, rows)
          else change(headers, rows.map((entry, k) => k === i - 1 ? next : entry))
        }} />
        {i === 0 && <button type="button" className={button} disabled={headers.length === 1} onClick={() => change(headers.filter((_, k) => k !== j), rows.map((entry) => entry.filter((_, k) => k !== j)))}>Удалить столбец</button>}
      </div>)}
      {i > 0 && <button type="button" className={button} onClick={() => change(headers, rows.filter((_, k) => k !== i - 1))}>Удалить строку</button>}
    </div>)}
    <button type="button" className={button} onClick={() => change([...headers, ''], rows)}>Добавить столбец</button>{' '}
    <button type="button" className={button} onClick={() => change(headers, [...rows, headers.map(() => '')])}>Добавить строку</button>
  </div>
}

export function HeaderFields({ values, contacts, links, change, validate }: { values: Fields; contacts: Fields; links: Fields[]; change: (values: Fields, contacts: Fields, links: Fields[]) => void; validate: (key: string, value: string) => string | null }) {
  return <>
    <SchemaFields schema={frontmatterSchema.omit({ accent: true })} validate={validate} values={values} change={(next) => change(next, contacts, links)} />
    <h3 className="font-medium">Контакты</h3>
    <SchemaFields schema={contactsSchema} validate={validate} values={contacts} change={(next) => change(values, next, links)} />
    <h3 className="font-medium">Ссылки</h3>
    <ItemFields schema={linkSchema} label="Ссылка" items={links} change={(next) => change(values, contacts, next)} />
  </>
}

export function AddBlockDialog({ initial, onSave, onClose }: { initial?: SectionJson; onSave: (section: SectionJson) => string | undefined; onClose: () => void }) {
  const [type, setType] = useState<SectionJson['type']>(initial?.type ?? 'text')
  return <div className="space-y-3">
    {!initial && <label>Тип раздела<select className={input} value={type} onChange={(e) => setType(e.target.value as SectionJson['type'])}>
      {Object.entries(sectionNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>}
    <SectionFields key={type} type={type} initial={initial} onSave={onSave} onClose={onClose} />
  </div>
}

function SectionFields({ type, initial, onSave, onClose }: { type: SectionJson['type']; initial?: SectionJson; onSave: (section: SectionJson) => string | undefined; onClose: () => void }) {
  const [title, setTitle] = useState(initial?.title ?? sectionNames[type])
  const [text, setText] = useState(() => {
    if (initial?.type === 'text') return initial.content
    if (initial?.type === 'code') return initial.code
    return ''
  })
  const [fields, setFields] = useState<Fields>((): Fields => {
    if (initial?.type === 'map' && initial.address) return { address: initial.address }
    if (initial?.type === 'code' && initial.lang) return { lang: initial.lang }
    return {}
  })
  const [items, setItems] = useState<Fields[]>(initial && 'items' in initial ? initial.items : [])
  const [hours, setHours] = useState<HoursRow[]>(initial?.type === 'hours' ? initial.lines.flatMap((line) => {
    const result = parseHoursLine(line)
    return result.ok ? [result.row] : []
  }) : [])
  const [table, setTable] = useState<{ headers: string[]; rows: string[][] }>(initial?.type === 'table' ? { headers: initial.headers, rows: initial.rows } : { headers: [''], rows: [] })
  const [error, setError] = useState('')
  const block: BlockDefinition | undefined = type === 'text' || type === 'table' ? undefined : BLOCKS[type]

  function save() {
    let extra: object
    switch (type) {
      case 'text':
        extra = { content: text }
        break
      case 'table':
        extra = table
        break
      case 'code':
        extra = { ...trimFields(fields), code: text }
        break
      case 'hours':
        extra = { lines: hours.map(formatHoursLine) }
        break
      case 'map':
        extra = trimFields(fields)
        break
      case 'contacts':
        extra = {}
        break
      default:
        extra = { items: items.map(trimFields) }
    }
    const section = sectionSchema.safeParse({ type, title, ...extra })
    if (!section.success) {
      setError('Проверьте значения полей раздела.')
      return
    }
    const problem = validateSection(section.data).find(({ code, severity }) => severity === 'error' ||
      ['missing-item-field', 'price-not-number', 'rating-invalid', 'hours-empty', 'hours-syntax', 'hours-day-twice', 'amenity-duplicate'].includes(code))
    setError(problem?.message ?? onSave(section.data) ?? '')
  }

  return <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); save() }}>
    <label>Заголовок<input className={input} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
    {block?.attrs && <SchemaFields schema={block.attrs} values={fields} change={setFields} />}
    {(type === 'text' || type === 'code') && <label>{type === 'text' ? 'Текст' : 'Код'}<textarea rows={5} className={input} value={text} onChange={(e) => setText(e.target.value)} /></label>}
    {type === 'table' && <TableFields {...table} change={(headers, rows) => setTable({ headers, rows })} />}
    {type === 'hours' && <HoursFields rows={hours} change={setHours} />}
    {block?.item && (type === 'map' ? <SchemaFields schema={block.item} values={fields} change={setFields} /> :
      <ItemFields schema={block.item} items={items} change={setItems} label={String(block.item.meta()?.description ?? 'Элемент')} />)}
    {error && <p role="alert" className="text-red-600">{error}</p>}
    <button type="submit" className={applyButton}>Применить</button>{' '}
    <button type="button" className={button} onClick={onClose}>Отмена</button>
  </form>
}
