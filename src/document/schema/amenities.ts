// Подписи удобств для сайта и редактора.
interface AmenityDefinition {
  label: string
  promptLabel?: string
}

export const AMENITIES = {
  parking: { label: 'Парковка' },
  wifi: { label: 'Wi-Fi' },
  card: { label: 'Оплата картой' },
  accessible: { label: 'Доступная среда' },
  kids: { label: 'Можно с детьми' },
  pets: { label: 'Можно с животными' },
  coffee: {
    label: 'Напитки для гостей',
    // Оставляем прежнюю подсказку в JSON Schema. Один ключ покрывает и кофе, и чай.
    promptLabel: 'Кофе и чай для гостей',
  },
  waiting: { label: 'Зона ожидания' },
  delivery: { label: 'Доставка' },
  ac: { label: 'Кондиционер' },
  wardrobe: { label: 'Гардероб' },
  online: { label: 'Онлайн-формат' },
  visit: { label: 'Выезд к клиенту' },
  certificate: { label: 'Подарочные сертификаты' },
} as const satisfies Record<string, AmenityDefinition>

export type AmenityKey = keyof typeof AMENITIES

export const AMENITY_KEYS = Object.keys(AMENITIES) as [AmenityKey, ...AmenityKey[]]

// Распространённые машинные ключи из сохранённых документов.
const AMENITY_ALIASES = {
  sockets: { label: 'Розетки' },
  outlets: { label: 'Розетки' },
  power_outlets: { label: 'Розетки' },
  cloakroom: AMENITIES.wardrobe,
  online_lessons: { label: 'Онлайн-занятия' },
  installment: { label: 'Рассрочка' },
  'dog-friendly': { label: 'Можно с собакой' },
  terrace: { label: 'Веранда' },
  veranda: { label: 'Веранда' },
  shower: { label: 'Душ' },
  highchair: { label: 'Детские стульчики' },
  high_chairs: { label: 'Детские стульчики' },
  locker_room: { label: 'Раздевалка' },
  waiting_area: AMENITIES.waiting,
  'waiting-area': AMENITIES.waiting,
  card_payment: AMENITIES.card,
  'card-payment': AMENITIES.card,
  kitchen: { label: 'Кухня' },
  takeaway: { label: 'Навынос' },
  helmet: { label: 'Шлем' },
} satisfies Record<string, AmenityDefinition>

const amenity = (key: string): AmenityDefinition | undefined =>
  (AMENITIES as Record<string, AmenityDefinition>)[key] ??
  (AMENITY_ALIASES as Record<string, AmenityDefinition>)[key]

/** «parking — Парковка, wifi — Wi-Fi, …» для справки и промпта. */
export const AMENITY_LIST = AMENITY_KEYS.map((key) => {
  const amenity: AmenityDefinition = AMENITIES[key]
  return `${key} — ${amenity.promptLabel ?? amenity.label}`
}).join(', ')

const normalize = (value: string) => value.trim().toLowerCase().replace(/ё/g, 'е')

/**
 * Известное удобство можно записать ключом (`parking`), его подписью
 * (`Парковка`) или частым машинным именем (`sockets`). Второй и третий
 * варианты приводим к стабильному ключу, чтобы сохранить иконку и уточнение.
 * Неизвестное название оставляем как есть: это произвольное удобство.
 */
export function canonicalAmenityKey(value: string): string {
  const key = value.trim()
  if (Object.hasOwn(AMENITIES, key) || Object.hasOwn(AMENITY_ALIASES, key)) return key
  const label = normalize(key)
  for (const [name, amenity] of Object.entries(AMENITIES) as [AmenityKey, AmenityDefinition][]) {
    if (normalize(amenity.label) === label || normalize(amenity.promptLabel ?? '') === label) return name
  }
  for (const [name, alias] of Object.entries(AMENITY_ALIASES)) {
    if (normalize(alias.label) === label) return name
  }
  return key
}

export interface AmenityDisplay {
  /** Канонический ключ для иконки. */
  key: string
  label: string
  /** Уточнение, которое показываем второй строкой. */
  note?: string
}

/**
 * Что показать в блоке удобств. Известное получает свою подпись и иконку.
 * У произвольного название берём из `key`, а если там машинное имя — из `text`.
 */
export function amenityDisplay(item: { key: string; text?: string }): AmenityDisplay {
  const key = canonicalAmenityKey(item.key)
  const known = amenity(key)
  const label = known?.label ?? (/\p{Script=Cyrillic}/u.test(key) ? key : item.text?.trim() || key)
  // Модель иногда повторяет название известного удобства в уточнении.
  // Второй строкой оставляем только то, что действительно добавляет смысл.
  const note = item.text?.trim() || undefined
  const duplicate = note !== undefined && [label, key].some((value) => normalize(value) === normalize(note))
  if (!note || duplicate) return { key, label }
  // При уточнении подпись обозначает тему, а разрешение формулирует сам текст.
  return { key, label: known ? label.replace(/^Можно /, 'Посещение ') : label, note }
}
