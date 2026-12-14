// Песочница генерации (/playground): доступ, черновик описания и разбор журнала запуска.
// Без React и Supabase — чтобы проверялось тестами. Запрос к generation_runs делает компонент.
import { parseDsl, serializeDsl } from '../document/dsl'
import { documentSchema } from '../document/schema/document'
import { documentToMarkdown } from './documentMarkdown'

export const PLAYGROUND_PATH = '/playground'
const DRAFT_KEY = 'mdcard.playground.description'

/**
 * Песочница — для режима разработки и для пользователей из списка VITE_PLAYGROUND_USER_IDS (user_id через запятую;
 * это те же id, что в секрете GENERATION_UNLIMITED_USERS на сервере, но сам секрет во фронтенд не попадает).
 * Лимиты всё равно проверяет функция, это лишь вопрос показа страницы.
 */
export function playgroundAllowed(userId: string | undefined, options: { dev: boolean; ids?: string }): boolean {
  if (options.dev) return true
  if (!userId) return false
  return (options.ids ?? '').split(/[\s,]+/).filter(Boolean).includes(userId)
}

export function isPlaygroundPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, '') === PLAYGROUND_PATH
}

/** localStorage может быть недоступен или переполнен (приватное окно, запрет сайта) — страница работает и без него. */
export function loadDraft(): string {
  try {
    return localStorage.getItem(DRAFT_KEY) ?? ''
  } catch {
    return ''
  }
}

export function saveDraft(text: string): void {
  try {
    localStorage.setItem(DRAFT_KEY, text)
  } catch {
    // не сохранилось — не страшно
  }
}

/** Поля этапа, нужные песочнице. */
interface RunStage {
  stage: 'model' | 'autofix'
  attempt: number
  is_final: boolean
  output: string | null
  fixed_codes: string[] | null
  response_model: string | null
  latency_ms: number | null
  tokens_in: number | null
  tokens_out: number | null
  errors_count: number
  warnings_count: number
}

export interface PlaygroundRun {
  prompt_version: string
  pipeline_version: string | null
  attempts: RunStage[]
}

interface FixedCode {
  code: string
  count: number
  label: string
}

export interface RunSummary {
  promptVersion: string
  pipelineVersion: string
  responseModel: string | null
  latencyMs: number | null
  tokens: { in: number | null; out: number | null }
  errors: number
  warnings: number
  /** Что сделала обработка: код → сколько раз (журнал fixed_codes итоговой попытки) */
  fixedCodes: FixedCode[]
  /** Строки ответа модели, которых нет в итоговом документе: убраны или изменены обработкой */
  removedLines: string[]
}

const CODE_LABELS: Record<string, string> = {
  'ungrounded-contact': 'контакт или адрес, которого нет в описании, убран',
  'ungrounded-number': 'цена, длительность или часы, которых нет в описании, убраны',
  'ungrounded-currency': 'валюта, которой нет в описании, убрана',
  'placeholder-value': 'заглушка вместо значения убрана',
  'empty-field': 'пустое поле убрано',
  'hours-empty': 'блок часов без разбираемых строк убран',
  'empty-block': 'пустой блок убран',
  'map-no-address': 'карта без адреса убрана',
  'ungrounded-amenity': 'удобство, которого нет в описании, убрано',
  'ungrounded-amenity-text': 'число в уточнении удобства, которого нет в описании, — уточнение убрано',
  'ungrounded-review': 'отзыв (или его автор, оценка, дата), которых нет в описании, убран',
  'ungrounded-phrase': 'фраза, которой нет в описании, убрана (title — поле, текст — предложение, услуга — название)',
  'business-fixed': 'вид бизнеса приведён к выбранному или к «другому» (в описании нет слов ниши)',
  'profile-sections': 'разделы расставлены и названы по профилю ниши',
  'profile-style': 'тема и цвет ниши поставлены (модель их не задала)',
  'city-filled': 'город из описания записан в city (модель его не написала)',
  'title-is-city': 'title состоял только из города — убран',
  'map-added': 'добавлена карта «Как добраться» (адрес в шапке есть, карты не было)',
  'contacts-block-empty': 'блок контактов без контактов убран',
  'empty-dsl-field': 'пустое поле DSL убрано',
  'json-null-field': 'поле JSON со значением null или "" убрано',
  'phone-format': 'телефон приведён к виду +7 999 123-45-67',
  'contact-preserved': 'подтверждённый контакт сохранён из предыдущего варианта ответа',
  'primary-unknown': 'главный контакт указывал на несуществующий — убран',
  'unclosed-frontmatter': 'шапка закрыта `---`',
  'accent-low-contrast': 'акцентный цвет исправлен для читаемости',
}

function countFixedCodes(codes: readonly string[]): FixedCode[] {
  const counts = new Map<string, number>()
  for (const code of codes) counts.set(code, (counts.get(code) ?? 0) + 1)
  return [...counts].map(([code, count]) => ({ code, count, label: CODE_LABELS[code] ?? code }))
}

/**
 * Убирает поля архивного JSON со значением null или пустой строкой. Это нужно только песочнице:
 * в генерации такие поля отсекает схема Zod, поэтому функция живёт вне production-модулей.
 */
function dropEmptyFields(value: unknown): { value: unknown; removed: number } {
  let removed = 0
  function walk(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(walk)
    if (!node || typeof node !== 'object') return node

    const entries: [string, unknown][] = []
    for (const [key, item] of Object.entries(node)) {
      if (item === null || (typeof item === 'string' && !item.trim())) {
        removed++
      } else {
        entries.push([key, walk(item)])
      }
    }
    return Object.fromEntries(entries)
  }
  return { value: walk(value), removed }
}

/** Ответ без обёртки: убирает ```…``` вокруг и пояснения до документа. */
function extractHistoricalJson(output: string): string {
  let text = output.trim()
  const fenced = text.match(/```[a-zA-Z]*[ \t]*\r?\n([\s\S]*?)\r?\n?```/)
  if (fenced) text = fenced[1].trim()

  if (text.startsWith('[')) return text
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  return start >= 0 && end > start ? text.slice(start, end + 1) : text
}

/** Ответ модели до очистки. Архивные запуски могут содержать JSON. */
function markdownBeforeFixes(output: string, version: string | null): string | null {
  if (version?.startsWith('mdcard-markdown-dsl-')) {
    try {
      return serializeDsl(parseDsl(output).document)
    } catch {
      return null
    }
  }
  const document = extractHistoricalJson(output)
  try {
    const parsed = documentSchema.safeParse(dropEmptyFields(JSON.parse(document)).value)
    return parsed.success ? documentToMarkdown(parsed.data) : null
  } catch {
    return null
  }
}

const isStructural = (line: string) => line === '' || line === '---'

/** Строки из before, которых больше, чем в after (с учётом повторов), в порядке появления. */
function removedLines(before: string, after: string): string[] {
  const left = new Map<string, number>()
  for (const raw of after.split('\n')) {
    const line = raw.trim()
    left.set(line, (left.get(line) ?? 0) + 1)
  }
  const removed: string[] = []
  for (const raw of before.split('\n')) {
    const line = raw.trim()
    if (isStructural(line)) continue
    const rest = left.get(line) ?? 0
    if (rest > 0) left.set(line, rest - 1)
    else removed.push(line)
  }
  return removed
}

/**
 * Журнал запуска → сводка. Итог помечен is_final. Для сравнения до и после очистки берём сырой ответ той же попытки.
 */
export function summarizeRun(run: PlaygroundRun, finalMarkdown: string | null): RunSummary | null {
  const rows = run.attempts
  const final = rows.find((row) => row.is_final) ?? rows.at(-1)
  if (!final) return null
  const modelRow = rows.find((row) => row.stage === 'model' && row.attempt === final.attempt)
  const autofix = final.stage === 'autofix' ? final : undefined
  const before = modelRow?.output ? markdownBeforeFixes(modelRow.output, run.pipeline_version) : null
  return {
    promptVersion: run.prompt_version,
    pipelineVersion: run.pipeline_version ?? '',
    responseModel: modelRow?.response_model ?? null,
    latencyMs: modelRow?.latency_ms ?? null,
    tokens: { in: modelRow?.tokens_in ?? null, out: modelRow?.tokens_out ?? null },
    errors: final.errors_count,
    warnings: final.warnings_count,
    fixedCodes: countFixedCodes(autofix?.fixed_codes ?? []),
    removedLines: before !== null && finalMarkdown !== null ? removedLines(before, finalMarkdown) : [],
  }
}
