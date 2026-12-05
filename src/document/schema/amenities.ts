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

/** «parking — Парковка, wifi — Wi-Fi, …» для справки и промпта. */
export const AMENITY_LIST = AMENITY_KEYS.map((key) => {
  const amenity: AmenityDefinition = AMENITIES[key]
  return `${key} — ${amenity.promptLabel ?? amenity.label}`
}).join(', ')
