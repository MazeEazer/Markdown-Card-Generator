// Контраст цвета по WCAG 2.1: цвет accent на сайте — это и цвет текста (цены, ссылки, заголовки) на фоне темы.
// Жёлтый #ffd700 на белом даёт 1,4 : 1 — текст не читается; норма для обычного текста — 4,5 : 1.

/** Минимальный контраст обычного текста (WCAG AA). */
export const MIN_TEXT_CONTRAST = 4.5

type Rgb = [number, number, number]

function rgba(color: string): [...Rgb, number] {
  const match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(color)
  if (match) return [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4] ?? 1)]
  const hex = color.slice(1)
  if (!/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(color)) throw new TypeError('Ожидается цвет CSS в HEX или rgb(a)')
  const full = hex.length < 5 ? [...hex].map((c) => c + c).join('') : hex
  return [0, 2, 4, 6].map((i) => i === 6 ? parseInt(full.slice(i, i + 2) || 'ff', 16) / 255
    : parseInt(full.slice(i, i + 2), 16)) as [...Rgb, number]
}

function toRgb(hex: string): Rgb {
  const [r, g, b] = rgba(hex)
  return [r, g, b]
}

const toHex = (rgb: Rgb) => `#${rgb.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('')}`

/** Смешивает слои CSS от фона к переднему плану поверх непрозрачного основания. */
export function compositeColor(underlay: string, ...layers: string[]): string {
  return toHex(layers.reduce((base, layer): Rgb => {
    const [r, g, b, alpha] = rgba(layer)
    return [r, g, b].map((value, i) => value * alpha + base[i] * (1 - alpha)) as Rgb
  }, toRgb(underlay)))
}

export function textOn(background: string): string {
  return contrast('#000000', background) >= contrast('#ffffff', background) ? '#000000' : '#ffffff'
}

/** Относительная яркость по WCAG (с гамма-коррекцией). */
function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(toRgb(a)), luminance(toRgb(b))].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

/**
 * Ближайший к цвету оттенок с нужным контрастом на фоне: смешиваем с чёрным (светлый фон) или белым (тёмный),
 * пока контраст не станет достаточным. Оттенок сохраняется, меняется только светлота.
 */
export function readableAccent(color: string, background: string, target = MIN_TEXT_CONTRAST): string {
  if (contrast(color, background) >= target) return toHex(toRgb(color))
  const towards = toRgb(textOn(background))
  const rgb = toRgb(color)
  for (let step = 1; step <= 100; step++) {
    const t = step / 100
    const mixed = rgb.map((c, i) => c + (towards[i] - c) * t) as Rgb
    const hex = toHex(mixed)
    if (contrast(hex, background) >= target) return hex
  }
  return toHex(towards)
}

/** Принимаем только #hex и приводим к 6 знакам — суффиксы прозрачности требуют формата #rrggbb. */
export function parseAccent(raw: unknown): string {
  if (raw === undefined || raw === null) return 'auto'

  const value = String(raw)
    .trim()
    .split(/\s+#/)[0] // отрезаем inline-комментарий, если он попал в значение
    .trim()
    .toLowerCase()

  const hex = value.replace('#', '')
  if (/^[0-9a-f]{3,4}$/.test(hex)) return `#${[...hex.slice(0, 3)].map((digit) => digit + digit).join('')}`
  return /^(?:[0-9a-f]{6}|[0-9a-f]{8})$/.test(hex) ? `#${hex.slice(0, 6)}` : 'auto'
}
