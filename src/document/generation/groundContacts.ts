/** Сверка контактов и географических названий с описанием бизнеса при очистке сайта. Декодер также использует проверку валюты. */

import { MAX_LINK, USERNAME_CONTACTS, usernameFromLink } from '../domain/contactLinks.ts'
import { parseRussianPhone } from '../domain/phone.ts'
import type { DocumentJson } from '../schema/document.ts'
import { CONTACT_NAMES, type ContactName } from '../schema/header.ts'

/** Приводит текст к одному регистру и уравнивает «е» и «ё» для поиска совпадений в описании. */
export const letters = (text: string) => text.toLowerCase().replace(/ё/g, 'е')

/** Основа слова: без окончания — «садовая» и «садовой» дают одну основу. */
export const stem = (word: string) => (word.length > 5 ? word.slice(0, -2) : word.length > 3 ? word.slice(0, -1) : word)

/**
 * Выделяет слова для сравнения адресов и названий. Дефис остаётся частью слова, например в
 * «Ростов-на-Дону».
 */
export const wordsOf = (text: string) => letters(text).match(/[a-zа-я]+(?:-[a-zа-я]+)*/g) ?? []

/**
 * Строит по описанию функцию поиска слов с близкой основой. Учитывает части составных названий,
 * чтобы склонение улицы не мешало сверке.
 */
function stemMatcher(text: string): (word: string) => boolean {
  const words = wordsOf(text).flatMap((w) => [w, ...w.split('-')])
  return (word) => {
    const s = stem(letters(word))
    return words.some((w) => w.startsWith(s) || s.startsWith(stem(w)))
  }
}

const UNGROUNDED = 'ungrounded-contact'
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

/**
 * Ищет заданное слово целиком с учётом границ букв Unicode. Короткое название города иначе могло
 * бы совпасть с частью другого слова.
 */
function mentionsWord(text: string, word: string): boolean {
  return new RegExp(`(?<!\\p{L})${escape(word)}(?!\\p{L})`, 'u').test(text)
}

/**
 * Приводит URL к форме для сопоставления с описанием, убирая протокол, www и конечную косую
 * черту.
 */
const bareUrl = (url: string) => url.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '')

// Контекст перед номером различает звонки и мессенджеры.
const CALL_WORDS = /звон|телефон|тел\.|phone|моб/i
const MESSENGER_WORDS = /whats\s?app|в[ао]тс?апп?|вацап|viber|вайбер|telegram|телеграмм?|(?<![\p{L}])(?:тг|tg|wa|max|макс)(?![\p{L}])/iu
const PUBLIC_PHONE_LABEL = /(?:^|[.!?\n])\s*(?:публичный телефон|телефон для сайта)\s*:\s*$/iu
const POSSIBLE_PRIVACY_RESTRICTION = /(?<!\p{L})(?:(?:не|нет|нельзя|только)(?!\p{L})|запрет|запрещ|скры|личн|конфиденц|непублич|служебн)/iu

/** Начало предложения до номера: по нему понятно, для чего номер дан. */
function sentenceBefore(description: string, at: number): string {
  const before = description.slice(Math.max(0, at - 40), at)
  for (let index = before.length - 1; index >= 0; index--) {
    if ('.!?;\n'.includes(before[index])) return before.slice(index + 1)
  }
  return before
}

/** Служебные слова адреса: в описании их могут не писать или писать иначе. */
const ADDRESS_STOP_WORDS = new Set([
  'ул', 'улица', 'пр', 'пр-т', 'пр-кт', 'просп', 'проспект', 'пер', 'переулок', 'бул', 'бульвар', 'ш', 'шоссе', 'наб', 'набережная',
  'пл', 'площадь', 'д', 'дом', 'к', 'корп', 'корпус', 'стр', 'строение', 'кв', 'оф', 'офис', 'кабинет', 'каб',
  'этаж', 'эт', 'район', 'р-н', 'мкр', 'микрорайон', 'г', 'город', 'пос', 'поселок', 'вход', 'street', 'st', 'avenue', 'ave',
])

const LATIN = [
  'a', 'b', 'v', 'g', 'd', 'e', 'zh', 'z', 'i', 'y', 'k', 'l', 'm', 'n', 'o', 'p',
  'r', 's', 't', 'u', 'f', 'kh', 'ts', 'ch', 'sh', 'shch', '', 'y', '', 'e', 'yu', 'ya',
]
/**
 * Переводит кириллическое название улицы в латиницу для сравнения с адресом, записанным
 * пользователем латинскими буквами.
 */
const transliterate = (word: string) => letters(word).replace(/[а-я]/g, (char) => LATIN[char.charCodeAt(0) - 1072])

const numbersOf = (text: string) => text.match(/\d+/g) ?? []

/**
 * Возвращает единый ключ номера для сравнения. Использует международный формат распознанного
 * телефона, в остальных случаях оставляет только цифры.
 */
function phoneKey(value: string): string {
  return parseRussianPhone(value)?.e164 ?? value.replace(/\D/g, '')
}

const CONTACT_LITERAL = /https?:\/\/[^\s)\]>"'«»,;]+|[\w.+-]+@[\w.-]+\.\w+|(?<![\w/])@[a-z\d_][\w.]+|\+?\d[\d ().-]{6,}\d/gi
const CONTACT_NOUN = /телефон|номер|почт[ауеы]|e-?mail|ссылк|контакт|whatsapp|telegram|телеграм/iu
const PRIVATE_NOTE = /не\s+(?:публик|указ|раскрыв|размещ|показ|для сайта)|между нами|оставьте? (?:у себя|себе)|вне сайта|(?<!\p{L})личн|конфиденц|для вас|только для переписки/iu

/**
 * Возвращает часть описания, пригодную для сверки контактов. Указание «его не публиковать» может
 * относиться к номеру из предыдущего предложения.
 */
function publicContactSource(description: string): string {
  const clauses = description.split(/(?<=[.!?;])\s+|\n/u)
  const hidden = new Set<number>()
  for (const [index, clause] of clauses.entries()) {
    if (!PRIVATE_NOTE.test(clause)) continue
    const literal = clause.match(CONTACT_LITERAL)
    if (literal && (CONTACT_NOUN.test(clause) || literal.some((value) => /[@/]/u.test(value)))) {
      hidden.add(index)
    } else if (index && (CONTACT_NOUN.test(clause) || /^(?:это|его|ее|их|оставьте?|не публик)/iu.test(clause.trim())) &&
        clauses[index - 1].match(CONTACT_LITERAL) && !/адрес/iu.test(clause)) {
      hidden.add(index - 1)
      hidden.add(index)
    }
  }
  return clauses.filter((_, index) => !hidden.has(index)).join('\n')
}

/**
 * Сверяет контактные поля и текст документа с разрешёнными фрагментами описания. Меняет документ
 * на месте, записывает коды правок и при разрешении может вернуть явно публичный телефон.
 */
export function groundContacts(document: DocumentJson, description: string, fixed: string[], restorePhone = true): void {
  // 1. Исключаем закрытые контакты из источника и определяем, какие номера даны для звонков и
  // мессенджеров.
  const publicSource = publicContactSource(description)
  const mayRestore = !POSSIBLE_PRIVACY_RESTRICTION.test(description)
  description = publicSource
  const lower = description.toLowerCase()
  const normalized = letters(description)
  const urls = bareUrl(lower.replace(/[a-z]+:\/\//g, '').replace(/(^|[\s(«"])www\./g, '$1'))
  // Номера в любой записи: «8-999-123-45-67», «+7 (999) 123 45 67», wa.me/7999…
  const phones = new Set<string>()
  const callNumbers = new Set<string>()
  const messengerNumbers = new Set<string>()
  let publicPhone: ReturnType<typeof parseRussianPhone> = null
  for (const match of description.matchAll(/\+?\d[\d\s().-]{6,}\d/g)) {
    const phone = parseRussianPhone(match[0])
    const key = phone?.e164 ?? match[0].replace(/\D/g, '')
    if (phone) phones.add(phone.e164)
    if (phone && PUBLIC_PHONE_LABEL.test(description.slice(0, match.index)) &&
        /^\s*(?:[.!?](?=\s|$)|\n|$)/u.test(description.slice(match.index + match[0].length))) {
      publicPhone = phone
    }
    const context = sentenceBefore(description, match.index)
    const isCall = CALL_WORDS.test(context)
    const isMessenger = MESSENGER_WORDS.test(context)
    if (isCall || !isMessenger) callNumbers.add(key)
    if (isMessenger || !isCall) messengerNumbers.add(key)
  }
  // «WhatsApp по тому же номеру»: отдельного номера у мессенджера нет,
  // он совпадает с ближайшим названным телефоном.
  const sameNumber = /(?:whats\s?app|в[ао]тс?апп?|вацап)[^.!?;\n]{0,60}?(?:по|на)\s+(?:тому|этому|одному|этот|тот)\s*(?:же\s+)?номер/iu.exec(description)
  if (sameNumber?.index !== undefined) {
    let nearest: string | undefined
    for (const match of description.slice(0, sameNumber.index).matchAll(/\+?\d[\d\s().-]{6,}\d/g)) {
      const phone = parseRussianPhone(match[0])
      if (phone) nearest = phone.e164
    }
    if (nearest) messengerNumbers.add(nearest)
    else if (callNumbers.size === 1) messengerNumbers.add([...callNumbers][0])
  }

  // 2. Готовим отдельные проверки для адресов, городов, ссылок и профилей с учётом способов их
  // записи.
  const descNumbers = new Set(numbersOf(description))
  const hasStem = stemMatcher(description)
  const latinWords = new Set(wordsOf(description).filter((word) => /^[a-z-]{4,}$/.test(word)))
  /** Ищет слово адреса в исходном описании, допуская склонение и латинское написание. */
  const hasStreet = (word: string) => {
    if (hasStem(word)) return true
    if (!/^[а-я-]+$/u.test(word)) return false
    const latin = transliterate(word)
    // «ул. Баумана» в русском адресе может быть «Bauman st.» в описании.
    return latinWords.has(latin) || (word.endsWith('а') && latinWords.has(latin.slice(0, -1)))
  }
  /**
   * Ищет почту или имя профиля целиком. Например, olga.nails и olga.nails.ekb могут принадлежать
   * разным людям.
   */
  const hasWord = (word: string) => new RegExp(`(?<![\\w.])${escape(word.toLowerCase())}(?![\\w]|\\.\\w)`, 'u').test(lower)
  /**
   * Сверяет значимые слова адреса и все его числа с описанием. Сокращения вроде «ул.» при
   * сравнении пропускаются.
   */
  function hasAddress(value: string): boolean {
    const words = wordsOf(value).filter((word) => word.length >= 3 && !ADDRESS_STOP_WORDS.has(word))
    return words.every(hasStreet) && numbersOf(value).every((number) => descNumbers.has(number))
  }

  /** Проверяет предложенный моделью город по вариантам названия или основам слов из описания. */
  function hasCity(value: string): boolean {
    const name = letters(value).trim()
    const aliases = CITY_ALIASES[name]
    if (aliases?.some((alias) => mentionsWord(normalized, alias))) return true
    const known = CITY_FORMS.find(({ city }) => letters(city) === name)
    if (known && hasShortCityForm(normalized, name)) return true
    const words = wordsOf(value).flatMap((word) => word.split('-')).filter((word) => word.length >= 3 && word !== 'на')
    return words.length > 0 && words.every(hasStem)
  }

  /**
   * Ищет ссылку в описании и распознаёт ссылки мессенджеров по указанному имени профиля или
   * номеру WhatsApp.
   */
  function hasUrl(value: string): boolean {
    const url = bareUrl(value)
    if (url && urls.includes(url)) return true
    const text = value.trim()
    if (/^(?:https?:\/\/)?(?:www\.|m\.)?[a-z.]+\//i.test(text)) {
      for (const contact of USERNAME_CONTACTS) {
        const name = usernameFromLink(contact, text)
        if (name && hasWord(name)) return true
      }
    }
    const wa = text.match(/^(?:https?:\/\/)?(?:wa\.me|api\.whatsapp\.com\/send\?phone=)\/?(\+?\d+)/i)
    return Boolean(wa && phones.has(parseRussianPhone(wa[1])?.e164 ?? ''))
  }

  /**
   * Выбирает способ сверки по типу контакта. Для WhatsApp нужен номер, допустимый для
   * мессенджера, для почты — полное совпадение адреса.
   */
  function hasContact(key: ContactName, value: string): boolean {
    const text = value.trim()
    if (key === 'whatsapp') return messengerNumbers.has(phoneKey(value))
    if (key === 'email') return hasWord(text)
    if (key === 'website' || (key === 'max' && MAX_LINK.test(text))) return hasUrl(value)
    const name = usernameFromLink(key, text) ?? text.replace(/^@/, '')
    return name.length > 0 && hasWord(name)
  }

  // 3. Убираем неподтверждённые поля шапки и секций. Пропущенный телефон возвращаем только при
  // однозначном публичном назначении.
  if (document.phone && !callNumbers.has(phoneKey(document.phone))) {
    delete document.phone
    fixed.push(UNGROUNDED)
  }
  if (document.address && !hasAddress(document.address)) {
    delete document.address
    fixed.push(UNGROUNDED)
  }
  if (document.city && !hasCity(document.city)) {
    delete document.city
    fixed.push(UNGROUNDED)
  }
  if (document.avatar && !hasUrl(document.avatar)) {
    delete document.avatar
    fixed.push(UNGROUNDED)
  }
  document.links = document.links?.filter(({ url }) => {
    if (hasUrl(url)) return true
    fixed.push(UNGROUNDED)
    return false
  })
  if (document.contacts) {
    for (const key of CONTACT_NAMES) {
      const value = document.contacts[key]
      if (value && !hasContact(key, value)) {
        delete document.contacts[key]
        fixed.push(UNGROUNDED)
      }
    }
  }
  if (restorePhone && !document.phone && publicPhone && phones.size === 1 && callNumbers.size === 1 &&
      callNumbers.has(publicPhone.e164) && mayRestore &&
      phoneKey(document.contacts?.whatsapp ?? '') !== publicPhone.e164) {
    document.phone = publicPhone.display
    fixed.push('phone-restored')
  }
  for (const section of document.sections) {
    if (section.type === 'map' && section.address && !hasAddress(section.address)) {
      delete section.address
      fixed.push(UNGROUNDED)
    }
    if (section.type === 'cards') {
      for (const item of section.items) {
        if (item.url && !hasUrl(item.url)) {
          delete item.url
          fixed.push(UNGROUNDED)
        }
      }
    }
  }

  /**
   * Рекурсивно проверяет строки документа, включая ячейки таблиц и подписи. Если распознанный
   * контакт не подтверждён, удаляет всю содержащую его строку.
   */
  function scrubText(node: object): void {
    for (const [key, value] of Object.entries(node)) {
      if (value && typeof value === 'object') {
        scrubText(value)
      } else if (typeof value === 'string') {
        const cleaned = value.split('\n').filter((line) => (line.match(CONTACT_LITERAL) ?? []).every((token) => {
          const contact = token.replace(/[.!?]+$/, '')
          if (/^https?:/i.test(contact)) return hasUrl(contact)
          if (contact.includes('@')) return hasWord(contact.replace(/^@/, ''))
          const phone = parseRussianPhone(contact)
          return !phone ? contact.replace(/\D/g, '').length < 10 : phones.has(phone.e164)
        })).join('\n')
        if (cleaned !== value) {
          Reflect.set(node, key, key === 'name' && !cleaned ? 'Сайт' : cleaned)
          fixed.push(UNGROUNDED)
        }
      }
    }
  }
  // 4. Проверяем свободный текст после обработки полей связи, чтобы охватить и копии контактов.
  scrubText(document)

}

// «1500 тг ivan» может указывать Telegram. В конце цены «1500 тг» — сумма в тенге.
const FOREIGN_AMOUNT = /(?:\d\s*(?:тенге|доллар|евро|гривн|белорусск|бел\.\s*руб|фунт|юан|йен|иен|дирхам|(?:(?!₽)\p{Sc}))|(?:(?!₽)\p{Sc})\s*\d)/iu
const CURRENCY_CODES = new Set(Intl.supportedValuesOf('currency'))
const COMMON_CODES = new Set(['KZT', 'USD', 'EUR', 'BYN', 'UAH', 'GBP', 'CNY', 'JPY', 'AED'])
const TENGE_AMOUNT = /\d\s*тг(?![\p{L}\d]|\s*[@a-z0-9_])/iu
const FOREIGN_PRICE_LABEL = /(?:цены|цен[аы]|стоимость)\s+в\s+(?:тенге|доллар|евро|гривн|белорусск|фунт|юан|дирхам|kzt|usd|eur|byn|uah|gbp|cny|aed)/iu

/**
 * Определяет по суммам и обозначениям из описания, указана ли иностранная валюта. Необязательный
 * код из ответа помогает различить валюту пользователя и догадку модели.
 */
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

/** Сокращения и английские названия городов, которыми пишут в описании. */
const CITY_ALIASES: Record<string, string[]> = {
  'москва': ['мск', 'moscow'],
  'санкт-петербург': ['спб', 'питер', 'петербург', 'saint petersburg', 'st petersburg', 'st. petersburg'],
  'екатеринбург': ['екб', 'ебург', 'yekaterinburg', 'ekaterinburg'],
  'новосибирск': ['нск', 'novosibirsk'],
  'нижний новгород': ['нн', 'нижний', 'nizhny novgorod'],
  'казань': ['kazan'],
  'самара': ['samara'],
  'краснодар': ['krasnodar'],
  'ростов-на-дону': ['ростов', 'rostov'],
}

/** Названия в именительном падеже: в city пишем так. «Нижний Новгород» и «Ростов-на-Дону» — через CITY_ALIASES. */
const CITIES = [
  'Москва', 'Новосибирск', 'Екатеринбург', 'Казань', 'Челябинск', 'Самара', 'Омск', 'Уфа', 'Красноярск', 'Воронеж',
  'Пермь', 'Волгоград', 'Краснодар', 'Саратов', 'Тюмень', 'Тольятти', 'Ижевск', 'Барнаул', 'Ульяновск', 'Иркутск',
  'Хабаровск', 'Ярославль', 'Владивосток', 'Махачкала', 'Томск', 'Оренбург', 'Кемерово', 'Новокузнецк', 'Рязань',
  'Астрахань', 'Пенза', 'Липецк', 'Чебоксары', 'Калининград', 'Тула', 'Курск', 'Севастополь', 'Сочи',
  'Ставрополь', 'Тверь', 'Магнитогорск', 'Иваново', 'Брянск', 'Белгород', 'Сургут', 'Архангельск', 'Калуга',
  'Смоленск', 'Череповец', 'Вологда', 'Саранск', 'Якутск', 'Мурманск', 'Тамбов', 'Кострома', 'Петрозаводск',
  'Новороссийск', 'Сыктывкар', 'Нальчик', 'Нижнекамск', 'Дзержинск', 'Братск', 'Ангарск', 'Псков', 'Бийск',
  'Армавир', 'Рыбинск', 'Абакан', 'Северодвинск', 'Сызрань', 'Норильск', 'Пятигорск', 'Кисловодск', 'Майкоп',
  'Чита', 'Орск', 'Благовещенск',
]

/** Сокращения, по которым нельзя назвать город: «Нижний» — ещё и Нижний Тагил, «Ростов» — ещё и Великий. */
const AMBIGUOUS_ALIASES: ReadonlySet<string> = new Set(['нижний', 'ростов'])

/** Составные названия: «в Ростове-на-Дону», «из Нижнего Новгорода». */
const FULL_NAMES: Record<string, RegExp> = {
  'ростов-на-дону': /(?<![\p{L}])ростов(?:е|а|у|ом)?-на-дону/u,
  'нижний новгород': /(?<![\p{L}])нижн\p{L}+\s+новгород/u,
}

const ENDINGS = ['а', 'я', 'ы', 'и', 'е', 'у', 'ю', 'ь', 'ой', 'ей', 'ою', 'ею', 'ом', 'ем', 'ье', 'ья', 'ью']

/**
 * Строит варианты написания известного города с частыми падежными окончаниями для поиска в
 * описании.
 */
function cityForms(name: string): string[] {
  const base = name.replace(/[аяьй]$/, '')
  const forms = ENDINGS.map((ending) => base + ending).filter((word) => word.length >= 4)
  return [name, ...forms]
}

const CITY_FORMS = CITIES.map((city) => ({ city, forms: cityForms(letters(city)) }))

/**
 * Распознаёт короткое название по предлогу и окончанию, например «из Уфы». Само короткое
 * сочетание букв было бы слишком неоднозначным.
 */
function hasShortCityForm(text: string, name: string): boolean {
  if (!/^[а-я]{2}а$/u.test(name)) return false
  const base = name.slice(0, -1)
  return new RegExp(`(?<!\\p{L})(?:в\\s+${base}[еу]|из\\s+${base}ы|по\\s+${base}е)(?!\\p{L})`, 'u').test(text)
}

/**
 * Возвращает единственный распознанный город описания либо null, чтобы при автозаполнении не
 * выбирать между несколькими местами.
 */
export function findCity(description: string): string | null {
  const found = findCities(description)
  return found.length === 1 ? found[0] : null
}

/**
 * Собирает известные города из описания по формам слов и однозначным сокращениям. Возвращает
 * названия для сайта без повторов.
 */
export function findCities(description: string): string[] {
  const words = new Set(wordsOf(description).flatMap((word) => [word, ...word.split('-')]))
  const found = new Set<string>()
  const text = letters(description)
  for (const { city, forms } of CITY_FORMS) {
    if (forms.some((form) => words.has(form)) || hasShortCityForm(text, forms[0])) found.add(city)
  }

  for (const [name, aliases] of Object.entries(CITY_ALIASES)) {
    const named = aliases.some((alias) => {
      if (AMBIGUOUS_ALIASES.has(alias)) return false
      if (/^\p{L}+$/u.test(alias)) return cityForms(alias).some((form) => words.has(form))
      return mentionsWord(text, alias)
    })
    if (named || FULL_NAMES[name]?.test(text)) found.add(display(name))
  }
  return [...found]
}

/** «санкт-петербург» → «Санкт-Петербург», «ростов-на-дону» → «Ростов-на-Дону». */
function display(name: string): string {
  return name
    .split(/(?<=-|\s)/)
    .map((part) => (part === 'на-' || part === 'на' ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join('')
}
