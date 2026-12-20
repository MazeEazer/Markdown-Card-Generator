// Ссылки на карты по адресу: без координат и ключей — Яндекс и 2ГИС сами ищут место по тексту.
export interface MapLinks {
  /** Встраиваемая карта (iframe) */
  widget: string
  yandex: string
  twoGis: string
}

export function mapLinks(query: string): MapLinks {
  const text = encodeURIComponent(query)
  return {
    widget: `https://yandex.ru/map-widget/v1/?text=${text}&z=16`,
    yandex: `https://yandex.ru/maps/?text=${text}`,
    twoGis: `https://2gis.ru/search/${text}`,
  }
}
