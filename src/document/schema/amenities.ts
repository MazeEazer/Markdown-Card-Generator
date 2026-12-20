// Подписи удобств для сайта и редактора.
interface AmenityDefinition {
  label: string
  promptLabel?: string
  canonicalKey?: string
}

export const AMENITIES = {
  parking: { label: 'Парковка' },
  wifi: { label: 'Wi-Fi' },
  sockets: { label: 'Розетки' },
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

// Машинные ключи для отображения сохранённых документов.
const AMENITY_ALIASES = {
  outlets: AMENITIES.sockets,
  power_outlets: AMENITIES.sockets,
  power_outlet: AMENITIES.sockets,
  cloakroom: AMENITIES.wardrobe,
  online_lessons: { label: 'Онлайн-занятия' },
  installment: { label: 'Рассрочка' },
  'dog-friendly': { label: 'Можно с собакой' },
  dogs_allowed: { label: 'Можно с собакой', canonicalKey: 'pets' },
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
  sauna: { label: 'Сауна' },
  'bike-rental': { label: 'Прокат велосипедов' },
  bicycle: { label: 'Прокат велосипедов', canonicalKey: 'bike-rental' },
} satisfies Record<string, AmenityDefinition>

function amenity(key: string): AmenityDefinition | undefined {
  if (Object.hasOwn(AMENITIES, key)) return AMENITIES[key as AmenityKey]
  if (Object.hasOwn(AMENITY_ALIASES, key)) return AMENITY_ALIASES[key as keyof typeof AMENITY_ALIASES]
}

/** «parking — Парковка, wifi — Wi-Fi, …» для справки и промпта. */
export const AMENITY_LIST = AMENITY_KEYS.map((key) => {
  const amenity: AmenityDefinition = AMENITIES[key]
  return `${key} — ${amenity.promptLabel ?? amenity.label}`
}).join(', ')

const normalize = (value: string) => value.trim().toLowerCase().replace(/ё/g, 'е')

const aliasTarget = (name: string, alias: AmenityDefinition): string => {
  if (alias.canonicalKey) return alias.canonicalKey
  for (const [key, amenity] of Object.entries(AMENITIES) as [AmenityKey, AmenityDefinition][]) {
    if (amenity === alias || normalize(amenity.label) === normalize(alias.label)) return key
  }
  return name
}

/**
 * Известное удобство можно записать ключом (`parking`), его подписью
 * (`Парковка`) или частым машинным именем (`sockets`). Второй и третий
 * варианты приводим к стабильному ключу, чтобы сохранить иконку и уточнение.
 * Неизвестное название оставляем как есть: это произвольное удобство.
 */
export function canonicalAmenityKey(value: string): string {
  const key = value.trim()
  if (Object.hasOwn(AMENITIES, key)) return key
  if (Object.hasOwn(AMENITY_ALIASES, key)) {
    return aliasTarget(key, (AMENITY_ALIASES as Record<string, AmenityDefinition>)[key])
  }
  const label = normalize(key)
  for (const [name, amenity] of Object.entries(AMENITIES) as [AmenityKey, AmenityDefinition][]) {
    if (normalize(amenity.label) === label || normalize(amenity.promptLabel ?? '') === label) return name
  }
  for (const [name, alias] of Object.entries(AMENITY_ALIASES)) {
    if (normalize(alias.label) === label) return aliasTarget(name, alias)
  }
  return key
}

/** Известно ли удобство по ключу, подписи или частому машинному имени. */
export function isKnownAmenity(value: string): boolean {
  return amenity(canonicalAmenityKey(value)) !== undefined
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
 * Неизвестный ключ остаётся подписью рядом с уточнением.
 * Исходные поля удобства сохраняются, очевидный повтор в подписи опускается.
 */
export function amenityDisplay(item: { key: string; text?: string }): AmenityDisplay {
  const key = canonicalAmenityKey(item.key)
  const known = amenity(item.key.trim()) ?? amenity(key)
  const note = item.text?.trim() || undefined
  if (known) {
    const normalizedNote = note && normalize(note)
    const duplicate = normalizedNote === normalize(known.label) || normalizedNote === normalize(key) ||
      (key === 'card' && /^принимаем оплату картой[.!]?$/.test(normalizedNote ?? ''))
    if (!note || duplicate) return { key, label: known.label }
    // При уточнении подпись обозначает тему, а разрешение формулирует сам текст.
    const detail = key === 'sockets' ? note.replace(/^розетки\s+/i, '') : note
    return { key, label: known.label.replace(/^Можно /, 'Посещение '), note: detail }
  }
  if (!note || normalize(note) === normalize(key)) return { key, label: key }
  return { key, label: key, note }
}
