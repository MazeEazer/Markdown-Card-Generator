import { useMemo, useState } from 'react'
import { headerSchema } from '../document/schema/header'
import type { DocumentJson, SectionJson } from '../document/schema/document'
import { USERNAME_CONTACTS, usernameFromLink } from '../document/domain/contactLinks'
import { compressImage } from '../lib/imageCompress'
import { contactProblem, validateDocument, validateHeader } from '../document/validate'
import { serializeHeader, serializeSection } from '../document/dsl'
import { AddBlockDialog, applyButton, button, HeaderFields, input, trimFields } from './AddBlockDialog'

type Header = Omit<DocumentJson, 'sections'>
const card = 'relative rounded-xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900'
const action = 'grid size-8 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-30 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-white'
const formBody = 'border-t border-zinc-200 p-3 dark:border-zinc-800'
const modeButton = button + ' aria-pressed:border-indigo-500 aria-pressed:bg-indigo-50 dark:aria-pressed:border-indigo-400 dark:aria-pressed:bg-indigo-950'

function HeaderEditor({ header, onChange, onClose, onEdit }: {
  header: Header
  onChange: (value: Header, showDsl: boolean) => void
  onClose: () => void
  onEdit: () => void
}) {
  const original = {
    name: header.name, title: header.title ?? '', theme: header.theme ?? '', business: header.business ?? '',
    phone: header.phone ?? '', address: header.address ?? '', city: header.city ?? '',
    currency: header.currency ?? '', avatar: header.avatar ?? '',
  }
  const [values, setValues] = useState<Record<string, string>>(original)
  const [contacts, setContacts] = useState<Record<string, string>>(header.contacts ?? {})
  const [links, setLinks] = useState<Record<string, string>[]>((header.links ?? []).map(({ label, url, icon }) => ({ label, url, ...(icon ? { icon } : {}) })))
  const [error, setError] = useState('')
  const [uploading, setUploading] = useState(false)
  function save(showDsl: boolean) {
    if (uploading) return
    const root = trimFields(values, original)
    for (const key of Object.keys(original) as (keyof typeof original)[]) {
      if (header[key] === undefined && root[key] === '') delete root[key]
    }
    const contact = trimFields(contacts, header.contacts)
    const linkList = links.map((link, index) => trimFields(link, header.links?.[index]))
    for (const key of USERNAME_CONTACTS) {
      if (contact[key] && contact[key] !== header.contacts?.[key]) contact[key] = usernameFromLink(key, contact[key]) ?? contact[key]
    }
    const result = headerSchema.safeParse({
      ...root, accent: header.accent, location: header.location, contacts: header.contacts || Object.keys(contact).length ? contact : undefined,
      links: header.links || linkList.length ? linkList : undefined,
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
    onChange(result.data, showDsl)
  }
  return <form id="site-block-form" className="space-y-3" onSubmit={(event) => {
    event.preventDefault()
    const { submitter } = event.nativeEvent as SubmitEvent
    save(submitter?.id === 'show-block-dsl')
  }}>
    <HeaderFields
      validate={(key, value) => contactProblem(key, value)?.message ?? null}
      values={values} contacts={contacts} links={links}
      change={(next, contact, link) => { setValues(next); setContacts(contact); setLinks(link); onEdit() }}
      imageUpload={
        <label className="block">
          <span className="block font-medium">Загрузить фото или логотип</span>
          <input type="file" accept="image/*" className={input} disabled={uploading} onChange={(event) => {
            const file = event.target.files?.[0]
            if (!file) return
            setUploading(true)
            onEdit()
            void compressImage(file).then((avatar) => setValues((current) => ({ ...current, avatar })))
              .catch(() => setError('Не удалось загрузить изображение.')).finally(() => setUploading(false))
          }} />
        </label>
      }
    />
    {error && <p role="alert" className="text-red-600">{error}</p>}
    <button className={applyButton} type="submit" disabled={uploading}>Применить</button>{' '}
    <button className={button} type="button" onClick={onClose}>Отмена</button>
  </form>
}

export type DslFragment = { index: number; text: string }

interface EditorPaneProps {
  source: string
  document?: DocumentJson
  parts: string[]
  error: string | null
  fragment?: DslFragment
  onChange: (source: string, fragment?: DslFragment) => void
  formDirty: boolean
  onFormDirty: (dirty: boolean) => void
}

export function EditorPane({ source, document, parts, error, fragment, onChange, formDirty, onFormDirty }: EditorPaneProps) {
  const [editing, setEditing] = useState<number | 'new' | 'header' | null>(null)
  const [mode, setMode] = useState<'form' | 'dsl'>('form')
  const [drag, setDrag] = useState<{ from: number; over: number | null } | null>(null)
  const sections = document?.sections ?? []
  const diagnostics = useMemo(() => document ? validateDocument(document) : [], [document])

  function select(next: typeof editing) {
    onFormDirty(false)
    setEditing(next)
    setMode('form')
  }

  function changeParts(next: string[], showDsl = false) {
    onChange(next.join('\n\n') + '\n')
    if (showDsl) {
      onFormDirty(false)
      setMode('dsl')
    } else select(null)
  }

  function replace(next: SectionJson[], showDsl = false) {
    if (error) return
    changeParts([parts[0], ...next.map((section) => {
      const index = sections.indexOf(section)
      return index < 0 ? serializeSection(section) : parts[index + 1]
    })], showDsl)
  }

  function saveSection(section: SectionJson, index = sections.length, showDsl = false) {
    const next = [...sections]
    next[index] = section
    replace(next, showDsl)
  }

  function sectionEditor(index: number, form: React.ReactNode) {
    return <>
      <div role="group" aria-label="Режим редактирования" className="mb-3 flex flex-wrap gap-2">
        <button type="button" className={modeButton} aria-pressed={mode === 'form'} disabled={Boolean(error)}
          onClick={() => setMode('form')}>Форма</button>
        <button id="show-block-dsl" type={formDirty ? 'submit' : 'button'} form="site-block-form"
          className={modeButton} aria-pressed={mode === 'dsl'}
          onClick={formDirty ? undefined : () => setMode('dsl')}>Markdown DSL</button>
      </div>
      {mode === 'form' ? form : <>
        {index === 0 && <p id="header-dsl-hint" className="text-sm text-zinc-600 dark:text-zinc-400">
          Исходный код тех же данных, которые представлены в форме
        </p>}
        <textarea
          aria-label={index === 0 ? 'DSL шапки' : 'DSL раздела'}
          aria-describedby={index === 0 ? 'header-dsl-hint' : undefined}
          placeholder={index === 0 ? ':::header\n# Название сайта\n:::' : ':::тип[Заголовок]\nСодержимое раздела\n:::'}
          className={input + ' font-mono'} rows={8} spellCheck={false}
          value={fragment?.index === index ? fragment.text : parts[index]}
          onChange={(event) => {
            const text = event.currentTarget.value
            const next = [...parts]
            next[index] = text
            onChange(next.join('\n\n') + '\n', { index, text })
          }}
        />
      </>}
    </>
  }

  function move(from: number, to: number) {
    if (formDirty || from === to) return
    const next = [...sections]
    const [section] = next.splice(from, 1)
    next.splice(to, 0, section)
    replace(next)
  }

  return <div className="h-full space-y-3 overflow-auto bg-zinc-50 p-3 text-sm dark:bg-zinc-950 sm:p-4">
    {formDirty && <p role="status">Примените или отмените правки в открытой форме.</p>}
    <details>
      <summary className="cursor-pointer py-1 text-zinc-600 dark:text-zinc-400">Исходный DSL сайта</summary>
      <textarea aria-label="DSL сайта" className={input + ' mt-2 font-mono'} rows={12} spellCheck={false}
        placeholder={':::header\n# Название сайта\n:::\n\n:::text[О сайте]\nОписание в Markdown.\n:::'}
        value={source} readOnly={formDirty} onChange={(event) => {
          select(null)
          onChange(event.currentTarget.value)
        }} />
    </details>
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
          disabled={Boolean(error) || formDirty} onClick={() => select(editing === 'header' ? null : 'header')}>
          <span aria-hidden="true" className="w-4 text-zinc-500">{editing === 'header' ? '▾' : '▸'}</span>
          Основные данные сайта
        </button></h2>
        {editing === 'header' && <div className={formBody}>
          {sectionEditor(0, <HeaderEditor header={document} onChange={(header, showDsl) => changeParts([serializeHeader(header), ...parts.slice(1)], showDsl)} onEdit={() => onFormDirty(true)} onClose={() => select(null)} />)}
        </div>}
      </div>
      <div className="flex items-center justify-between gap-2 pt-2">
        <h2 className="font-semibold">Разделы</h2>
        <button type="button" className={button} aria-expanded={editing === 'new'}
          disabled={Boolean(error) || formDirty} onClick={() => select(editing === 'new' ? null : 'new')}><span aria-hidden="true">＋ </span>Добавить раздел</button>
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
              <span draggable={!error && !formDirty} aria-hidden="true" title="Перетащить раздел"
                className="grid size-8 shrink-0 cursor-grab place-content-center select-none text-zinc-500 active:cursor-grabbing dark:text-zinc-400"
                onDragStart={(event) => {
                  if (error || formDirty) return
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
                  disabled={Boolean(error) || formDirty} onClick={() => select(open ? null : index)}>
                  <span aria-hidden="true" className="w-3 shrink-0 text-zinc-500">{open ? '▾' : '▸'}</span>
                  <span className="truncate">{section.title || 'Раздел без заголовка'}</span>
                </button>
              </h3>
              <button type="button" className={action} aria-label="Переместить вверх" title="Переместить вверх" disabled={Boolean(error) || formDirty || index === 0} onClick={() => move(index, index - 1)}>↑</button>
              <button type="button" className={action} aria-label="Переместить вниз" title="Переместить вниз" disabled={Boolean(error) || formDirty || index === sections.length - 1} onClick={() => move(index, index + 1)}>↓</button>
              <button type="button" className={action + ' text-lg hover:text-red-600 dark:hover:text-red-400'} aria-label="Удалить раздел" disabled={Boolean(error) || formDirty} title="Удалить раздел" onClick={() => {
                if (window.confirm('Удалить раздел?')) replace(sections.filter((_, i) => i !== index))
              }}>×</button>
            </div>
            {open && <div className={formBody}>
              {sectionEditor(index + 1, <AddBlockDialog initial={section} onClose={() => select(null)} onSave={(section, showDsl) => saveSection(section, index, showDsl)} onEdit={() => onFormDirty(true)} />)}
            </div>}
          </div>
        })}
      </div>
      {editing === 'new' && <div className={card + ' p-3'}><AddBlockDialog onClose={() => select(null)} onSave={(section) => saveSection(section)} onEdit={() => onFormDirty(true)} /></div>}
    </>}
  </div>
}
