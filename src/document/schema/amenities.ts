// Ключ, подпись на сайте, подсказки редактора и явное упоминание в описании бизнеса.
interface AmenityDefinition {
  label: string
  mention: RegExp
  promptLabel?: string
}

export const AMENITIES = {
  parking: {
    label: 'Парковка',
    mention: /(?<![\p{L}])(?:парковк|автостоянк)/u,
  },
  wifi: {
    label: 'Wi-Fi',
    mention: /(?<![\p{L}])(?:wi[\s-]?fi|вай[\s-]?фа(?:й|я|ем|ю|е)|бесплатн\S*\s+интернет)/u,
  },
  card: {
    label: 'Оплата картой',
    mention: /(?<![\p{L}])(?:оплат\S*\s+карт|принима\S*\s+карт|карт\S*\s+(?:принима|не\s+принима)|безнал|терминал)/u,
  },
  accessible: {
    label: 'Доступная среда',
    mention: /(?<![\p{L}])(?:пандус|доступн\S*\s+сред|без\s+ступен)/u,
  },
  kids: {
    label: 'Можно с детьми',
    mention: /(?<![\p{L}])(?:детск\S*\s+(?:уголок|зон|комнат|площадк)|(?:можно|приходите)\s+с\s+(?:детьми|ребенком))/u,
  },
  pets: {
    label: 'Можно с животными',
    mention: /(?<![\p{L}])(?:с\s+(?:животн|собак|питомц|кошк)|pet[\s-]?friendly)/u,
  },
  coffee: {
    label: 'Напитки для гостей',
    // Оставляем прежнюю подсказку в JSON Schema. Один ключ покрывает и кофе, и чай.
    promptLabel: 'Кофе и чай для гостей',
    mention: /(?<![\p{L}])(?:(?:кофе|чай)(?:\s+и\s+(?:кофе|чай))?\s+для\s+(?:гостей|клиентов)|угоща\S*\s+(?:кофе|чаем)|бесплатн\S*\s+(?:кофе|чай)|зон\p{L}*\s+ожидани\p{L}*\s+с\s+кофе(?!\p{L}))/u,
  },
  waiting: {
    label: 'Зона ожидания',
    mention: /(?<![\p{L}])(?:(?:зон|комнат|зал)\S*\s+ожидани)/u,
  },
  delivery: {
    label: 'Доставка',
    mention: /(?<![\p{L}])(?:доставк|доставля|курьер)/u,
  },
  ac: {
    label: 'Кондиционер',
    mention: /(?<![\p{L}])(?:кондиционер|климат[\s-]?контрол)/u,
  },
  wardrobe: {
    label: 'Гардероб',
    mention: /(?<![\p{L}])(?:гардероб|раздевалк)/u,
  },
  online: {
    label: 'Онлайн-формат',
    mention: /(?<![\p{L}])(?:онлайн|online|дистанцион|zoom|google\s+meet)/u,
  },
  visit: {
    label: 'Выезд к клиенту',
    mention: /(?<![\p{L}])(?:выезд\S*\s+к\s+(?:клиент|вам)|выезжа|приед\S*\s+к\s+вам|на\s+дом\s+к\s+клиент)/u,
  },
  certificate: {
    label: 'Подарочные сертификаты',
    mention: /(?<![\p{L}])(?:подарочн\S*\s+сертификат|сертификат\S*\s+в\s+подарок)/u,
  },
} as const satisfies Record<string, AmenityDefinition>

export type AmenityKey = keyof typeof AMENITIES

export const AMENITY_KEYS = Object.keys(AMENITIES) as [AmenityKey, ...AmenityKey[]]

/**
 * Частые удобства без готовой иконки. Модель иногда называет их машинным
 * ключом (`sockets`, `terrace`, `shower`), поэтому для проверки по описанию
 * нужен русский образец. На сайте они получают общую иконку.
 */
const AMENITY_ALIASES = {
  sockets: { label: 'Розетки', mention: /(?<![\p{L}])(?:розетк|электрическ\S*\s+точк)/u },
  outlets: { label: 'Розетки', mention: /(?<![\p{L}])(?:розетк|электрическ\S*\s+точк)/u },
  terrace: { label: 'Веранда', mention: /(?<![\p{L}])веранд/u },
  veranda: { label: 'Веранда', mention: /(?<![\p{L}])веранд/u },
  shower: { label: 'Душ', mention: /(?<![\p{L}])душ(?:а|ем|е|у)?(?![\p{L}])/u },
} satisfies Record<string, Omit<AmenityDefinition, 'promptLabel'>>

export type AmenityAliasKey = keyof typeof AMENITY_ALIASES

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

/** Русское название и образец упоминания для известного удобства или частого псевдонима. */
export function amenityDefinition(key: string): AmenityDefinition | undefined {
  return amenity(key) ?? amenity(canonicalAmenityKey(key))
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
