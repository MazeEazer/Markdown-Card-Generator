// Стартовые шаблоны сайта по нишам: выбираются при создании сайта.
import type { DocumentJson } from '../../dsl/schema/document'
import type { BusinessName } from '../../dsl/schema/frontmatter'
import { barbershop } from './barbershop'
import { nails } from './nails'
import { photographer } from './photographer'
import { tutor } from './tutor'

export interface SiteTemplate {
  id: BusinessName | 'empty'
  label: string
  description: string
  document: DocumentJson
}

const empty: DocumentJson = {
  name: 'Название',
  title: 'Чем вы занимаетесь — одной строкой',
  sections: [{ type: 'text', title: 'О нас', content: 'Расскажите о себе: чем занимаетесь, сколько лет, чем отличаетесь.' }],
}

export const TEMPLATES: SiteTemplate[] = [
  { id: 'barbershop', label: 'Барбершоп', description: 'Услуги, часы работы, карта, запись в Telegram', document: barbershop },
  { id: 'nails', label: 'Маникюр', description: 'Прайс, часы работы, карта, запись в WhatsApp', document: nails },
  { id: 'tutor', label: 'Репетитор', description: 'Занятия и цены, расписание, вопросы', document: tutor },
  { id: 'photographer', label: 'Фотограф', description: 'Направления, стоимость съёмки, отзывы', document: photographer },
  { id: 'empty', label: 'Пустой сайт', description: 'Только название и раздел «О нас»', document: empty },
]

/** Шаблон по умолчанию — в редакторе до выбора сайта и по кнопке «Пример». */
export const DEFAULT_TEMPLATE = barbershop

export function templateDocument(id: SiteTemplate['id'], name: string): DocumentJson {
  const { document } = TEMPLATES.find((item) => item.id === id) ?? TEMPLATES[0]
  return { ...document, name: name.trim() || document.name }
}
