// Ссылки на контакты бизнеса: владелец пишет номер и имя пользователя, ссылки строит генератор.
// Используется блоками сайта (:::contacts, кнопка «Записаться», панель связи) и разметкой Schema.org.
import type { DocumentJson } from '../schema/document.ts'
import { parseRussianPhone } from './phone.ts'
import type { ContactName } from '../schema/frontmatter.ts'
import type { IconName } from '../schema/icons.ts'

/** Ссылки на профиль, из которых можно достать имя пользователя. */
const PROFILE_LINKS: Partial<Record<ContactName, RegExp>> = {
  telegram: /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/@?([\w]+)\/?$/i,
  vk: /^(?:https?:\/\/)?(?:www\.|m\.)?vk\.(?:com|ru)\/([\w.]+)\/?$/i,
  instagram: /^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([\w.]+)\/?(?:\?.*)?$/i,
}

/** Контакты, где нужно имя пользователя (а не номер, почта или сайт). В MAX имени нет — только ссылка на профиль. */
export const USERNAME_CONTACTS: ContactName[] = ['telegram', 'vk', 'instagram']

/** Ссылка на профиль в MAX: https://max.ru/u/<код> (копируется в приложении). */
export const MAX_LINK = /^https:\/\/(?:www\.)?max\.ru\/\S+$/i

/** Имя пользователя из ссылки на профиль или из «@имя». null — значение уже не ссылка и не @имя. */
export function usernameFromLink(contact: ContactName, value: string): string | null {
  const text = value.trim()
  const link = PROFILE_LINKS[contact]?.exec(text)
  if (link) return link[1]
  if (/^@[\w.]+$/.test(text)) return text.slice(1)
  return null
}

/**
 * Проблема с именем пользователя Telegram или null, если имя подходит.
 * Правила Telegram: 5–32 символа, латинские буквы, цифры и «_», начинается с буквы, не заканчивается «_».
 */
export function telegramUsernameProblem(username: string): string | null {
  if (/[/.]/.test(username)) return 'нужно имя пользователя, а не ссылка'
  if (/[а-яё]/i.test(username)) return 'в имени пользователя Telegram только латинские буквы, цифры и «_»'
  if (/^\+?[\d\s()-]+$/.test(username)) return 'нужно имя пользователя, а не номер телефона (в Telegram: Настройки → Имя пользователя)'
  if (!/^[a-z0-9_]+$/i.test(username)) return 'в имени пользователя Telegram только латинские буквы, цифры и «_»'
  if (username.length < 5 || username.length > 32) return 'имя пользователя Telegram — от 5 до 32 символов'
  if (!/^[a-z]/i.test(username)) return 'имя пользователя Telegram начинается с буквы'
  if (username.endsWith('_')) return 'имя пользователя Telegram не может заканчиваться на «_»'
  return null
}

export type ContactKind = 'phone' | ContactName

export interface ContactLink {
  kind: ContactKind
  /** Название способа связи: «Telegram», «Телефон» */
  label: string
  /** Текст кнопки главного действия: «Позвонить», «Написать в Telegram» */
  action: string
  /** Как показать контакт: «+7 999 123-45-67», «@barber_ivan» */
  display: string
  /** Ссылка; null — значение записано так, что ссылку построить нельзя (валидатор об этом предупредит) */
  href: string | null
  icon: IconName
}

export const CONTACT_LABELS: Record<ContactKind, { label: string; action: string; icon: IconName }> = {
  phone: { label: 'Телефон', action: 'Позвонить', icon: 'phone' },
  telegram: { label: 'Telegram', action: 'Написать в Telegram', icon: 'telegram' },
  whatsapp: { label: 'WhatsApp', action: 'Написать в WhatsApp', icon: 'whatsapp' },
  max: { label: 'MAX', action: 'Написать в MAX', icon: 'max' },
  vk: { label: 'ВКонтакте', action: 'Написать ВКонтакте', icon: 'vk' },
  instagram: { label: 'Instagram', action: 'Написать в Instagram', icon: 'instagram' },
  email: { label: 'Почта', action: 'Написать на почту', icon: 'mail' },
  website: { label: 'Сайт', action: 'Перейти на сайт', icon: 'globe' },
}

/** Порядок на сайте: сначала звонок и мессенджеры, потом соцсети, почта и сайт. */
const ORDER: ContactKind[] = ['phone', 'telegram', 'whatsapp', 'max', 'vk', 'instagram', 'email', 'website']

/** Номер для ссылок: российский → +7XXXXXXXXXX, иностранный «+375 …» → как есть цифрами. */
function phoneDigits(value: string): { e164: string; display: string } | null {
  const russian = parseRussianPhone(value)
  if (russian) return russian
  if (/^\+[\d\s().-]+$/.test(value)) return { e164: `+${value.replace(/\D/g, '')}`, display: value }
  return null
}

/** Имя пользователя из имени, «@имени» или ссылки на профиль. */
function username(kind: ContactName, value: string): string | null {
  const name = usernameFromLink(kind, value) ?? value
  return /^[\w.]+$/.test(name) ? name : null
}

function build(kind: ContactKind, value: string): Pick<ContactLink, 'display' | 'href'> {
  switch (kind) {
    case 'phone':
    case 'whatsapp': {
      const phone = phoneDigits(value)
      if (!phone) return { display: value, href: null }
      const href = kind === 'phone' ? `tel:${phone.e164}` : `https://wa.me/${phone.e164.slice(1)}`
      return { display: phone.display, href }
    }
    case 'telegram':
    case 'vk':
    case 'instagram': {
      const name = username(kind, value)
      if (!name) return { display: value, href: null }
      const domains = { telegram: 't.me', vk: 'vk.com', instagram: 'instagram.com' }
      return { display: kind === 'vk' ? `vk.com/${name}` : `@${name}`, href: `https://${domains[kind]}/${name}` }
    }
    case 'max':
      return MAX_LINK.test(value) ? { display: 'Профиль в MAX', href: value } : { display: value, href: null }
    case 'email':
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? { display: value, href: `mailto:${value}` } : { display: value, href: null }
    case 'website': {
      const href = /^https?:\/\//i.test(value) ? value : /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(value) ? `https://${value}` : null
      return { display: value.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''), href }
    }
  }
}

/** Все указанные контакты бизнеса в порядке показа на сайте. */
export function contactLinks(card: Pick<DocumentJson, 'phone' | 'contacts'>): ContactLink[] {
  const values: Partial<Record<ContactKind, string>> = { ...card.contacts, phone: card.phone }
  return ORDER.flatMap((kind) => {
    const value = values[kind]?.trim()
    return value ? [{ kind, ...CONTACT_LABELS[kind], ...build(kind, value) }] : []
  })
}

/**
 * Главный способ связи — для кнопок «Записаться / Связаться»: `contacts.primary`,
 * иначе телефон, иначе первый контакт, по которому можно перейти. null — связаться не по чему.
 */
export function primaryLink(card: Pick<DocumentJson, 'phone' | 'contacts'>): ContactLink | null {
  const links = contactLinks(card).filter((link) => link.href)
  const primary = card.contacts?.primary
  return links.find((link) => link.kind === primary) ?? links.find((link) => link.kind === 'phone') ?? links[0] ?? null
}
