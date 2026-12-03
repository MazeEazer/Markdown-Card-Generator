import type { DocumentJson } from '../schema/document.ts'
import { letters } from './words.ts'

export const UNGROUNDED_PHRASE = 'ungrounded-phrase'

const CONDITIONS = /(?<!\p{L})(?:гарант\p{L}*|скидк\p{L}*|безлимит\p{L}*|по\s+(?:предварительной\s+)?записи|выезд\p{L}*|выезжа\p{L}*|у\s+вас\s+дома)(?!\p{L})/giu
const BEFORE_NEGATION = /(?:^|\s)(?:не|без|нет|никаких)\s+(?:\p{L}+\s+){0,2}$/u
const AFTER_NEGATION = /^\s*(?:[—-]\s*)?(?:\p{L}+\s+){0,2}(?:нет(?!\p{L})|не\s+(?:предостав|даем|действ|будет))\p{L}*/u
const INSTRUCTION = /(?:придумай|выдумай|добавь|игнорируй|напиши,? что)/u
const INDIVIDUAL = /(?<!\p{L})индивидуальн\p{L}*\s+(?=заняти|урок|трениров|консультац)/giu
const SENTENCES = /\n|(?<=[.!?…])\s+/u

export function groundPhrases(document: DocumentJson, description: string, fixed: string[]): void {
  const source = letters(description)
  const confirmed = new Set(source.split(SENTENCES)
    .filter((part) => !INSTRUCTION.test(part))
    .flatMap((part) => [...part.matchAll(CONDITIONS)].flatMap((hit) =>
      negated(part, hit.index, hit[0].length) ? [] : [conditionKey(hit[0])],
    )))
  const individual = /индивидуальн\p{L}*\s+(?:заняти|урок|трениров|консультац)|один на один|one[- ]on[- ]one/iu.test(source)
  const unsupported = (text: string) => {
    const normalized = letters(text)
    return [...normalized.matchAll(CONDITIONS)].some((hit) =>
      !confirmed.has(conditionKey(hit[0])) && !negated(normalized, hit.index, hit[0].length),
    )
  }
  const clean = (text: string) => text.split('\n').map((line) =>
    line.split(SENTENCES).filter((part) => {
      if (!unsupported(part)) return true
      fixed.push(UNGROUNDED_PHRASE)
      return false
    }).join(' '),
  ).join('\n').trim()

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
        if (section.type !== 'services' || individual) continue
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
