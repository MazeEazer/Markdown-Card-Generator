import { useState } from 'react'
import { BLOCKS, type BlockName } from '../dsl/schema/blocks'
import { contactsSchema, frontmatterSchema, linkSchema } from '../dsl/schema/frontmatter'
import type { SectionJson } from '../dsl/schema/document'
import type { SectionNode } from '../dsl/ast'
import type { CardData } from '../types/card'
import { MAX_LINK, telegramUsernameProblem, usernameFromLink } from '../dsl/contacts'
import { parseRussianPhone } from '../dsl/phone'
import { compressImage } from '../lib/imageCompress'
import { UNTITLED_SECTION_TITLE } from '../dsl/parser'
import { matchesSection, oneLine, sectionBody } from '../dsl/serialize'
import { buildSection } from '../dsl/sections'
import { parseCardMarkdown } from '../lib/parser'
import { AddBlockDialog, button, HeaderFields, input } from './AddBlockDialog'

type Parsed = ReturnType<typeof parseCardMarkdown>
const untitled = `## ${UNTITLED_SECTION_TITLE}`
const heading = /^##(?:[^\S\n][^\n]*)?\n/

function visibleBlock(section: SectionNode) {
  const { type } = buildSection(section)
  const name = type === 'code-block' ? 'code' : type === 'card-grid' ? 'cards' : type
  return section.blocks.find((block) => block.name === name)
}

function sectionValues(section: SectionNode): SectionJson | undefined {
  const { title } = section
  const block = visibleBlock(section)
  if (!block) {
    if (section.blocks.length) return undefined
    if (!section.table) return { type: 'text', title, content: section.content }
    if (section.content.split('\n').some((line) => line.trim() && !line.includes('|'))) return undefined
    return { type: 'table', title, ...section.table }
  }
  const lines = block.lines.map(({ text }) => text)
  const type = block.name as BlockName
  if (type === 'code') return { type, title, code: lines.join('\n'), lang: block.attrs.match(/lang\s*=\s*["']?([\w#+-]+)/i)?.[1] }
  if (type === 'hours') return block.hours?.every(({ result }) => result.ok) ? { type, title, lines: lines.filter((line) => line.trim()) } : undefined
  if (type === 'contacts') return lines.some((line) => line.trim()) ? undefined : { type, title }
  const shape = BLOCKS[type].item.shape
  if (block.items.some(({ fields, stray }) => stray.length || fields.some(({ key }) => !Object.hasOwn(shape, key)))) return undefined
  const items = block.items.map(({ fields }) => Object.fromEntries(fields.map(({ key, value }) => [key, value])))
  if (type === 'map') return { type, title, address: items[0]?.address }
  if (type === 'cards') {
    for (const item of items) {
      if (item.link) item.url ||= item.link
      delete item.link
    }
  }
  return { type, title, items } as SectionJson
}

function contactProblem(key: string, value: string): string | null {
  if (key === 'phone' || key === 'whatsapp') {
    return parseRussianPhone(value) || /^\+(?!7)[\d\s().-]+$/.test(value) ? null : 'Проверьте номер телефона.'
  }
  if (key === 'max') return MAX_LINK.test(value) ? null : 'Укажите ссылку на профиль MAX.'
  if (key === 'telegram' || key === 'vk' || key === 'instagram') {
    const username = usernameFromLink(key, value) ?? value
    if (key === 'telegram') return telegramUsernameProblem(username)
    return /^[\w.]+$/.test(username) ? null : 'Проверьте имя пользователя.'
  }
  return null
}

function HeaderEditor({ markdown, header, onChange, onClose }: { markdown: string; header: CardData; onChange: (value: string) => void; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => ({
    name: header.name, title: header.title, theme: header.theme, business: header.business ?? '',
    phone: header.phone ?? '', address: header.address ?? '', city: header.city ?? '',
    currency: header.currency ?? '', avatar: header.avatar ?? '',
  }))
  const [contacts, setContacts] = useState<Record<string, string>>(header.contacts ?? {})
  const [links, setLinks] = useState<Record<string, string>[]>(header.links.map(({ label, url, icon }) => ({ label, url, ...(icon ? { icon } : {}) })))
  const [error, setError] = useState('')
  function save() {
    const clean = (data: Record<string, string>): Record<string, string> => Object.fromEntries(
      Object.entries(data).flatMap(([key, value]) => value.trim() ? [[key, value.trim()] as const] : []),
    )
    const root = clean(values)
    const contact = clean(contacts)
    const linkList = links.map(clean)
    for (const key of ['telegram', 'vk', 'instagram'] as const) {
      if (contact[key]) contact[key] = usernameFromLink(key, contact[key]) ?? contact[key]
    }
    const contactError = Object.entries({ ...root, ...contact }).map(([key, value]) => contactProblem(key, value)).find(Boolean)
    const problem = contactError ?? (contact.primary && !(contact.primary === 'phone' ? root.phone : contact[contact.primary]) ? 'Заполните контакт для главной кнопки.'
      : !root.name || !frontmatterSchema.omit({ contacts: true, links: true }).safeParse(root).success ||
        !contactsSchema.safeParse(contact).success || linkList.some((link) => !linkSchema.safeParse(link).success) ? 'Проверьте обязательные поля, адреса и ссылки.' : null)
    if (problem) { setError(problem); return }
    const ast = parseCardMarkdown(markdown).ast
    if (!ast?.frontmatter) return
    const { end, yaml } = ast.frontmatter
    for (const key of Object.keys(values)) {
      if (root[key]) yaml.set(key, root[key])
      else yaml.delete(key)
    }
    for (const field of Object.keys(contactsSchema.shape)) {
      if (contact[field]) yaml.setIn(['contacts', field], contact[field])
      else yaml.deleteIn(['contacts', field])
    }
    const originalLinks = header.links.map(({ label, url, icon }) => ({ label, url, ...(icon ? { icon } : {}) }))
    if (JSON.stringify(linkList) !== JSON.stringify(originalLinks)) {
      if (linkList.length) yaml.set('links', linkList)
      else yaml.delete('links')
    }
    onChange(`---\n${yaml.toString({ lineWidth: 0 })}---\n${markdown.slice(end)}`)
    onClose()
  }
  return <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); save() }}>
    <HeaderFields validate={contactProblem} values={values} contacts={contacts} links={links} change={(next, contact, link) => { setValues(next); setContacts(contact); setLinks(link) }} />
    <label className="block">Загрузить фото или логотип
      <input type="file" accept="image/*" className={input} onChange={(event) => {
        const file = event.target.files?.[0]
        if (file) void compressImage(file).then((avatar) => setValues((current) => ({ ...current, avatar }))).catch(() => setError('Не удалось загрузить изображение.'))
      }} />
    </label>
    {error && <p role="alert" className="text-red-600">{error}</p>}
    <button className={button} type="submit">Применить</button>{' '}
    <button className={button} type="button" onClick={onClose}>Отмена</button>
  </form>
}

export function EditorPane({ value, parsed, onChange }: { value: string; parsed: Parsed; onChange: (value: string) => void }) {
  const [editing, setEditing] = useState<number | 'new' | 'header' | null>(null)
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState(false)
  const { ast, data, error } = parsed
  const sections = ast?.sections ?? []
  function rawSection(section: SectionNode, index: number) {
    return value.slice(section.from, sections[index + 1]?.from).trimEnd()
  }

  const parts = sections.map((section, index) => {
    const raw = rawSection(section, index)
    if (section.title || raw.startsWith(untitled)) return raw
    return `${untitled}\n${raw.replace(heading, '')}`
  })

  function replace(next: string[], edit?: { index: number; section: SectionJson }) {
    const prefix = value.slice(0, sections[0]?.from ?? value.length).trimEnd()
    const markdown = `${prefix}\n${next.length ? `\n${next.join('\n\n')}\n` : ''}`
    const check = parseCardMarkdown(markdown)
    if (!check.data || check.ast?.sections.length !== next.length) return check.error ?? 'Не удалось сохранить структуру разделов.'
    if (edit && !matchesSection(edit.section, buildSection(check.ast.sections[edit.index]))) {
      return 'Содержимое меняет тип или структуру раздела. Проверьте текст и ячейки таблицы.'
    }
    onChange(markdown)
    setEditing(null)
  }

  function saveSection(section: SectionJson, index = sections.length) {
    const original = sections[index]
    const block = original && visibleBlock(original)
    let body = sectionBody(section)
    if (block?.closeRange) {
      // Меняем только блок, который отображается, сохраняя текст и соседние блоки старого документа.
      const raw = rawSection(original, index)
      const from = block.openRange.from - original.from
      const to = block.closeRange.to - original.from
      body = raw.slice(0, from).replace(heading, '') + body + raw.slice(to)
    }
    const markup = `## ${oneLine(section.title) || UNTITLED_SECTION_TITLE}\n${body}`
    const next = [...parts]
    next[index] = markup
    return replace(next, { index, section })
  }

  return <div className="h-full overflow-auto p-4 space-y-4">
    <details>
      <summary className="cursor-pointer">Markdown</summary>
      <button type="button" className={button + ' my-2'} onClick={() => {
        setCopyError(false)
        void navigator.clipboard.writeText(value).then(() => setCopied(true)).catch(() => setCopyError(true))
      }}>{copied ? 'Скопировано' : 'Копировать'}</button>
      {copyError && <p role="alert">Выделите и скопируйте разметку вручную.</p>}
      <textarea aria-label="Markdown сайта" className={input + ' font-mono'} rows={10} value={value} readOnly />
    </details>
    {error && <p role="alert" className="text-red-600">{error} Оригинал доступен в разделе Markdown.</p>}
    {data && <>
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Шапка сайта</h2>
        <button type="button" className={button} onClick={() => setEditing('header')}>Редактировать</button>
      </div>
      {editing === 'header' && <HeaderEditor markdown={value} header={data} onChange={onChange} onClose={() => setEditing(null)} />}
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Разделы</h2>
        <button type="button" className={button} onClick={() => setEditing('new')}>Добавить раздел</button>
      </div>
      {sections.map((section, index) => {
        const initial = sectionValues(section)
        function move(step: number) {
          const next = [...parts]
          const other = index + step
          next[index] = parts[other]
          next[other] = parts[index]
          return replace(next)
        }
        return <div key={index} className="rounded border border-zinc-300 dark:border-zinc-700 p-3 space-y-3">
          <div className="flex flex-wrap gap-2 items-center">
            <h3 className="font-medium mr-auto">{section.title || 'Раздел без заголовка'}</h3>
            <button type="button" className={button} disabled={!initial} title={initial ? undefined : 'Смешанная разметка сохранена в исходном виде'} onClick={() => setEditing(index)}>Редактировать</button>
            <button type="button" className={button} aria-label="Переместить вверх" disabled={index === 0} onClick={() => move(-1)}>↑</button>
            <button type="button" className={button} aria-label="Переместить вниз" disabled={index === sections.length - 1} onClick={() => move(1)}>↓</button>
            <button type="button" className={button} onClick={() => {
              if (window.confirm('Удалить раздел?')) replace(parts.filter((_, i) => i !== index))
            }}>Удалить</button>
          </div>
          {initial && editing === index && <AddBlockDialog initial={initial} onClose={() => setEditing(null)} onSave={(section) => saveSection(section, index)} />}
        </div>
      })}
      {editing === 'new' && <AddBlockDialog onClose={() => setEditing(null)} onSave={(section) => saveSection(section)} />}
    </>}
  </div>
}
