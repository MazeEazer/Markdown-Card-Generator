import type { DocumentJson } from './schema/document.ts'
import { letters } from './words.ts'

/** Код в журнале для неподтверждённой фразы. */
export const UNGROUNDED_PHRASE = 'ungrounded-phrase'

/** Граница слова для кириллицы и латиницы. */
const W = '(?<![\\p{L}\\d])'
const re = (source: string, flags = 'iu') => new RegExp(source.replaceAll('<W>', W), flags)

interface PhraseRule {
  /** Что ловим в тексте (текст приведён к нижнему регистру, ё → е) */
  trigger: RegExp
  /** Что в описании её подтверждает (описание приведено так же) */
  confirm: RegExp
}

export const PHRASES: Record<string, PhraseRule> = {
  // Расположение
  center: {
    trigger: re('<W>в\\s+(?:самом\\s+)?центре(?![\\p{L}])', 'giu'),
    confirm: re('<W>центр(?:е|а|у|ом)?(?![\\p{L}])'),
  },
  metro: {
    trigger: re('<W>(?:рядом\\s+с|около|недалеко\\s+от|возле|у)\\s+метро', 'giu'),
    confirm: re('<W>метро'),
  },
  walking: {
    trigger: re('<W>(?:в\\s+)?(?:шаговой|пешей)\\s+доступности', 'giu'),
    confirm: re('<W>(?:шагов\\p{L}*|пешей)\\s+доступн|<W>пешком|<W>рядом\\s+с'),
  },
  // Формат
  takeaway: {
    trigger: re('<W>(?:с\\s+собой|навынос|на\\s+вынос)(?![\\p{L}])', 'giu'),
    confirm: re('<W>(?:с\\s+собой|навынос|на\\s+вынос|takeaway|take-away|to\\s+go)'),
  },
  individual: {
    // «индивидуальный подход» — оформление, не формат (правило 2 разметки): его не ловим
    trigger: re('<W>индивидуальн\\p{L}*(?![\\p{L}])(?!\\s+подход)', 'giu'),
    confirm: re('<W>(?:индивидуальн\\p{L}*(?![\\p{L}])(?!\\s+подход)|один\\s+на\\s+один|1\\s*(?:на|:)\\s*1|лично(?![\\p{L}])|персональн|частн\\p{L}*\\s+(?:урок|занят|тренир|консульт))'),
  },
  // «На дому» — мастер принимает у себя или выезжает; «у вас дома» — выезд к клиенту. «Стригу дома» подтверждает
  // первое, но не второе (так же, как ошибка «прямо у вас дома» в правилах разметки)
  atHome: {
    trigger: re('<W>на\\s+дому(?![\\p{L}])', 'giu'),
    confirm: re('<W>(?:на\\s+дому|дома(?![\\p{L}])|на\\s+дом(?![\\p{L}])|выезд\\p{L}*|выезж\\p{L}*|приед\\p{L}*)'),
  },
  visitClient: {
    trigger: re('<W>(?:выезд\\p{L}*\\s+на\\s+дом|(?:прямо\\s+)?у\\s+вас\\s+дома|на\\s+дом\\s+к\\s+клиент\\p{L}*|к\\s+клиент\\p{L}*\\s+(?:домой|на\\s+дом))', 'giu'),
    confirm: re('<W>(?:выезд\\p{L}*|выезж\\p{L}*|приед\\p{L}*\\s+к\\s+вам|на\\s+дом\\s+к|у\\s+клиент\\p{L}*|к\\s+вам\\s+(?:домой|на\\s+дом)|к\\s+клиент\\p{L}*)'),
  },
  byAppointment: {
    trigger: re('<W>по\\s+(?:предварительной\\s+)?записи', 'giu'),
    confirm: re('<W>запис\\p{L}*'),
  },
  // Опыт
  experience: {
    trigger: re('<W>(?:опыт\\p{L}*|стаж\\p{L}*|(?:\\d+\\s+)?лет\\s+(?:работы|опыта)|(?:более|свыше|больше)\\s+\\d+\\s+лет|с\\s+20\\d\\d\\s+года)', 'giu'),
    confirm: re('<W>(?:опыт|стаж|лет(?![\\p{L}])|с\\s+20\\d\\d|работаю\\s+с\\s)'),
  },
  // Аудитория
  forChildren: {
    trigger: re('<W>для\\s+детей', 'giu'),
    confirm: re('<W>(?:дет\\p{L}*|ребен\\p{L}*|школьник\\p{L}*|подростк\\p{L}*)'),
  },
  forAdults: {
    trigger: re('<W>(?:для|и)\\s+взрослых', 'giu'),
    confirm: re('<W>взросл'),
  },
  forFamily: {
    trigger: re('<W>(?:для\\s+всей\\s+семьи|для\\s+семей)', 'giu'),
    confirm: re('<W>сем(?:ь[яиюе]|ей|ейн\\p{L}*)'),
  },
  forExams: {
    trigger: re('<W>(?:подготовк\\p{L}*\\s+)?(?:к|для)\\s+(?:экзамен\\p{L}*|егэ|огэ)(?![\\p{L}])', 'giu'),
    confirm: re('<W>(?:экзамен|егэ|огэ|гиа)'),
  },
  // Обещания («лучше записаться» — не обещание, ловим только «лучший» и его формы)
  guarantee: {
    trigger: re('<W>гарант\\p{L}*', 'giu'),
    confirm: re('<W>гарант'),
  },
  best: {
    trigger: re('<W>лучш(?:ий|ие|ая|ее|ую|их|им|ими|ем|ей|ого|ему)(?![\\p{L}])', 'giu'),
    confirm: re('<W>лучш'),
  },
  numberOne: {
    trigger: re('(?:№\\s*1(?!\\d)|<W>номер\\s+(?:один|1)(?![\\p{L}\\d])|#1(?!\\d))', 'giu'),
    confirm: re('(?:№\\s*1(?!\\d)|<W>номер\\s+(?:один|1)|#1|<W>топ)'),
  },
  // «И другое»
  andOthers: {
    // «и другие / и прочие» + одно-два любых слова: «и другие услуги», «и другие стоматологические проблемы», «и прочие процедуры»
    trigger: re('<W>(?:(?:и|а\\s+также)\\s+(?:другие|прочие|иные)(?:\\s+\\p{L}+){1,2}|и\\s+многое\\s+другое|и\\s+прочее|и\\s+т\\.\\s?[дп]\\.?)', 'giu'),
    confirm: re('<W>(?:(?:и|а\\s+также)\\s+(?:другие|прочие|иные)|многое\\s+другое|и\\s+прочее|и\\s+т\\.?\\s?[дп]|и\\s+др(?![\\p{L}])|и\\s+пр\\.)'),
  },
}

const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s+/
const SENTENCE_BOUNDARY = /(?<=[\p{L}\d]{3}[.!?…]+)\s+/u

export function groundPhrases(document: DocumentJson, description: string, fixed: string[]): void {
  const source = letters(description)
  const rules = Object.values(PHRASES).filter(({ confirm }) => !confirm.test(source))

  function containsUnsupported(text: string): boolean {
    const normalized = letters(text)
    const hits = rules.reduce((count, { trigger }) => count + [...normalized.matchAll(trigger)].length, 0)
    for (let i = 0; i < hits; i++) fixed.push(UNGROUNDED_PHRASE)
    return hits > 0
  }

  function cleanText(text: string): string {
    return text.split('\n').flatMap((line) => {
      const marker = line.match(LIST_MARKER)?.[0] ?? ''
      const parts = line.slice(marker.length).split(SENTENCE_BOUNDARY)
      const kept = parts.filter((part) => !containsUnsupported(part))
      if (kept.length === parts.length) return [line]
      return kept.length ? [marker + kept.join(' ')] : []
    }).join('\n').trim()
  }

  if (document.title && containsUnsupported(document.title)) delete document.title
  for (const section of document.sections) {
    if (section.type === 'text') section.content = cleanText(section.content)
    if (section.type !== 'services') continue
    section.items = section.items.filter((item) => {
      // Совпадения относятся только к значению поля. Подтверждённую часть названия сохраняем.
      const normalized = letters(item.title)
      const hits = rules.flatMap(({ trigger }) => [...normalized.matchAll(trigger)])
      if (hits.length) {
        const kept = item.title.split('').map((char, index) =>
          hits.some((hit) => index >= hit.index && index < hit.index + hit[0].length) ? '' : char,
        ).join('')
        item.title = kept.replace(/\s{2,}/g, ' ').trim()
        for (const _hit of hits) fixed.push(UNGROUNDED_PHRASE)
      }
      if (!/[\p{L}\d]/u.test(item.title)) return false
      if (item.description) {
        const value = cleanText(item.description)
        if (value) item.description = value
        else delete item.description
      }
      return true
    })
  }
}
