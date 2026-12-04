import { useMemo, useState } from 'react'
import { frontmatterSchema } from '../dsl/schema/frontmatter'
import type { DocumentJson, SectionJson } from '../dsl/schema/document'
import { usernameFromLink } from '../dsl/domain/contactLinks'
import { compressImage } from '../lib/imageCompress'
import { contactProblem, validateDocument, validateHeader } from '../dsl/validate'
import type { parseCardMarkdown } from '../lib/parser'
import { AddBlockDialog, applyButton, button, HeaderFields, input } from './AddBlockDialog'

type Parsed = ReturnType<typeof parseCardMarkdown>
type Header = Omit<DocumentJson, 'sections'>
const card = 'relative rounded-xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900'
const action = 'grid size-8 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-30 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-white'
const formBody = 'border-t border-zinc-200 p-3 dark:border-zinc-800'

function HeaderEditor({ header, onChange, onClose }: { header: Header; onChange: (value: Header) => string | undefined; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => ({
    name: header.name, title: header.title ?? '', theme: header.theme ?? '', business: header.business ?? '',
    phone: header.phone ?? '', address: header.address ?? '', city: header.city ?? '',
    currency: header.currency ?? '', avatar: header.avatar ?? '',
  }))
  const [contacts, setContacts] = useState<Record<string, string>>(header.contacts ?? {})
  const [links, setLinks] = useState<Record<string, string>[]>((header.links ?? []).map(({ label, url, icon }) => ({ label, url, ...(icon ? { icon } : {}) })))
  const [error, setError] = useState('')
  function trimFields(values: Record<string, string>): Record<string, string> {
    const entries: [string, string][] = []
    for (const [key, value] of Object.entries(values)) {
      const trimmed = value.trim()
      if (trimmed) entries.push([key, trimmed])
    }
    return Object.fromEntries(entries)
  }
  function save() {
    const root = trimFields(values)
    const contact = trimFields(contacts)
    const linkList = links.map(trimFields)
    for (const key of ['telegram', 'vk', 'instagram'] as const) {
      if (contact[key]) contact[key] = usernameFromLink(key, contact[key]) ?? contact[key]
    }
    const result = frontmatterSchema.safeParse({
      ...root, accent: header.accent, location: header.location, contacts: contact, links: linkList,
    })
    if (!result.success) {
      setError('Проверьте обязательные поля, адреса и ссылки.')
      return
    }
    const { phone } = result.data
    const invalidPhone = phone ? contactProblem('phone', phone) : undefined
    const blockingCodes = ['primary-unknown', 'whatsapp-not-phone', 'max-not-link', 'telegram-username', 'invalid-value']
    const problem = validateHeader(result.data).find((issue) => {
      if (issue.severity === 'error' || blockingCodes.includes(issue.code)) return true
      return issue.code === 'phone-format' && issue.field === 'phone' && Boolean(invalidPhone)
    })
    if (problem) {
      setError(problem.message)
      return
    }
    const error = onChange(result.data)
    if (error) setError(error)
    else onClose()
  }
  return <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); save() }}>
    <HeaderFields validate={(key, value) => contactProblem(key, value)?.message ?? null} values={values} contacts={contacts} links={links} change={(next, contact, link) => { setValues(next); setContacts(contact); setLinks(link) }} />
    <label className="block">Загрузить фото или логотип
      <input type="file" accept="image/*" className={input} onChange={(event) => {
        const file = event.target.files?.[0]
        if (file) void compressImage(file).then((avatar) => setValues((current) => ({ ...current, avatar }))).catch(() => setError('Не удалось загрузить изображение.'))
      }} />
    </label>
    {error && <p role="alert" className="text-red-600">{error}</p>}
    <button className={applyButton} type="submit">Применить</button>{' '}
    <button className={button} type="button" onClick={onClose}>Отмена</button>
  </form>
}

export function EditorPane({ value, parsed, onChange }: { value: string; parsed: Parsed; onChange: (document: DocumentJson) => string | undefined }) {
  const [editing, setEditing] = useState<number | 'new' | 'header' | null>(null)
  const [drag, setDrag] = useState<{ from: number; over: number | null } | null>(null)
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState(false)
  const [changeError, setChangeError] = useState('')
  const { document, error } = parsed
  const sections = document?.sections ?? []
  const diagnostics = useMemo(() => document ? validateDocument(document) : [], [document])

  function replace(next: SectionJson[]) {
    if (!document) return
    const issue = onChange({ ...document, sections: next })
    setChangeError(issue ?? '')
    if (!issue) setEditing(null)
    return issue
  }

  function saveSection(section: SectionJson, index = sections.length) {
    const next = [...sections]
    next[index] = section
    return replace(next)
  }

  function move(from: number, to: number) {
    if (from === to) return
    const next = [...sections]
    const [section] = next.splice(from, 1)
    next.splice(to, 0, section)
    replace(next)
  }

  return <div className="h-full space-y-3 overflow-auto bg-zinc-50 p-3 text-sm dark:bg-zinc-950 sm:p-4">
    <details>
      <summary className="cursor-pointer py-1 text-zinc-600 dark:text-zinc-400">Markdown</summary>
      <button type="button" className={button + ' my-2'} onClick={() => {
        setCopyError(false)
        void navigator.clipboard.writeText(value).then(() => setCopied(true)).catch(() => setCopyError(true))
      }}>{copied ? 'Скопировано' : 'Копировать'}</button>
      {copyError && <p role="alert">Выделите и скопируйте разметку вручную.</p>}
      <textarea aria-label="Markdown сайта" className={input + ' font-mono'} rows={10} value={value} readOnly />
    </details>
    {error && <p role="alert" className="text-red-600">{error} Оригинал доступен в разделе Markdown.</p>}
    {changeError && <p role="alert" className="text-red-600">{changeError}</p>}
    {diagnostics.length > 0 && <details>
      <summary className="cursor-pointer py-1 text-zinc-600 dark:text-zinc-400">Проверить поля сайта ({diagnostics.length})</summary>
      <ul className="list-disc pl-5 text-sm">
        {diagnostics.map(({ code, message, section, field }, index) => <li key={`${code}-${index}`}>
          {section === undefined ? field && <strong>{field} — </strong> : <strong>{sections[section]?.title || `Раздел ${section + 1}`} — </strong>}
          {message}
        </li>)}
      </ul>
    </details>}
    {document && <>
      <div className={card}>
        <h2><button type="button" aria-expanded={editing === 'header'} className="flex w-full items-center gap-2 rounded-xl p-3 text-left font-semibold hover:bg-zinc-50 dark:hover:bg-zinc-800"
          onClick={() => setEditing(editing === 'header' ? null : 'header')}>
          <span aria-hidden="true" className="w-4 text-zinc-500">{editing === 'header' ? '▾' : '▸'}</span>
          Шапка сайта
        </button></h2>
        {editing === 'header' && <div className={formBody}>
          <HeaderEditor header={document} onChange={(header) => onChange({ ...header, sections })} onClose={() => setEditing(null)} />
        </div>}
      </div>
      <div className="flex items-center justify-between gap-2 pt-2">
        <h2 className="font-semibold">Разделы</h2>
        <button type="button" className={button} aria-expanded={editing === 'new'}
          onClick={() => setEditing(editing === 'new' ? null : 'new')}><span aria-hidden="true">＋ </span>Добавить раздел</button>
      </div>
      <div className="space-y-2" onDragLeave={(event) => {
        const next = event.relatedTarget
        if (drag && (!(next instanceof Node) || !event.currentTarget.contains(next))) setDrag({ ...drag, over: null })
      }}>
        {sections.map((section, index) => {
          const open = editing === index
          const dropHere = drag?.over === index && drag.from !== index
          return <div key={index} className={card}
            onDragOver={(event) => {
              if (!drag) return
              event.preventDefault()
              event.dataTransfer.dropEffect = 'move'
              if (drag.over !== index) setDrag({ ...drag, over: index })
            }}
            onDrop={(event) => {
              if (!drag) return
              event.preventDefault()
              move(drag.from, index)
              setDrag(null)
            }}>
            {dropHere && <div aria-hidden="true" className={`pointer-events-none absolute inset-x-0 z-10 h-0.5 rounded bg-indigo-500 ${drag.from < index ? '-bottom-1.5' : '-top-1.5'}`} />}
            <div className="flex items-center gap-1 px-2 py-1.5">
              <span draggable aria-hidden="true" title="Перетащить раздел"
                className="grid size-8 shrink-0 cursor-grab place-content-center select-none text-zinc-500 active:cursor-grabbing dark:text-zinc-400"
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', '')
                  setDrag({ from: index, over: null })
                }}
                onDragEnd={() => setDrag(null)}>
                <span className="pointer-events-none grid grid-cols-2 gap-0.5">
                  {Array.from({ length: 6 }, (_, dot) => <span key={dot} className="size-[3px] rounded-full bg-current" />)}
                </span>
              </span>
              <h3 className="min-w-0 flex-1">
                <button type="button" aria-expanded={open} className="flex min-h-8 w-full items-center gap-1 rounded-md px-1 text-left font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  onClick={() => setEditing(open ? null : index)}>
                  <span aria-hidden="true" className="w-3 shrink-0 text-zinc-500">{open ? '▾' : '▸'}</span>
                  <span className="truncate">{section.title || 'Раздел без заголовка'}</span>
                </button>
              </h3>
              <button type="button" className={action} aria-label="Переместить вверх" title="Переместить вверх" disabled={index === 0} onClick={() => move(index, index - 1)}>↑</button>
              <button type="button" className={action} aria-label="Переместить вниз" title="Переместить вниз" disabled={index === sections.length - 1} onClick={() => move(index, index + 1)}>↓</button>
              <button type="button" className={action + ' text-lg hover:text-red-600 dark:hover:text-red-400'} aria-label="Удалить раздел" title="Удалить раздел" onClick={() => {
                if (window.confirm('Удалить раздел?')) replace(sections.filter((_, i) => i !== index))
              }}>×</button>
            </div>
            {open && <div className={formBody}>
              <AddBlockDialog initial={section} onClose={() => setEditing(null)} onSave={(section) => saveSection(section, index)} />
            </div>}
          </div>
        })}
      </div>
      {editing === 'new' && <div className={card + ' p-3'}><AddBlockDialog onClose={() => setEditing(null)} onSave={(section) => saveSection(section)} /></div>}
    </>}
  </div>
}
