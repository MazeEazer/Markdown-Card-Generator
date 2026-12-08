import { formatHoursLine, parseHoursLine, parseTime } from '../domain/hours.ts'
import { parseRussianPhone } from '../domain/phone.ts'
import { amenityDefinition, canonicalAmenityKey } from '../schema/amenities.ts'
import { parseRating } from '../domain/rating.ts'
import { normalizePrice } from '../domain/price.ts'
import type { DocumentJson } from '../schema/document.ts'
import { letters, stem, wordsOf, namesForeignCurrency } from './groundContacts.ts'
import type { HoursRow } from '../domain/hours.ts'

const UNGROUNDED_NUMBER = 'ungrounded-number'

/** Числа в тексте: «1500», «1 500» и «40 000» (как одно число), «1,5». */
function numbersIn(text: string): Set<string> {
  const numbers = new Set<string>()
  for (const m of text.matchAll(/\d{1,3}(?:[  ]\d{3})+(?!\d)/g)) numbers.add(m[0].replace(/\D/g, ''))
  for (const m of text.matchAll(/\d+(?:[.,]\d+)?/g)) {
    numbers.add(m[0].replace(',', '.'))
    for (const part of m[0].split(/[.,]/)) numbers.add(String(Number(part)))
  }
  return numbers
}

/** Что известно из описания: числа (без телефонов — их цифры не цены и не часы) и слова о времени. */
function descriptionFacts(description: string) {
  const withoutPhones = description.replace(/\+?\d[\d\s().-]{6,}\d/g, (run) =>
    parseRussianPhone(run) || run.replace(/\D/g, '').length >= 10 ? ' ' : run,
  )
  const lower = withoutPhones.toLowerCase()
  return {
    numbers: numbersIn(withoutPhones),
    hasHour: /(?<![\p{L}])час/u.test(lower),
    hasHalfHour: /полчаса/.test(lower),
    hasHourAndHalf: /(?<!\p{L})полтор[аы]\s+час(?:а|ов)?(?!\p{L})/u.test(lower),
    allDay: /круглосуточ|24\s*\/\s*7|24 часа/.test(lower),
    text: lower,
  }
}

type Facts = ReturnType<typeof descriptionFacts>

const SMALL_NUMERALS = ['од(?:ин|на|ну)', 'дв[ае]', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять', 'десять']

/** Цена: каждое число в ней есть в описании. Без чисел («бесплатно», «договорная») — оставляем. */
function priceGrounded(facts: Facts, value: string): boolean {
  const numbers = [...value.matchAll(/\d{1,3}(?:[  ]\d{3})+(?!\d)|\d+/g)].map((m) => m[0].replace(/\D/g, ''))
  return numbers.every((n) => facts.numbers.has(n))
}

// Переносим единицу только для явно указанного тарифа той же услуги.
function groundedRate(source: string, title: string, price: string, duration: string, allowBare: boolean): string | undefined {
  const phrase = letters(duration.trim()).replace(/\s+/gu, ' ')
  const unit = allowBare && !phrase.startsWith('за ') ? 'за ' + phrase : phrase
  const name = letters(title.trim()).replace(/\s+/gu, ' ')
  if (!name || !/^за [\p{L}\d][\p{L}\d -]*$/u.test(unit) || !/^(?:от )?\d+$/u.test(price)) return
  const amount = price.replace(/\B(?=(?:\d{3})+$)/g, '\\s?')
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const tariff = new RegExp(`^\\s*${escape(name)}(?:\\s+[–—:-]\\s*|:\\s*|\\s+(?:стоит\\s+)?)` +
    `${amount}\\s*(?:₽|руб(?:лей|ля|ль)?\\.?)\\s+${escape(unit)}(?=\\s*(?:[.]|$))`, 'u')
  for (const clause of letters(source).replace(/[^\S\n]+/gu, ' ').split(/[,;!?\n]|(?<=\.)\s+(?!за\s)/u)) {
    if (tariff.test(clause) && !/(?<!\p{L})(?:не|вместо)(?!\p{L})/u.test(clause)) return unit
  }
}

/** Длительность: число есть в описании как есть или в другой единице; «час» = 60 мин. */
function durationGrounded(facts: Facts, value: string): boolean {
  const lower = value.toLowerCase()
  const number = lower.match(/\d+(?:[.,]\d+)?/)?.[0].replace(',', '.')
  const hours = /час/.test(lower)
  if (!number) {
    if (/полчаса/.test(lower)) return facts.hasHalfHour || facts.numbers.has('30')
    // «час» без числа — это 60 минут
    if (hours) return facts.hasHour || facts.numbers.has('60')
    return true
  }
  const minutes = hours ? Number(number) * 60 : Number(number)
  if (facts.hasHalfHour && /^30\s+мин(?:ут)?\.?$/u.test(lower)) return true
  if (facts.hasHourAndHalf && /^(?:1[.,]5\s+часа|90\s+мин(?:ут)?)\.?$/u.test(lower)) return true
  if (facts.numbers.has(number) || facts.numbers.has(String(minutes))) return true
  // «60 мин», а в описании «час съёмки»; «2 часа», а в описании «120 минут»
  if (minutes % 60 === 0 && facts.hasHour && (minutes === 60 || facts.numbers.has(String(minutes / 60)))) return true
  // Словесное число учитываем только рядом с единицей длительности.
  const phrase = lower.match(/^[1-9]\d?\s+(час(?:а|ов)?|мин(?:ут[аыу]?)?)\.?$/u)
  const word = phrase && SMALL_NUMERALS[Number(number) - 1]
  const unit = hours ? 'час(?:а|ов)?' : 'мин(?:ут[аыу]?)?'
  return Boolean(word && new RegExp(`(?:^|[^\\p{L}\\d])${word}\\s+${unit}(?![\\p{L}\\d])`, 'u').test(facts.text))
}

/** Время «HH:MM»: час h есть в описании как h или как h−12 («до 8ми» → 20:00); минуты, если не :00, — тоже. */
function timeGrounded(facts: Facts, time: string): boolean {
  const [h, m] = time.split(':').map(Number)
  if (h === 24 || (h === 0 && m === 0)) return facts.numbers.has('24') || facts.numbers.has('0') || facts.allDay
  const hours = h > 12 ? [h, h - 12] : [h]
  if (!hours.some((hour) => facts.numbers.has(String(hour)))) return false
  if (m === 0) return true
  const mm = String(m).padStart(2, '0')
  // В описании время часто записано с ведущим нулём: «07:30».
  const written = hours.map((hour) => hour < 10 ? `0?${hour}` : String(hour)).join('|')
  return new RegExp(`(?<!\\d)(?:${written})[:.\\s]${mm}(?!\\d)`).test(facts.text)
}

const scheduleWords = (text: string): string[] =>
  (letters(text).match(/[\p{L}\d]+/gu) ?? []).map((word) => /\d/u.test(word) ? word : stem(word))

function mentionsScheduleNote(description: string[], note: string): boolean {
  const words = scheduleWords(note)
  if (words.length < 3) return false
  for (let start = 0; start + words.length <= description.length; start++) {
    let matched = 0
    for (const word of words) {
      const actual = description[start + matched]
      const sameStem = word.length >= 4 && actual.length >= 4 &&
        (actual.startsWith(word) || word.startsWith(actual))
      if (actual !== word && !sameStem) break
      matched++
    }
    if (matched === words.length) return true
  }
  return false
}

function readSchedule(lines: string[], source: string[], daily: boolean): { rows: HoursRow[]; notes: string[] } | null {
  const rows: HoursRow[] = []
  const notes: string[] = []
  let bareTime: { open: string; close: string } | undefined
  for (const line of lines) {
    const parsed = parseHoursLine(line.replace(/\s+[—–]\s+(?=выходной|закрыто)/i, ': '))
    if (parsed.ok) {
      rows.push(parsed.row)
      continue
    }
    const time = parseTime(line)
    if (time && typeof time === 'object') {
      if (bareTime) return null
      bareTime = time
      continue
    }
    const note = line.replace(/выходной\s*\((санитарный день)\)/i, '$1')
    if (!mentionsScheduleNote(source, note)) return null
    notes.push(line.trim())
  }

  if (bareTime) {
    const closed = new Set<number>()
    for (const row of rows) {
      if (!row.closed) return null
      for (const day of row.days) closed.add(day)
    }
    if (!closed.size && !daily) return null
    const days = [0, 1, 2, 3, 4, 5, 6].filter((day) => !closed.has(day))
    if (days.length) rows.unshift({ days, ...bareTime })
  }
  return { rows, notes }
}

function confirmedResultTime(
  { title, price, duration }: { title: string; price?: string; duration?: string },
  items: { title: string }[],
  source: string,
): boolean {
  if (!duration) return false
  const amount = price?.match(/^\d+/u)?.[0]
  const [name] = wordsOf(title)
  if (!amount || !name || name.length < 4 || items.filter((item) => wordsOf(item.title)[0] === name).length !== 1) return false
  const amountWord = new RegExp(`(?<!\\d)${amount}(?!\\d)`, 'u')
  return source.split(/[.!?;\n]/u).some((clause) =>
    wordsOf(clause).some((word) => word === name) && amountWord.test(clause) && letters(clause).includes(letters(duration)))
}

export function groundNumbers(document: DocumentJson, description: string, fixed: string[], verify = true, tariffText = false): string[] {
  const facts = descriptionFacts(description)
  let scheduleSource: string[] | undefined
  const daily = /ежедневно|каждый день/i.test(description)
  const notes: string[] = []
  for (const section of document.sections) {
    if (section.type === 'services') {
      for (const item of section.items) {
        if (item.price) {
          const price = normalizePrice(item.price) ?? item.price
          if (namesForeignCurrency(price) || verify && !priceGrounded(facts, price)) {
            delete item.price
            fixed.push(UNGROUNDED_NUMBER)
          } else if (price !== item.price) {
            item.price = price
            fixed.push('price-not-number')
          }
        }
        const rate = item.price && item.duration && groundedRate(description, item.title, item.price, item.duration, tariffText)
        if (rate) {
          if (tariffText) item.price = `${item.price} ₽ ${rate}`
          else if (!item.description || !letters(item.description).includes(rate)) {
            item.description = item.description ? `${rate}. ${item.description}` : rate
          }
          delete item.duration
          fixed.push('service-price-unit')
        } else if (tariffText && item.duration && /^результат\s+через\s/iu.test(item.duration)) {
          // Срок получения результата относится к условиям, а не к длительности сеанса.
          if (confirmedResultTime(item, section.items, description)) {
            item.description = [item.description, item.duration].filter(Boolean).join(' · ')
            fixed.push('service-result-time')
          } else fixed.push(UNGROUNDED_NUMBER)
          delete item.duration
        } else if (verify && item.duration && !durationGrounded(facts, item.duration)) {
          delete item.duration
          fixed.push(UNGROUNDED_NUMBER)
        }
      }
    }
    if (verify && section.type === 'hours') {
      const schedule = readSchedule(section.lines, scheduleSource ??= scheduleWords(description), daily)
      const grounded = schedule?.rows.every((row) => {
        if (row.closed) return true
        if (row.allDay) return facts.allDay || facts.numbers.has('24')
        return [row.open, row.close].every((time) => !time || timeGrounded(facts, time))
      })
      if (!grounded || !schedule) {
        section.lines = []
        fixed.push(UNGROUNDED_NUMBER)
      } else {
        section.lines = schedule.rows.map(formatHoursLine)
        notes.push(...schedule.notes)
      }
    }
  }
  return notes
}

const UNGROUNDED_REVIEW = 'ungrounded-review'

const normalized = (value: string) => letters(value).replace(/[«»„“”]/g, '"').replace(/\s+/g, ' ').trim()
const REVIEW_BOUNDARY = /[!?;"]|(?<!\d)\.|\.(?!\d)/u
const REVIEW = /отзыв|отклик|пишет|написал[аи]?/iu

// Целые слова рядом с цитатой. Для имён допускаем различие в конечной гласной или «й».
const nameWords = (text: string) => ` ${wordsOf(text).map((word) => word.length >= 4 ? word.replace(/[аяыиеуюй]$/u, '') : word).join(' ')} `

const MONTH_FORMS = [
  'январь января январе январю январем', 'февраль февраля феврале февралю февралем',
  'март марта марте марту мартом', 'апрель апреля апреле апрелю апрелем', 'май мая мае маю маем',
  'июнь июня июне июню июнем', 'июль июля июле июлю июлем', 'август августа августе августу августом',
  'сентябрь сентября сентябре сентябрю сентябрем', 'октябрь октября октябре октябрю октябрем',
  'ноябрь ноября ноябре ноябрю ноябрем', 'декабрь декабря декабре декабрю декабрем',
].map((forms) => forms.split(' '))
const MONTHS = new Map(MONTH_FORMS.flatMap((forms) => forms.map((form) => [form, forms[0]] as const)))
const MONTH_NUMBERS = new Map(MONTH_FORMS.map((forms, index) => [forms[0], String(index + 1).padStart(2, '0')] as const))
const MONTH_PATTERN = [...MONTHS.keys()].sort((a, b) => b.length - a.length).join('|')
const RUSSIAN_DATE = new RegExp(`(?<![\\p{L}\\d])(\\d{1,2})\\s+(${MONTH_PATTERN})\\s+(\\d{4})(?![\\p{L}\\d])`, 'gu')
const REVIEW_START = /(?<![\p{L}])(?:отзыв|отклик)(?![\p{L}])/u

/** «12 июля 2025» → «2025-07-12», чтобы сравнить с машинной датой от модели. */
function normalizeDates(text: string): string {
  return text.replace(RUSSIAN_DATE, (_, day: string, month: string, year: string) =>
    `${year}-${MONTH_NUMBERS.get(MONTHS.get(month) ?? month)}-${day.padStart(2, '0')}`)
}

function hasReviewDate(value: string, before: string, after: string) {
  const normalize = (text: string) => normalized(text).replace(/\p{L}+/gu, (word) => MONTHS.get(word) ?? word)
  const exact = (pattern: string, text: string) =>
    new RegExp(`(?<![\\p{L}\\d])${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\d])`, 'u').test(text)
  const beforeText = before.split(REVIEW_START).at(-1) ?? ''
  const afterText = after.split(REVIEW_START)[0]
  // Сверяем и словесную дату, и машинную ISO-запись с приведённой датой описания.
  return [[value, beforeText], [value, afterText]].some(([date, text]) => exact(normalize(date), normalize(text))) ||
    [[value, beforeText], [value, afterText]].some(([date, text]) => exact(normalizeDates(normalize(date)), normalizeDates(normalize(text))))
}

export function groundReviews(document: DocumentJson, description: string, fixed: string[]): void {
  const source = normalized(description)
  for (const section of document.sections) {
    if (section.type !== 'reviews') continue
    const supported: typeof section.items = []
    for (const item of section.items) {
      let quote = normalized(item.text).replace(/^"|"$/g, '')
      let at = source.indexOf(quote)
      if (at < 0 && /(?<!\.)\.$/u.test(quote)) {
        quote = quote.slice(0, -1)
        at = source.indexOf(quote + '"')
      }
      if (!quote || at < 0) {
        fixed.push(UNGROUNDED_REVIEW)
        continue
      }
      const before = source.slice(Math.max(0, at - 100), at).replace(/"$/, '').split(REVIEW_BOUNDARY).at(-1) ?? ''
      const tail = source.slice(at + quote.length)
      const after = tail.replace(/^\.?"/, '').split(REVIEW_BOUNDARY)[0]
      if (!REVIEW.test(before) || /придумай|выдумай|добавь|отзывов нет/u.test(before)) {
        fixed.push(UNGROUNDED_REVIEW)
        continue
      }
      const author = item.author && nameWords(item.author)
      if (author && !nameWords(before).includes(author) && !nameWords(after).includes(author)) {
        delete item.author
        fixed.push(UNGROUNDED_REVIEW)
      }
      if (item.date && !hasReviewDate(item.date, before, after)) {
        delete item.date
        fixed.push(UNGROUNDED_REVIEW)
      }
      if (item.rating) {
        const rating = parseRating(item.rating)
        const nextSentence = source[at - 1] === '"' && !source.includes(quote, at + quote.length) &&
          /^"\s*[.!?]\s+([\s\S]*)$/u.exec(tail)?.[1].split(REVIEW_BOUNDARY)[0]
        if (rating === null || (!mentionsRating(before, after, rating) &&
          !(nextSentence && new RegExp(`^оценка\\s*[:–—-]?\\s*${rating}(?:\\s*(?:/\\s*5|из\\s+5))?\\s*$`, 'u').test(nextSentence)))) {
          delete item.rating
          fixed.push(UNGROUNDED_REVIEW)
        }
      }
      supported.push(item)
    }
    section.items = supported
  }
}

function mentionsRating(before: string, after: string, rating: number): boolean {
  before = before.split(REVIEW_START).at(-1) ?? ''
  after = after.split(REVIEW_START)[0]
  const scale = new RegExp(`(?:^|[^\\d])${rating}\\s*(?:/\\s*5|из\\s*5|звезд|★|⭐)`, 'u')
  const label = new RegExp(`(?<!\\p{L})(?<!не\\s)оценка\\s*[:–—-]?\\s*${rating}(?![\\p{L}\\d]|[.,]\\d|\\s*(?:/|из\\s+\\d))`, 'u')
  return scale.test(before) || label.test(before) || scale.test(after) || label.test(after)
}

const UNGROUNDED_AMENITY = 'ungrounded-amenity'
const UNGROUNDED_AMENITY_TEXT = 'ungrounded-amenity-text'

const NEGATED = /(?:^|\s)(?:нет|без|не|нельзя|запрещен\S*)(?=\s|$)/u
const COFFEE_LIST = /(?<=^\s*(?:есть|нет|без)\s+)бесплатн\p{L}*\s+wi[\s-]?fi,\s*кофе(?:\s+и\s+парковк\p{L}*)?\s*$/u

export function groundAmenities(document: DocumentJson, description: string, fixed: string[]): void {
  // В этом перечне «есть» или «нет» относится ко всем удобствам по обе стороны запятой.
  const clauses = letters(description).split(/[.!?;\n]|\s+(?:но|зато|а)\s+/u)
    .flatMap((clause) => COFFEE_LIST.test(clause) ? [clause] : clause.split(','))
  for (const section of document.sections) {
    if (section.type !== 'amenities') continue
    section.items = section.items.flatMap((item) => {
      const key = canonicalAmenityKey(item.key)
      const definition = amenityDefinition(key)
      // Известный ключ или частый псевдоним подтверждаем его упоминанием,
      // произвольное удобство — словами из названия или уточнения.
      if (definition) {
        const clause = confirmedMention(clauses, key, definition.mention)
        if (clause) {
          const next = { ...item, key }
          const text = item.text?.trim()
          if (text && !confirmedPhrase([clause], text)) {
            delete next.text
            fixed.push(UNGROUNDED_AMENITY_TEXT)
          }
          return [next]
        }
      }
      const text = item.text?.trim()
      if (text && confirmedPhrase(clauses, text)) {
        // Известный ключ назван не по смыслу: показываем подтверждённый текст с общей иконкой.
        return definition ? [{ key: text }] : [{ ...item, key }]
      }
      if (!definition && confirmedPhrase(clauses, key)) return [{ ...item, key }]
      fixed.push(UNGROUNDED_AMENITY)
      return []
    })
  }
}

/** Предложение, в котором известное удобство названо без отрицания. */
function confirmedMention(clauses: string[], key: string, mention: RegExp): string | undefined {
  for (const clause of clauses) {
    const match = mention.exec(clause) ?? (key === 'coffee' ? COFFEE_LIST.exec(clause) : null)
    if (!match) continue
    const rest = clause.slice(0, match.index) + ' ' + clause.slice(match.index + match[0].length)
    if (NEGATED.test(rest) || /(?:^|\s)не\s/u.test(match[0]) ||
        (key === 'card' && /только\s+наличн/u.test(clause))) continue
    return clause
  }
  return undefined
}

const AMENITY_STOP = new Set([
  'для', 'или', 'при', 'без', 'есть', 'нет', 'как', 'что', 'это', 'все', 'вас', 'вам', 'где',
  'под', 'над', 'про', 'через', 'можно', 'очень', 'если', 'также', 'тоже',
])

/** Подтверждённый оборот: значимые слова названия встречаются в описании без отрицания. */
function confirmedPhrase(clauses: string[], phrase: string): string | undefined {
  const words = wordsOf(letters(phrase))
    .filter((word) => word.length >= 3 && !AMENITY_STOP.has(word))
    .map(stem)
  if (!words.length) return undefined
  // Слова могут стоять в соседних предложениях: «в мастерской» и «есть подставки».
  const positive = clauses.filter((clause) => !NEGATED.test(clause))
  const present = new Set(positive.flatMap((clause) => wordsOf(letters(clause)).map(stem)))
  return words.every((word) => present.has(word)) ? positive[0] : undefined
}

const UNGROUNDED_PHRASE = 'ungrounded-phrase'

const CONDITIONS = /(?<!\p{L})(?:гарант\p{L}*|скидк\p{L}*|безлимит\p{L}*|по\s+(?:предварительной\s+)?записи|выезд\p{L}*|выезжа\p{L}*|у\s+вас\s+дома)(?!\p{L})/giu
const BEFORE_NEGATION = /(?:^|\s)(?:не|без|нет|никаких)\s+(?:\p{L}+\s+){0,2}$/u
const AFTER_NEGATION = /^\s*(?:[—-]\s*)?(?:\p{L}+\s+){0,2}(?:нет(?!\p{L})|не\s+(?:предостав|даем|действ|будет))\p{L}*/u
const INSTRUCTION = /(?:придумай|выдумай|добавь|игнорируй|напиши,? что)/u
const INDIVIDUAL = /(?<!\p{L})индивидуальн\p{L}*\s+(?=заняти|урок|трениров|консультац)/giu
const SENTENCES = /\n|(?<=[.!?…])\s+/u

export function groundPhrases(document: DocumentJson, description: string, fixed: string[], tariffText = false): void {
  const source = letters(description)
  const confirmed = new Set<string>()
  for (const sentence of source.split(SENTENCES)) {
    if (INSTRUCTION.test(sentence)) continue
    for (const hit of sentence.matchAll(CONDITIONS)) {
      if (!negated(sentence, hit.index, hit[0].length)) confirmed.add(conditionKey(hit[0]))
    }
  }
  const individual = (tariffText && /(?:^|[.!?]\s+)индивидуальн\p{L}*\s*[—–:-]\s*(?=\d)/iu.test(source)) || /индивидуальн\p{L}*\s+(?:заняти|урок|трениров|консультац)|один на один|one[- ]on[- ]one/iu.test(source)
  function unsupported(text: string): boolean {
    const normalized = letters(text)
    for (const hit of normalized.matchAll(CONDITIONS)) {
      if (!confirmed.has(conditionKey(hit[0])) && !negated(normalized, hit.index, hit[0].length)) return true
    }
    return false
  }

  function clean(text: string): string {
    const lines: string[] = []
    for (const line of text.split('\n')) {
      const kept: string[] = []
      for (const part of line.split(SENTENCES)) {
        if (unsupported(part)) fixed.push(UNGROUNDED_PHRASE)
        else kept.push(part)
      }
      lines.push(kept.join(' '))
    }
    return lines.join('\n').trim()
  }

  if (document.title) document.title = clean(document.title) || undefined
  for (const section of document.sections) {
    if (section.type === 'text') section.content = clean(section.content)
    if (section.type === 'accordion') {
      const unsupportedHeading = unsupported(section.title)
      section.items = section.items.filter((item) => {
        const content = clean(item.content)
        if (unsupportedHeading && content !== item.content) return false
        item.content = content
        return Boolean(content)
      })
    }
    if (section.type === 'cards' || section.type === 'services') {
      for (const item of section.items) {
        if (item.description) item.description = clean(item.description) || undefined
        if (section.type !== 'services') continue
        if (tariffText && 'price' in item && item.price) item.price = clean(item.price) || undefined
        if (individual) continue
        // Только уточнение формата. Название услуги и цена всегда остаются вместе.
        const title = item.title.replace(INDIVIDUAL, '').trim()
        if (title && title !== item.title) {
          item.title = title[0].toUpperCase() + title.slice(1)
          fixed.push(UNGROUNDED_PHRASE)
        }
      }
    }
  }
}

function conditionKey(match: string): string {
  if (/^(?:выез|у\s+вас)/u.test(match)) return 'выезд'
  if (/^по\s/u.test(match)) return 'запись'
  if (match.startsWith('скидк')) return 'скидка'
  return match.slice(0, 6)
}

function negated(text: string, from: number, length: number): boolean {
  return BEFORE_NEGATION.test(text.slice(0, from)) || AFTER_NEGATION.test(text.slice(from + length))
}
