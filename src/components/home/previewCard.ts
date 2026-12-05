import { barbershop } from '../../data/templates/barbershop'
import { resolveTheme } from '../../lib/themeEngine'
const card = barbershop

// Настоящий сайт из шаблона «Барбершоп» тем же рендером, что в превью редактора. Берём шапку и первые три раздела
// (О нас, услуги, часы): ниже карточка всё равно обрезана, а раздел с картой грузил бы внешний iframe.
export const PREVIEW_CARD = { ...card, sections: card.sections.slice(0, 3) }
export const PREVIEW_RESOLVED = resolveTheme(PREVIEW_CARD)
