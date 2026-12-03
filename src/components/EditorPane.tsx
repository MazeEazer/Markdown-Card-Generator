import { useMemo, useState } from 'react'
import { frontmatterSchema } from '../dsl/schema/frontmatter'
import type { DocumentJson, SectionJson } from '../dsl/schema/document'
import { usernameFromLink } from '../dsl/domain/contacts'
import { compressImage } from '../lib/imageCompress'
import { contactProblem, validateDocument, validateHeader } from '../dsl/validate'
import type { parseCardMarkdown } from '../lib/parser'
import { AddBlockDialog, button, HeaderFields, input } from './AddBlockDialog'

type Parsed = ReturnType<typeof parseCardMarkdown>
type Header = Omit<DocumentJson, 'sections'>

function HeaderEditor({ header, onChange, onClose }: { header: Header; onChange: (value: Header) => string | undefined; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => ({
    name: header.name, title: header.title ?? '', theme: header.theme ?? '', business: header.business ?? '',
    phone: header.phone ?? '', address: header.address ?? '', city: header.city ?? '',
    currency: header.currency ?? '', avatar: header.avatar ?? '',
  }))
  const [contacts, setContacts] = useState<Record<string, string>>(header.contacts ?? {})
  const [links, setLinks] = useState<Record<string, string>[]>((header.links ?? []).map(({ label, url, icon }) => ({ label, url, ...(icon ? { icon } : {}) })))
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
    const result = frontmatterSchema.safeParse({
      ...root, accent: header.accent, location: header.location, contacts: contact, links: linkList,
    })
    if (!result.success) {
      setError('Проверьте обязательные поля, адреса и ссылки.')
      return
    }
    const problem = validateHeader(result.data).find(({ code, severity, field }) => severity === 'error' ||
      ['primary-unknown', 'whatsapp-not-phone', 'max-not-link', 'telegram-username', 'invalid-value'].includes(code) ||
      (code === 'phone-format' && field === 'phone' && Boolean(result.data.phone && contactProblem('phone', result.data.phone))))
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
    <button className={button} type="submit">Применить</button>{' '}
    <button className={button} type="button" onClick={onClose}>Отмена</button>
  </form>
}

export function EditorPane({ value, parsed, onChange }: { value: string; parsed: Parsed; onChange: (document: DocumentJson) => string | undefined }) {
  const [editing, setEditing] = useState<number | 'new' | 'header' | null>(null)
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
    {changeError && <p role="alert" className="text-red-600">{changeError}</p>}
    {diagnostics.length > 0 && <details>
      <summary className="cursor-pointer">Проверить поля сайта ({diagnostics.length})</summary>
      <ul className="list-disc pl-5 text-sm">
        {diagnostics.map(({ code, message, section, field }, index) => <li key={`${code}-${index}`}>
          {section === undefined ? field && <strong>{field} — </strong> : <strong>{sections[section]?.title || `Раздел ${section + 1}`} — </strong>}
          {message}
        </li>)}
      </ul>
    </details>}
    {document && <>
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Шапка сайта</h2>
        <button type="button" className={button} onClick={() => setEditing('header')}>Редактировать</button>
      </div>
      {editing === 'header' && <HeaderEditor header={document} onChange={(header) => onChange({ ...header, sections })} onClose={() => setEditing(null)} />}
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Разделы</h2>
        <button type="button" className={button} onClick={() => setEditing('new')}>Добавить раздел</button>
      </div>
      {sections.map((section, index) => {
        const initial = section
        function move(step: number) {
          const next = [...sections]
          const other = index + step
          next[index] = sections[other]
          next[other] = sections[index]
          return replace(next)
        }
        return <div key={index} className="rounded border border-zinc-300 dark:border-zinc-700 p-3 space-y-3">
          <div className="flex flex-wrap gap-2 items-center">
            <h3 className="font-medium mr-auto">{section.title || 'Раздел без заголовка'}</h3>
            <button type="button" className={button} onClick={() => setEditing(index)}>Редактировать</button>
            <button type="button" className={button} aria-label="Переместить вверх" disabled={index === 0} onClick={() => move(-1)}>↑</button>
            <button type="button" className={button} aria-label="Переместить вниз" disabled={index === sections.length - 1} onClick={() => move(1)}>↓</button>
            <button type="button" className={button} onClick={() => {
              if (window.confirm('Удалить раздел?')) replace(sections.filter((_, i) => i !== index))
            }}>Удалить</button>
          </div>
          {editing === index && <AddBlockDialog initial={initial} onClose={() => setEditing(null)} onSave={(section) => saveSection(section, index)} />}
        </div>
      })}
      {editing === 'new' && <AddBlockDialog onClose={() => setEditing(null)} onSave={(section) => saveSection(section)} />}
    </>}
  </div>
}
