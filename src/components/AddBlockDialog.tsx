import { useState, type ReactNode } from 'react'
import { z } from 'zod'
import { BLOCKS, BLOCK_NAMES, type BlockDefinition } from '../document/schema/blocks'
import { contactsSchema, headerSchema, linkSchema } from '../document/schema/header'
import { formatHoursLine, parseHoursLines, type HoursRow } from '../document/domain/hours'
import { parsePrice } from '../document/domain/price'
import { validateSection } from '../document/validate'
import { sectionSchema, type SectionJson } from '../document/schema/document'

export const input = 'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-zinc-700 dark:bg-zinc-950 dark:scheme-dark'
export const button = 'rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800 disabled:opacity-40'
export const applyButton = 'rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700'
const days = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

type Fields = Record<string, string>

export function trimFields(values: Fields, original: Fields = {}): Fields {
  const entries: [string, string][] = []
  for (const [key, value] of Object.entries(values)) {
    const trimmed = value.trim()
    if (value === original[key]) entries.push([key, value])
    else if (trimmed) entries.push([key, trimmed])
  }
  return Object.fromEntries(entries)
}

const sectionNames = { text: 'Текст', table: 'Таблица', ...Object.fromEntries(BLOCK_NAMES.map((key) => [key, BLOCKS[key].label])) } as Record<SectionJson['type'], string>

function PriceInput({ value, change }: { value: string; change: (value: string) => void }) {
  const price = parsePrice(value)
  const [textValue, selectText] = useState<string>()
  const range = value.split(/[–-]/)
  const plain = value.trim()
  const mode = value === textValue ? 'text'
    : /^бесплатно$/i.test(plain) ? 'free'
      : /^(?:по договор[её]нности|договорная)$/i.test(plain) ? 'negotiable'
        : price?.to !== undefined || /^\d*–\d*$/u.test(value) ? 'range'
          : price?.atLeast || /^от\s*$/i.test(value) ? 'from'
            : price || value === ' ' ? 'fixed' : value ? 'text' : ''
  const from = price ? String(price.from) : /^\d*$/u.test(range[0].trim()) ? range[0].trim() : ''
  const to = price?.to?.toString() ?? (mode === 'range' ? range[1] ?? '' : '')
  function update(mode: string, from: string, to: string) {
    if (mode === 'text') {
      selectText(value)
      return
    }
    selectText(undefined)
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
      <option value="range">Диапазон</option><option value="text">Текст тарифа</option><option value="free">Бесплатно</option><option value="negotiable">По договорённости</option>
    </select>
    {mode === 'text' && <input aria-label="Текст тарифа" className={input} value={value}
      placeholder="500 ₽/час, 550 ₽ за сутки или 1600 ₽/кг" onChange={(e) => {
        selectText(e.target.value)
        change(e.target.value)
      }} />}
    {['fixed', 'from', 'range'].includes(mode) && <input aria-label="Сумма" type="number" min="0" step="1" required className={input} value={from} onChange={(e) => update(mode, e.target.value, to)} />}
    {mode === 'range' && <input aria-label="Верхняя граница" type="number" min={from || '0'} step="1" required className={input} value={to} onChange={(e) => update(mode, from, e.target.value)} />}
  </div>
}

function SchemaFields({ schema, values, change, validate, labels }: {
  schema: z.ZodObject
  values: Fields
  change: (values: Fields) => void
  validate?: (key: string, value: string) => string | null
  labels?: Record<string, string>
}) {
  return <div className="space-y-2">{Object.entries(schema.shape).map(([key, field]) => {
    const element = field instanceof z.ZodOptional ? field.unwrap() : field
    const meta = element.meta()
    if (meta?.deprecated || element instanceof z.ZodObject || element instanceof z.ZodArray) return null
    const options = element instanceof z.ZodEnum ? element.options.filter((value) => typeof value === 'string') : null
    const value = values[key] ?? ''
    const label = labels?.[key] ?? (key === 'theme' ? 'Тема оформления' : key === 'currency' ? 'Валюта' : meta?.description ?? key)
    const example = Array.isArray(meta?.examples) ? meta.examples[0] : undefined
    const set = (next: string) => change({ ...values, [key]: next })
    const props = { value, className: input, required: !(field instanceof z.ZodOptional), onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => set(e.target.value) }
    const error = value.trim() && (validate?.(key, value.trim()) ??
      (!field.safeParse(value.trim()).success ? `Проверьте значение. Пример: ${String(example ?? label)}` : null))
    return <div key={key} className="text-sm">
      {key === 'price' ? <><div>Цена или тариф</div><PriceInput value={value} change={set} /></> : <label>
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
    <button type="button" className={button} onClick={() => change([...headers, ''], rows.map((row) => [...row, '']))}>Добавить столбец</button>{' '}
    <button type="button" className={button} onClick={() => change(headers, [...rows, headers.map(() => '')])}>Добавить строку</button>
  </div>
}

function HeaderGroup({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return <fieldset className="min-w-0 space-y-2 rounded-lg border border-zinc-200 p-3 dark:border-zinc-700">
    <legend className="px-1 text-sm font-semibold">{title}</legend>
    <p className="text-sm text-zinc-600 dark:text-zinc-400">{hint}</p>
    {children}
  </fieldset>
}

export function HeaderFields({ values, contacts, links, change, validate, imageUpload }: {
  values: Fields
  contacts: Fields
  links: Fields[]
  change: (values: Fields, contacts: Fields, links: Fields[]) => void
  validate: (key: string, value: string) => string | null
  imageUpload: ReactNode
}) {
  const changeValues = (next: Fields) => change(next, contacts, links)
  return <div className="space-y-3">
    <HeaderGroup title="Шапка страницы" hint="Эти данные видны в верхней части страницы. Вид бизнеса может дополнять подзаголовок.">
      <SchemaFields schema={headerSchema.pick({ name: true, title: true, business: true, avatar: true })}
        values={values} change={changeValues} validate={validate}
        labels={{ name: 'Название сайта', title: 'Короткое описание', business: 'Вид бизнеса' }} />
      {imageUpload}
    </HeaderGroup>
    <HeaderGroup title="Кнопки и ссылки" hint="Читатель увидит эти кнопки в шапке. Для раздела «Контакты» заполните соответствующие каналы ниже.">
      <ItemFields schema={linkSchema} label="Ссылка" items={links} change={(next) => change(values, contacts, next)} />
    </HeaderGroup>
    <HeaderGroup title="Контактные данные" hint="Сайт использует эти каналы в разделе «Контакты» и для быстрой связи на узком экране. Если приоритетный канал доступен в нижней панели, он идёт первым.">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Если точный адрес ссылки уже есть в шапке или другом разделе, «Контакты» её не повторяют. Реквизит остаётся в настройках.
      </p>
      <SchemaFields schema={headerSchema.pick({ phone: true })} values={values} change={changeValues} validate={validate} />
      <SchemaFields schema={contactsSchema} values={contacts} change={(next) => change(values, next, links)}
        validate={validate} labels={{ primary: 'Приоритетный канал связи' }} />
    </HeaderGroup>
    <HeaderGroup title="Местоположение" hint="Город и адрес используются в контактах. Карта без собственного адреса берёт его отсюда. Одного города для карты недостаточно.">
      <SchemaFields schema={headerSchema.pick({ city: true, address: true })}
        values={values} change={changeValues} validate={validate} />
    </HeaderGroup>
    <HeaderGroup title="Оформление" hint="Тема задаёт внешний вид сайта, валюта используется для цен услуг. Цветовой акцент настраивается на панели редактора.">
      <SchemaFields schema={headerSchema.pick({ theme: true, currency: true })}
        values={values} change={changeValues} validate={validate} />
    </HeaderGroup>
  </div>
}

interface SectionFormProps {
  initial?: SectionJson
  onSave: (section: SectionJson, showDsl: boolean) => void
  onClose: () => void
  onEdit: () => void
}

export function AddBlockDialog({ initial, onSave, onClose, onEdit }: SectionFormProps) {
  const [type, setType] = useState<SectionJson['type']>(initial?.type ?? 'text')
  return <div className="space-y-3">
    {!initial && <label>Тип раздела<select className={input} value={type} onChange={(e) => { setType(e.target.value as SectionJson['type']); onEdit() }}>
      {Object.entries(sectionNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>}
    <SectionFields key={type} type={type} initial={initial} onSave={onSave} onClose={onClose} onEdit={onEdit} />
  </div>
}

type SectionDraft =
  | { type: 'text'; content: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'code'; code: string; fields: Fields }
  | { type: 'hours'; hours: HoursRow[] }
  | { type: 'map'; fields: Fields }
  | { type: 'contacts' }
  | { type: 'cards' | 'accordion' | 'services' | 'reviews' | 'amenities'; items: Fields[] }

function openSection(type: SectionJson['type'], initial?: SectionJson): SectionDraft {
  switch (type) {
    case 'text': return { type, content: initial?.type === type ? initial.content : '' }
    case 'code': return { type, code: initial?.type === type ? initial.code : '', fields: { lang: initial?.type === type ? initial.lang ?? '' : '' } }
    case 'map': return { type, fields: { address: initial?.type === type ? initial.address ?? '' : '' } }
    case 'table': return initial?.type === type ? initial : { type, headers: [''], rows: [] }
    case 'hours': return { type, hours: parseHoursLines(initial?.type === type ? initial.lines : []) }
    case 'contacts': return { type }
    default: return { type, items: initial && 'items' in initial ? initial.items : [] }
  }
}

function sectionInput(draft: SectionDraft, original: SectionDraft, initial?: SectionJson) {
  if (initial && JSON.stringify(draft) === JSON.stringify(original)) return initial
  switch (draft.type) {
    case 'code': return { type: draft.type, code: draft.code,
      ...trimFields(draft.fields, initial?.type === 'code' && initial.lang !== undefined ? { lang: initial.lang } : undefined) }
    case 'map': return { type: draft.type,
      ...trimFields(draft.fields, initial?.type === 'map' && initial.address !== undefined ? { address: initial.address } : undefined) }
    case 'hours': return { type: draft.type, lines: draft.hours.map(formatHoursLine) }
    default: {
      if (!('items' in draft)) return draft
      const previous = 'items' in original ? original.items : []
      return { ...draft, items: draft.items.map((item, index) => trimFields(item, previous.find((entry) => entry === item) ?? previous[index])) }
    }
  }
}

function SectionFields({ type, initial, onSave, onClose, onEdit }: SectionFormProps & { type: SectionJson['type'] }) {
  const [title, setTitle] = useState(initial?.title ?? sectionNames[type])
  const [draft, setDraft] = useState(() => openSection(type, initial))
  const [error, setError] = useState('')
  const block: BlockDefinition | undefined = type === 'text' || type === 'table' ? undefined : BLOCKS[type]

  function changeDraft(next: SectionDraft) {
    setDraft(next)
    onEdit()
  }

  function save(showDsl: boolean) {
    const section = sectionSchema.safeParse({ ...sectionInput(draft, openSection(type, initial), initial), title })
    if (!section.success) {
      setError('Проверьте значения полей раздела.')
      return
    }
    const problem = validateSection(section.data).find(({ code, severity }) => severity === 'error' ||
      ['missing-item-field', 'rating-invalid', 'hours-empty', 'hours-syntax', 'hours-day-twice', 'amenity-duplicate'].includes(code))
    if (problem) setError(problem.message)
    else onSave(section.data, showDsl)
  }

  return <form id="site-block-form" className="space-y-3" onSubmit={(event) => {
    event.preventDefault()
    const { submitter } = event.nativeEvent as SubmitEvent
    save(submitter?.id === 'show-block-dsl')
  }}>
    <label>Заголовок<input className={input} value={title} onChange={(e) => { setTitle(e.target.value); onEdit() }} /></label>
    {draft.type === 'code' && block?.attrs && <SchemaFields schema={block.attrs} values={draft.fields} change={(fields) => changeDraft({ ...draft, fields })} />}
    {draft.type === 'text' && <label>Текст<textarea rows={5} className={input} value={draft.content} onChange={(e) => changeDraft({ ...draft, content: e.target.value })} /></label>}
    {draft.type === 'code' && <label>Код<textarea rows={5} className={input} value={draft.code} onChange={(e) => changeDraft({ ...draft, code: e.target.value })} /></label>}
    {draft.type === 'table' && <TableFields {...draft} change={(headers, rows) => changeDraft({ type: 'table', headers, rows })} />}
    {draft.type === 'hours' && <HoursFields rows={draft.hours} change={(hours) => changeDraft({ type: 'hours', hours })} />}
    {draft.type === 'map' && block?.item && <SchemaFields schema={block.item} values={draft.fields} change={(fields) => changeDraft({ ...draft, fields })} />}
    {'items' in draft && block?.item && <ItemFields schema={block.item} items={draft.items} change={(items) => changeDraft({ ...draft, items })} label={String(block.item.meta()?.description ?? 'Элемент')} />}
    {error && <p role="alert" className="text-red-600">{error}</p>}
    <button type="submit" className={applyButton}>Применить</button>{' '}
    <button type="button" className={button} onClick={onClose}>Отмена</button>
  </form>
}
