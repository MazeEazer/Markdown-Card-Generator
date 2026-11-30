// Ключ, подпись на сайте, подсказки редактора и явное упоминание в описании бизнеса.
interface AmenityDefinition {
  label: string
  aliases: string[]
  mention: RegExp
}

export const AMENITIES = {
  parking: {
    label: 'Парковка',
    aliases: ['парковка', 'парковки', 'стоянка', 'parking'],
    mention: /(?<![\p{L}])(?:парковк|автостоянк)/u,
  },
  wifi: {
    label: 'Wi-Fi',
    aliases: ['wi-fi', 'wi_fi', 'wi fi', 'вайфай', 'вай-фай', 'вай фай', 'интернет', 'internet'],
    mention: /(?<![\p{L}])(?:wi[\s-]?fi|вай[\s-]?фай|бесплатн\S*\s+интернет)/u,
  },
  card: {
    label: 'Оплата картой',
    aliases: ['карта', 'карты', 'картой', 'оплата', 'оплата картой', 'безнал', 'cards', 'payment'],
    mention: /(?<![\p{L}])(?:оплат\S*\s+карт|принима\S*\s+карт|карт\S*\s+(?:принима|не\s+принима)|безнал|терминал)/u,
  },
  accessible: {
    label: 'Доступная среда',
    aliases: ['доступность', 'доступная_среда', 'пандус', 'инвалиды', 'accessibility'],
    mention: /(?<![\p{L}])(?:пандус|доступн\S*\s+сред|без\s+ступен)/u,
  },
  kids: {
    label: 'Можно с детьми',
    aliases: ['дети', 'детям', 'с_детьми', 'детская', 'детский_уголок', 'children', 'child'],
    mention: /(?<![\p{L}])(?:детск\S*\s+(?:уголок|зон|комнат|площадк)|(?:можно|приходите)\s+с\s+(?:детьми|ребенком))/u,
  },
  pets: {
    label: 'Можно с животными',
    aliases: ['животные', 'питомцы', 'собаки', 'с_животными', 'pet', 'animals'],
    mention: /(?<![\p{L}])(?:с\s+(?:животн|собак|питомц|кошк)|pet[\s-]?friendly)/u,
  },
  coffee: {
    label: 'Кофе и чай для гостей',
    aliases: ['кофе', 'чай', 'напитки', 'tea'],
    mention: /(?<![\p{L}])(?:(?:кофе|чай)(?:\s+и\s+(?:кофе|чай))?\s+для\s+(?:гостей|клиентов)|угоща\S*\s+(?:кофе|чаем)|бесплатн\S*\s+(?:кофе|чай))/u,
  },
  waiting: {
    label: 'Зона ожидания',
    aliases: ['ожидание', 'зона_ожидания', 'ожидания'],
    mention: /(?<![\p{L}])(?:(?:зон|комнат|зал)\S*\s+ожидани)/u,
  },
  delivery: {
    label: 'Доставка',
    aliases: ['доставка', 'курьер'],
    mention: /(?<![\p{L}])(?:доставк|доставля|курьер)/u,
  },
  ac: {
    label: 'Кондиционер',
    aliases: ['кондиционер', 'кондей', 'conditioner', 'aircon'],
    mention: /(?<![\p{L}])(?:кондиционер|климат[\s-]?контрол)/u,
  },
  wardrobe: {
    label: 'Гардероб',
    aliases: ['гардероб', 'раздевалка', 'cloakroom'],
    mention: /(?<![\p{L}])(?:гардероб|раздевалк)/u,
  },
  online: {
    label: 'Онлайн-формат',
    aliases: ['онлайн', 'дистанционно', 'дистанционные'],
    mention: /(?<![\p{L}])(?:онлайн|online|дистанцион|zoom|google\s+meet)/u,
  },
  visit: {
    label: 'Выезд к клиенту',
    aliases: ['выезд', 'выезжаю', 'на_дом', 'на_дому', 'home_visit'],
    mention: /(?<![\p{L}])(?:выезд\S*\s+к\s+(?:клиент|вам)|выезжа|приед\S*\s+к\s+вам|на\s+дом\s+к\s+клиент)/u,
  },
  certificate: {
    label: 'Подарочные сертификаты',
    aliases: ['сертификат', 'сертификаты', 'подарок', 'gift', 'подарочный_сертификат'],
    mention: /(?<![\p{L}])(?:подарочн\S*\s+сертификат|сертификат\S*\s+в\s+подарок)/u,
  },
} as const satisfies Record<string, AmenityDefinition>

export type AmenityKey = keyof typeof AMENITIES

export const AMENITY_KEYS = Object.keys(AMENITIES) as [AmenityKey, ...AmenityKey[]]

/** Привычные написания → key (для подсказки при неизвестном key). */
export const AMENITY_ALIASES: Record<string, AmenityKey> = Object.fromEntries(
  AMENITY_KEYS.flatMap((key) => AMENITIES[key].aliases.map((alias) => [alias, key] as const)),
)

/** «parking — Парковка, wifi — Wi-Fi, …» для справки и промпта. */
export const AMENITY_LIST = AMENITY_KEYS.map((key) => `${key} — ${AMENITIES[key].label}`).join(', ')
