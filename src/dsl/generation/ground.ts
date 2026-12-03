import { MAX_LINK, USERNAME_CONTACTS, usernameFromLink } from '../domain/contacts.ts'
import { parseRussianPhone } from '../domain/phone.ts'
import type { DocumentJson } from '../schema/document.ts'
import { CONTACT_NAMES, type ContactName } from '../schema/frontmatter.ts'
import { CITY_ALIASES } from './cities.ts'
import { letters, stemMatcher, wordsOf } from './words.ts'

/** Код в журнале (fixed_codes) для каждого удалённого поля. */
export const UNGROUNDED = 'ungrounded-contact'
/** Код для валюты, не названной в описании. */
export const UNGROUNDED_CURRENCY = 'ungrounded-currency'

/**
 * Как валюту называют в описании. «тг» сюда не входит: в описании «тг ivan_borodach» — это Telegram,
 * а GigaChat-3-Lightning прочитал его как тенге (currency: KZT, «1500 тг»).
 */
const CURRENCY_WORDS: Record<string, RegExp> = {
  KZT: /тенге|₸|\bkzt\b/i,
  USD: /доллар|\$|\busd\b/i,
  EUR: /евро|€|\beur\b/i,
  BYN: /белорусск\S* руб|бел\.\s*руб|\bbyn\b/i,
  UAH: /гривн|₴|\buah\b/i,
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Адрес без протокола, www и косой черты в конце, в нижнем регистре. */
const bareUrl = (url: string) => url.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '')

/** Слова перед номером: номер для звонков или только для мессенджера (правило 6 промпта). */
const CALL_WORDS = /звон|телефон|тел\.|phone|моб/i
const MESSENGER_WORDS = /whats\s?app|в[ао]тс?апп?|вацап|viber|вайбер|telegram|телеграмм?|(?<![\p{L}])(?:тг|tg|wa|max|макс)(?![\p{L}])/iu

/** Начало предложения до номера: по нему понятно, для чего номер дан. */
function sentenceBefore(description: string, at: number): string {
  const before = description.slice(Math.max(0, at - 40), at)
  return before.slice(Math.max(...['.', '!', '?', ';', '\n'].map((c) => before.lastIndexOf(c))) + 1)
}

/** Номер для звонков: перед ним в том же предложении есть слово про звонок или нет слова про мессенджер. */
function forCalls(description: string, at: number): boolean {
  const sentence = sentenceBefore(description, at)
  return CALL_WORDS.test(sentence) || !MESSENGER_WORDS.test(sentence)
}

/** Номер для мессенджера: есть слово про мессенджер или нет слова про звонок («по телефону 8 912…» — не WhatsApp). */
function forMessenger(description: string, at: number): boolean {
  const sentence = sentenceBefore(description, at)
  return MESSENGER_WORDS.test(sentence) || !CALL_WORDS.test(sentence)
}

/** Служебные слова адреса: в описании их могут не писать или писать иначе. */
const ADDRESS_STOP_WORDS = new Set([
  'ул', 'улица', 'пр', 'просп', 'проспект', 'пер', 'переулок', 'бул', 'бульвар', 'ш', 'шоссе', 'наб', 'набережная',
  'пл', 'площадь', 'д', 'дом', 'к', 'корп', 'корпус', 'стр', 'строение', 'кв', 'оф', 'офис', 'кабинет', 'каб',
  'этаж', 'эт', 'район', 'р-н', 'мкр', 'микрорайон', 'г', 'город', 'пос', 'поселок', 'вход', 'street', 'st', 'avenue', 'ave',
])

const LATIN = [
  'a', 'b', 'v', 'g', 'd', 'e', 'zh', 'z', 'i', 'y', 'k', 'l', 'm', 'n', 'o', 'p',
  'r', 's', 't', 'u', 'f', 'kh', 'ts', 'ch', 'sh', 'shch', '', 'y', '', 'e', 'yu', 'ya',
]
const transliterate = (word: string) => letters(word).replace(/[а-я]/g, (char) => LATIN[char.charCodeAt(0) - 1072])

const numbersOf = (text: string) => text.match(/\d+/g) ?? []

/** Что есть в описании: телефоны, слова-имена и адреса. */
function groundTruth(description: string) {
  const lower = description.toLowerCase()
  const urls = bareUrl(lower.replace(/[a-z]+:\/\//g, '').replace(/(^|[\s(«"])www\./g, '$1'))
  // Номера в любой записи: «8-999-123-45-67», «+7 (999) 123 45 67», wa.me/7999…
  const matches = [...description.matchAll(/\+?\d[\d\s().-]{6,}\d/g)]
  const runs = matches.map((m) => m[0])
  const phones = new Set(runs.flatMap((run) => parseRussianPhone(run)?.e164 ?? []))
  // phone — кнопка «Позвонить»: только номер, данный для звонков (не «пишите в вотсап …»)
  const numberKey = (run: string) => parseRussianPhone(run)?.e164 ?? run.replace(/\D/g, '')
  const callNumbers = new Set(matches.filter((m) => forCalls(description, m.index)).map((m) => numberKey(m[0])))
  // whatsapp — номер, данный для мессенджера или без уточнения (Lightning записал в whatsapp номер «по телефону»)
  const messengerNumbers = new Set(matches.filter((m) => forMessenger(description, m.index)).map((m) => numberKey(m[0])))

  // Граница имени: «olga.nails» не найдено в «olga.nails.ekb» — точка перед буквой продолжает имя
  const descNumbers = new Set(numbersOf(description))
  const hasStem = stemMatcher(description)
  const latinWords = new Set(wordsOf(description).filter((word) => /^[a-z-]{4,}$/.test(word)))
  const hasStreet = (word: string) => {
    if (hasStem(word)) return true
    if (!/^[а-я-]+$/u.test(word)) return false
    const latin = transliterate(word)
    // «ул. Баумана» в русском адресе может быть «Bauman st.» в описании.
    return latinWords.has(latin) || (word.endsWith('а') && latinWords.has(latin.slice(0, -1)))
  }
  const hasWord = (word: string) => new RegExp(`(?<![\\w.])${escape(word.toLowerCase())}(?![\\w]|\\.\\w)`, 'u').test(lower)
  return {
    /** Номер есть в описании и дан для мессенджера или без уточнения (для whatsapp) */
    messengerPhone(value: string): boolean {
      return messengerNumbers.has(parseRussianPhone(value)?.e164 ?? value.replace(/\D/g, ''))
    },
    /** Номер есть в описании и дан для звонков (для phone) */
    callPhone(value: string): boolean {
      return callNumbers.has(parseRussianPhone(value)?.e164 ?? value.replace(/\D/g, ''))
    },
    username(contact: ContactName, value: string): boolean {
      const name = usernameFromLink(contact, value) ?? value.trim().replace(/^@/, '')
      return name.length > 0 && hasWord(name)
    },
    email: (value: string) => hasWord(value.trim()),
    /** Адрес: каждое значимое слово — по основе, каждое число (дом, этаж, кабинет) — как есть */
    address(value: string): boolean {
      const words = wordsOf(value).filter((w) => w.length >= 3 && !ADDRESS_STOP_WORDS.has(w))
      return words.every(hasStreet)
        && numbersOf(value).every((n) => descNumbers.has(n))
    },
    /** Город: по основе слов или по сокращению / английскому названию */
    city(value: string): boolean {
      const city = letters(value).trim()
      if (CITY_ALIASES[city]?.some((alias) => new RegExp(`(?<![\\p{L}])${escape(alias)}(?![\\p{L}])`, 'u').test(letters(description)))) return true
      const words = wordsOf(value).flatMap((w) => w.split('-')).filter((w) => w.length >= 3 && w !== 'на')
      return words.length > 0 && words.every(hasStem)
    },
    /**
     * Ссылка с путём — нужен адрес целиком, без пути — достаточно домена. Ссылка на профиль (t.me, vk.com,
     * instagram.com, wa.me) — по имени пользователя или номеру: «инстаграм maria_foto_ekb» подтверждает
     * https://instagram.com/maria_foto_ekb.
     */
    url(value: string): boolean {
      const url = bareUrl(value)
      if (url.length > 0 && urls.includes(url)) return true
      for (const contact of USERNAME_CONTACTS) {
        const name = usernameFromLink(contact, value)
        if (name && /^(?:https?:\/\/)?(?:www\.|m\.)?[a-z.]+\//i.test(value.trim()) && hasWord(name)) return true
      }
      const wa = value.trim().match(/^(?:https?:\/\/)?(?:wa\.me|api\.whatsapp\.com\/send\?phone=)\/?(\+?\d+)/i)
      return Boolean(wa && phones.has(parseRussianPhone(wa[1])?.e164 ?? ''))
    },
  }
}

type Truth = ReturnType<typeof groundTruth>

/** Есть ли значение контакта в описании. */
function grounded(truth: Truth, contact: string, value: string): boolean {
  switch (contact) {
    case 'whatsapp':
      return truth.messengerPhone(value)
    case 'telegram':
    case 'vk':
    case 'instagram':
      return truth.username(contact, value)
    case 'max':
      return MAX_LINK.test(value.trim()) ? truth.url(value) : truth.username('max', value)
    case 'email':
      return truth.email(value)
    default:
      return truth.url(value)
  }
}

// «1500 тг ivan» может указывать Telegram. В конце цены «1500 тг» — сумма в тенге.
const FOREIGN_AMOUNT = /(?:\d\s*(?:тенге|доллар|евро|гривн|белорусск|бел\.\s*руб|фунт|юан|йен|иен|дирхам|(?:(?!₽)\p{Sc}))|(?:(?!₽)\p{Sc})\s*\d)/iu
const CURRENCY_CODES = new Set(Intl.supportedValuesOf('currency'))
const COMMON_CODES = new Set(['KZT', 'USD', 'EUR', 'BYN', 'UAH', 'GBP', 'CNY', 'JPY', 'AED'])
const TENGE_AMOUNT = /\d\s*тг(?![\p{L}\d]|\s*[@a-z0-9_])/iu
const FOREIGN_PRICE_LABEL = /(?:цены|цен[аы]|стоимость)\s+в\s+(?:тенге|доллар|евро|гривн|белорусск|фунт|юан|дирхам|kzt|usd|eur|byn|uah|gbp|cny|aed)/iu

export function namesForeignCurrency(description: string, currency?: string): boolean {
  if (FOREIGN_AMOUNT.test(description) || FOREIGN_PRICE_LABEL.test(description) || TENGE_AMOUNT.test(description)) return true
  for (const match of description.matchAll(/\d\s*([a-z]{3})\b/gi)) {
    const code = match[1].toUpperCase()
    if (code !== 'RUB' && (COMMON_CODES.has(code) || (match[1] === code && CURRENCY_CODES.has(code)))) return true
  }
  if (!currency || currency === 'RUB') return false
  const named = CURRENCY_WORDS[currency]
  // Символ доллара вне денежного контекста может быть частью кода или ссылки.
  if (named && currency !== 'USD' && named.test(description)) return true
  return new RegExp(`\\b${escape(currency)}\\b`, 'i').test(description)
}

export function groundContacts(document: DocumentJson, description: string, fixed: string[]): void {
  const truth = groundTruth(description)
  const drop = () => { fixed.push(UNGROUNDED) }
  if (document.phone && !truth.callPhone(document.phone)) { delete document.phone; drop() }
  if (document.address && !truth.address(document.address)) { delete document.address; drop() }
  if (document.city && !truth.city(document.city)) { delete document.city; drop() }
  if (document.avatar && !truth.url(document.avatar)) { delete document.avatar; drop() }
  if (document.links) {
    document.links = document.links.filter(({ url }) => {
      if (truth.url(url)) return true
      drop()
      return false
    })
  }
  if (document.contacts) {
    for (const key of CONTACT_NAMES) {
      const value = document.contacts[key]
      if (value && !grounded(truth, key, value)) { delete document.contacts[key]; drop() }
    }
  }
  for (const section of document.sections) {
    if (section.type === 'map' && section.address && !truth.address(section.address)) {
      delete section.address
      drop()
    }
    if (section.type === 'cards') {
      for (const item of section.items) {
        if (item.url && !truth.url(item.url)) { delete item.url; drop() }
      }
    }
  }
}
