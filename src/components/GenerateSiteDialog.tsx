import { useState } from 'react'
import { serializeDsl } from '../document/dsl'
import type { PartialDocument } from '../document/generation/decode'
import { DEFAULT_MODEL, DESCRIPTION_LIMITS } from '../document/generation/generate'
import type { CreateSite, Site } from '../hooks/useSites'
import { GENERATION_STATUS_TEXT, useGeneration } from '../hooks/useGeneration'

interface GenerateSiteDialogProps {
  createSite: CreateSite
  onCreated: (site: Site) => void
  onClose: () => void
  /** Текст, с которого начать (вписали описание в поле названия формы шаблона) */
  initialDescription?: string
}

const PLACEHOLDER =
  'Например: Барбершоп «Борода» в Самаре, ул. Ленина, 10. Мужская стрижка — 1500 ₽, борода — 800 ₽. ' +
  'Работаем каждый день с 10 до 20. Звоните +7 999 123-45-67 или пишите в Telegram @barber_ivan.'

/** Форма «Создать сайт по описанию»: описание → generate-site → новый сайт открывается в редакторе. */
export function GenerateSiteDialog({ createSite, onCreated, onClose, initialDescription = '' }: GenerateSiteDialogProps) {
  const [description, setDescription] = useState(initialDescription)
  const { generateSite, status, elapsed, cancel } = useGeneration()
  const [partial, setPartial] = useState<PartialDocument | null>(null)
  const [name, setName] = useState('')
  const [losses, setLosses] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Сайт создан, но есть что сказать (ответ обрезан, остались ошибки) — показываем перед переходом
  const [notice, setNotice] = useState<{ site: Site; message: string } | null>(null)
  const busy = status !== null || saving
  const tooShort = description.trim().length < DESCRIPTION_LIMITS.min

  async function handleGenerate() {
    if (tooShort || busy) return
    setError(null)
    const run = await generateSite({ description: description.trim(), model: DEFAULT_MODEL })
    if (!run) return
    const result = run.response
    setLosses(result?.diagnostics?.map(({ message }) => message) ?? [])
    if (result?.partial) {
      setPartial(result.partial)
      return
    }
    if (!result?.dsl) {
      setError(run.error ?? result?.message ?? 'Не получилось составить сайт по описанию. Попробуйте описать бизнес подробнее')
      return
    }

    await saveGenerated(result.dsl, result.message)
  }

  async function saveGenerated(dsl: string, message: string | null) {
    setError(null)
    setSaving(true)
    const saveError = 'Сайт составлен, но не сохранился. Проверьте интернет и попробуйте ещё раз'
    let data: Site | null
    try {
      const saved = await createSite(dsl)
      if (saved.error || !saved.data) {
        setError(saveError)
        return
      }
      data = saved.data
    } catch {
      setError(saveError)
      return
    } finally {
      setSaving(false)
    }
    if (message) setNotice({ site: data, message })
    else onCreated(data)
  }

  function handleCancel() {
    if (status) cancel()
    else if (!saving) onClose()
  }

  if (partial && !notice) return (
    <form className="ui-panel p-5 space-y-3" onSubmit={(event) => {
      event.preventDefault()
      if (name.trim()) void saveGenerated(serializeDsl({ ...partial, name: name.trim() }), 'Сайт восстановлен частично.')
    }}>
      <label className="block">Введите название восстановленного сайта
        <input className="ui-field" value={name} onChange={(event) => setName(event.target.value)} required />
      </label>
      {error && <p role="alert">{error}</p>}
      <button className="ui-btn-primary" disabled={saving || !name.trim()}>Открыть в редакторе</button>
      <button type="button" className="ui-btn-secondary" onClick={() => setPartial(null)}>Вернуться к описанию</button>
    </form>
  )

  if (notice) {
    return (
      <div className="ui-panel p-5 sm:p-6">
        <h2 className="text-lg font-semibold tracking-tight mb-2">Сайт составлен</h2>
        <p className="text-sm text-amber-800 mb-4" role="status">{notice.message}</p>
        {losses.length > 0 && <ul className="mb-4 list-disc pl-5">{losses.map((loss, index) => <li key={index}>{loss}</li>)}</ul>}
        <button
          onClick={() => onCreated(notice.site)}
          className="ui-btn-primary"
        >
          Открыть в редакторе
        </button>
      </div>
    )
  }

  return (
    <div className="ui-panel p-5 sm:p-6">
      <h2 className="text-lg font-semibold tracking-tight mb-1">Сайт с ИИ</h2>
      <p className="text-sm text-ink-muted mb-5">
        Расскажите своими словами: чем занимаетесь, цены, адрес, часы работы и как с вами связаться.
        Проверьте факты на готовой странице перед публикацией.
      </p>

      <label htmlFor="generate-description" className="block text-sm font-medium mb-2">Описание</label>
      <textarea
        id="generate-description"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder={PLACEHOLDER}
        maxLength={DESCRIPTION_LIMITS.max}
        rows={5}
        disabled={busy}
        autoFocus
        className="ui-field mb-4 break-all"
      />
      <p className="-mt-2 mb-4 text-xs text-ink-muted">
        Не указывайте конфиденциальные данные и сведения, которые не должны появиться на сайте.
      </p>

      {status && (
        <p className="text-sm text-ink-muted mb-4" role="status" aria-live="polite">
          {GENERATION_STATUS_TEXT[status]}… {elapsed > 0 && <span className="tabular-nums">{elapsed} с</span>}
        </p>
      )}
      {saving && <p className="text-sm text-ink-muted mb-4" role="status">Сохраняем сайт…</p>}
      {error && <p className="text-sm text-red-600 mb-4" role="alert">{error}</p>}

      <div className="flex flex-wrap gap-2">
        <button
          onClick={handleGenerate}
          disabled={busy || tooShort}
          className="ui-btn-primary"
        >
          {saving ? 'Сохраняем…' : status ? 'Составляем…' : 'Создать сайт'}
        </button>
        <button
          onClick={handleCancel}
          disabled={saving}
          className="ui-btn-secondary"
        >
          {status ? 'Остановить' : 'Отмена'}
        </button>
      </div>
    </div>
  )
}
