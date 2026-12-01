import type { DocumentJson } from '../schema/document.ts'
import { stem, wordsOf } from '../words.ts'

const PRIVATE = /адрес[\s,:—-]+(?:не\s+(?:публик\p{L}*|указ\p{L}*|размещ\p{L}*|показ\p{L}*|раскрыва\p{L}*)|только\s+для\s+(?:почты|корреспонденции)|не для публикации|скрыть|конфиденциальн\p{L}*|непубличн\p{L}*)|не\s+(?:публик\p{L}*|указ\p{L}*|размещ\p{L}*|показ\p{L}*|раскрыва\p{L}*)\s+(?:(?:этот|мой|домашний)\s+)?адрес|(?:непубличный|конфиденциальный)\s+адрес|(?:только\s+)?для\s+корреспонденции|(?<!\p{L})адрес(?!\p{L})(?=[^!?;\n]*?[,.:—]\s*(?:на\s+сайте\s+)?его\s+не\s+(?:публик|указ|размещ|показ|раскрыва))/iu
const STREET = /(?<!\p{L})(?:ул(?:иц[аеуы])?|проспект\p{L}*|пр-т|пер(?:еулок\p{L}*)?|шоссе|наб(?:ережн\p{L}*)?|бульвар\p{L}*|пл(?:ощадь)?)\.?\s+([\p{L}\d -]+?)(?:\s*,\s*|\s+)(?:(?:дом|д\.)\s*)?\d/giu
const LANDMARK = /(?<!\p{L})(?:метро|тц|трц|бц)\s+[«"]?([\p{L}-]{3,})/giu
const BARE_STREET = /([\p{L}-]{3,})(?:\s*,\s*|\s+)(?:(?:дом|д\.)\s*)?\d/u

export function hidePrivateAddress(document: DocumentJson, description: string, fixed: string[]): boolean {
  if (!PRIVATE.test(description)) return false

  // Источник нужен, даже если модель перенесла адрес только в FAQ или обычный текст.
  const addresses = [description, document.address, ...document.sections.flatMap((section) =>
    section.type === 'map' ? [section.address] : [],
  )]
  const streets = addresses.flatMap((address, i) => {
    if (!address) return []
    const named = [...address.matchAll(STREET), ...address.matchAll(LANDMARK)].map(([, name]) => name)
    if (i > 0 && !named.length) {
      const bare = address.match(BARE_STREET)
      if (bare) named.push(bare[1])
    }
    return named
  })
  for (const context of description.split(PRIVATE).slice(1)) {
    const bare = context.split(/[.!?;\n]/u)[0].match(BARE_STREET)
    if (bare) streets.push(bare[1])
  }
  const names = streets.map((street) => wordsOf(street).map(stem)).filter((words) => words.length)
  delete document.address
  document.sections = document.sections.filter((section) => section.type !== 'map')

  function scrub(node: object): void {
    const fields = node as Record<string, unknown>
    for (const [key, value] of Object.entries(fields)) {
      if (typeof value === 'string') {
        fields[key] = value.split('\n').filter((line) => {
          const text = line.replace(/(?:%[\da-f]{2})+/gi, (encoded) => {
            try { return decodeURIComponent(encoded) } catch { return encoded }
          }).replace(/[+*_`]/g, (char) => char === '+' ? ' ' : '')
          const words = wordsOf(text).map(stem)
          return ![...text.matchAll(STREET)].length
            && !names.some((name) => words.some((_, at) => name.every((word, i) => word === words[at + i])))
        }).join('\n')
      } else if (value && typeof value === 'object') {
        scrub(value)
      }
    }
  }

  scrub(document)
  if (!document.name.trim()) document.name = 'Сайт'
  for (const section of document.sections) if (!section.title.trim()) section.title = 'Раздел'
  fixed.push('private-address-hidden')
  return true
}
