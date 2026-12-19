// К простой сумме добавляется валюта из шапки. Текст тарифа может содержать сумму, единицу и условия.

export interface Price {
  /** Нижняя граница или точная цена */
  from: number
  /** Верхняя граница диапазона «1500–2000» */
  to?: number
  /** «от 1500» */
  atLeast: boolean
}

const CANONICAL = /^(от\s+)?(\d+)(?:\s*[–-]\s*(\d+))?$/i

/** Разбирает сумму, нижнюю границу или диапазон. Текстовый тариф возвращает null. */
export function parsePrice(value: string): Price | null {
  const match = value.trim().match(CANONICAL)
  if (!match) return null
  const from = Number(match[2])
  const to = match[3] ? Number(match[3]) : undefined
  return { from, to, atLeast: Boolean(match[1]) }
}

/**
 * Правильная запись цены, если её можно получить однозначно: «1500р» → «1500», «1 500 ₽» → «1500»,
 * «от 1500 руб.» → «от 1500». null — так не получается (нужен человек).
 */
export function normalizePrice(value: string): string | null {
  const text = value
    .trim()
    .replace(/\s*(₽|руб(?:лей|ля|ль)?\.?|р\.?|rub)\s*$/i, '') // валюта в конце
    .replace(/^(₽|руб\.?)\s*/i, '') // и в начале
    .replace(/(\d)[\s ](?=\d{3}(?!\d))/g, '$1') // «1 500» → «1500»
    .replace(/^от(\d)/i, 'от $1')
    .trim()
  return parsePrice(text) ? text : null
}

/** «1500» → «1 500 ₽», «от 1500» → «от 1 500 ₽», «1500–2000» → «1 500–2 000 ₽»; текст тарифа — без изменения, кроме крайних пробелов. */
export function formatPrice(value: string, currency = 'RUB'): string {
  const price = parsePrice(value)
  if (!price) return value.trim()
  const sign = currency === 'RUB' ? '₽' : currency
  // Неразрывные пробелы: цена не разрывается на две строки
  const number = (n: number) => n.toLocaleString('ru-RU').replace(/\s/g, ' ')
  const amount = price.to !== undefined ? `${number(price.from)}–${number(price.to)}` : number(price.from)
  return `${price.atLeast ? 'от ' : ''}${amount} ${sign}`
}

const FOREIGN_CURRENCY =
  /(?:₸|(?<!\p{L})тенге(?!\p{L})|\bkzt\b|\$[^\S\r\n]*\d|\d[^\S\r\n]*\$(?![\p{L}\p{N}_{])|(?<!\p{L})доллар\p{L}*|\busd\b|€|(?<!\p{L})евро(?!\p{L})|\beur\b|₴|(?<!\p{L})гривн\p{L}*|\buah\b|(?<!\p{L})белорусск\p{L}*\s+руб\p{L}*|(?<!\p{L})бел\.?\s*руб\p{L}*|\bbyn\b)/iu

/**
 * Называет ли описание иностранную валюту. Сайт поддерживает только рубли, поэтому проверка
 * выполняется до запроса к модели. «тг» намеренно не считается тенге: так часто сокращают Telegram.
 */
export function namesForeignCurrency(description: string): boolean {
  return FOREIGN_CURRENCY.test(description)
}
