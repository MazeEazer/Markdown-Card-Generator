import { namesForeignCurrency } from './ground.ts'
import { formatHoursLine, parseHoursLine, parseTime } from '../domain/hours.ts'
import { parseRussianPhone } from '../domain/phone.ts'
import { normalizePrice } from '../domain/price.ts'
import type { DocumentJson } from '../schema/document.ts'
import { letters, stem } from './words.ts'
import type { HoursRow } from '../../types/card.ts'

/** Код в журнале (fixed_codes): удалена цена, длительность или блок часов, которых нет в описании. */
export const UNGROUNDED_NUMBER = 'ungrounded-number'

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
  const hourOk = facts.numbers.has(String(h)) || (h > 12 && facts.numbers.has(String(h - 12)))
  if (!hourOk) return false
  if (m === 0) return true
  const mm = String(m).padStart(2, '0')
  return new RegExp(`(?<!\\d)(?:${h}|${h > 12 ? h - 12 : h})[:.\\s]${mm}(?!\\d)`).test(facts.text)
}

const scheduleWords = (text: string): string[] =>
  (letters(text).match(/[\p{L}\d]+/gu) ?? []).map((word) => /\d/u.test(word) ? word : stem(word))

function mentionsScheduleNote(description: string[], note: string): boolean {
  const words = scheduleWords(note)
  return words.length >= 3 && description.some((_, start) =>
    words.every((word, offset) => {
      const actual = description[start + offset]
      return actual === word || Boolean(actual && word.length >= 4 && actual.length >= 4
        && (actual.startsWith(word) || word.startsWith(actual)))
    }),
  )
}

function readSchedule(lines: string[], description: string): { rows: HoursRow[]; notes: string[] } | null {
  const rows: HoursRow[] = []
  const notes: string[] = []
  let bareTime: { open: string; close: string } | undefined
  const source = scheduleWords(description)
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
    const closed = new Set(rows.filter((row) => row.closed).flatMap((row) => row.days))
    if (rows.some((row) => !row.closed) || (!closed.size && !/ежедневно|каждый день/i.test(description))) return null
    const days = [0, 1, 2, 3, 4, 5, 6].filter((day) => !closed.has(day))
    if (days.length) rows.unshift({ days, ...bareTime })
  }
  return { rows, notes }
}

export function groundNumbers(document: DocumentJson, description: string, fixed: string[]): string[] {
  const facts = descriptionFacts(description)
  const notes: string[] = []
  for (const section of document.sections) {
    if (section.type === 'services') {
      for (const item of section.items) {
        if (item.price) {
          const price = normalizePrice(item.price) ?? item.price
          if (namesForeignCurrency(price) || !priceGrounded(facts, price)) {
            delete item.price
            fixed.push(UNGROUNDED_NUMBER)
          } else if (price !== item.price) {
            item.price = price
            fixed.push('price-not-number')
          }
        }
        if (item.duration && !durationGrounded(facts, item.duration)) {
          delete item.duration
          fixed.push(UNGROUNDED_NUMBER)
        }
      }
    }
    if (section.type === 'hours') {
      const schedule = readSchedule(section.lines, description)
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
