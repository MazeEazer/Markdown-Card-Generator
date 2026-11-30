import { CONTACT_LABELS, contactLinks } from '../contactLinks.ts'
import { MAX_LINK, telegramUsernameProblem, USERNAME_CONTACTS, usernameFromLink } from '../contacts.ts'
import { parseRussianPhone } from '../phone.ts'
import { CONTACT_NAMES, PRIMARY_TARGETS } from '../schema/frontmatter.ts'
import type { Diagnostic } from '../types.ts'
import type { Rule } from '../validate.ts'
import type { TextField } from './helpers.ts'

/** Номер другой страны: «+» и не +7 — не трогаем, ссылка для звонка построится как есть. */
const FOREIGN = /^\+(?!7)[\d\s().-]+$/

function checkPhone(field: TextField, whatsapp: boolean): Diagnostic[] {
  const phone = parseRussianPhone(field.value)

  if (phone) {
    if (field.value === phone.display) return []
    return [
      {
        ...field.valueRange,
        severity: 'warning',
        code: 'phone-format',
        message: `Запишите номер в едином виде: ${phone.display}`,
        fix: { label: `Заменить на ${phone.display}`, replace: phone.display },
      },
    ]
  }

  if (FOREIGN.test(field.value)) return []

  return [
    whatsapp
      ? {
          ...field.valueRange,
          severity: 'warning',
          code: 'whatsapp-not-phone',
          message: 'В WhatsApp указывается номер телефона, к которому он привязан, например +7 999 123-45-67',
        }
      : {
          ...field.valueRange,
          severity: 'warning',
          code: 'phone-format',
          message: 'Не похоже на российский номер: нужно 10 цифр после +7, например +7 999 123-45-67',
        },
  ]
}

const phoneRule: Rule = ({ fields: { root, contacts } }) => {
  const phone = root.get('phone')
  const whatsapp = contacts.get('whatsapp')
  return [...(phone ? checkPhone(phone, false) : []), ...(whatsapp ? checkPhone(whatsapp, true) : [])]
}

const contactUsernameRule: Rule = ({ fields: { contacts } }) => {
  const diagnostics: Diagnostic[] = []

  for (const contact of USERNAME_CONTACTS) {
    const field = contacts.get(contact)
    if (!field) continue

    const username = usernameFromLink(contact, field.value)
    if (username) {
      diagnostics.push({
        ...field.valueRange,
        severity: 'warning',
        code: 'contact-link',
        message: 'Укажите только имя пользователя — ссылку сайт построит сам',
        fix: { label: `Заменить на ${username}`, replace: username },
      })
    }

    if (contact === 'telegram') {
      const name = username ?? field.value
      const problem = telegramUsernameProblem(name)
      if (problem) {
        diagnostics.push({
          ...field.valueRange,
          severity: 'warning',
          code: 'telegram-username',
          message: `Имя «${name}» не подходит для Telegram: ${problem}`,
        })
      }
    }
  }

  // В MAX нет имён пользователей — нужна ссылка на профиль из приложения
  const max = contacts.get('max')
  if (max && !MAX_LINK.test(max.value)) {
    diagnostics.push({
      ...max.valueRange,
      severity: 'warning',
      code: 'max-not-link',
      message:
        'Для MAX нужна ссылка на профиль: в приложении откройте профиль → значок QR-кода → «Поделиться» и вставьте ссылку сюда',
    })
  }

  return diagnostics
}

const primaryRule: Rule = ({ fields: { root, contacts } }) => {
  const primary = contacts.get('primary')
  // Недопустимое значение — забота правила invalid-value
  if (!primary || !(PRIMARY_TARGETS as readonly string[]).includes(primary.value)) return []

  const available = PRIMARY_TARGETS.filter((key) => key === 'phone' ? root.has(key) : contacts.has(key))
  if (available.some((key) => key === primary.value)) return []

  const where = primary.value === 'phone' ? 'телефон (phone) не указан' : `${primary.value} не указан в contacts`
  return [
    {
      ...primary.valueRange,
      severity: 'warning',
      code: 'primary-unknown',
      message: `Главная кнопка ведёт на ${CONTACT_LABELS[primary.value as keyof typeof CONTACT_LABELS].label}, но ${where}`,
      // Единственный указанный способ связи — очевидная замена
      fix: available.length === 1 ? { label: `Заменить на ${available[0]}`, replace: available[0] } : undefined,
    },
  ]
}

/** Ссылки в links, по которым тоже можно связаться. */
const CONTACT_LINK = /^(tel:|mailto:|https?:\/\/(www\.)?(t\.me|wa\.me|vk\.com|vk\.ru|instagram\.com)\/)/i

const noContactsRule: Rule = ({ header: card }) => {
  if (!card) return []

  const reachable =
    Boolean(card.phone) ||
    CONTACT_NAMES.some((key) => key !== 'website' && card.contacts?.[key]) ||
    card.links.some((link) => CONTACT_LINK.test(link.url))
  if (reachable) return []

  return [
    {
      from: 0,
      to: 3,
      severity: 'warning',
      code: 'no-contacts',
      message:
        'Нет ни телефона, ни мессенджера — клиенты не смогут с вами связаться. Добавьте в шапку phone или contacts, например:\nphone: +7 999 123-45-67\ncontacts:\n  telegram: ваше_имя',
    },
  ]
}

const contactsBlockRule: Rule = ({ text, ast, header: card }) => {
  const blocks = ast.sections.flatMap((section) => section.blocks).filter((block) => block.name === 'contacts')
  if (!blocks.length) return []

  const empty = card !== null && !contactLinks(card).length && !card.address

  return blocks.flatMap((block): Diagnostic[] => {
    const diagnostics: Diagnostic[] = []
    if (empty) {
      diagnostics.push({
        ...block.nameRange,
        severity: 'warning',
        code: 'contacts-block-empty',
        message: 'В блоке «Контакты» нечего показать: добавьте в шапку phone, address или contacts',
      })
    }
    if (text.slice(block.bodyRange.from, block.bodyRange.to).trim()) {
      diagnostics.push({
        ...block.bodyRange,
        severity: 'info',
        code: 'contacts-block-text',
        message: 'Текст внутри :::contacts не показывается: блок берёт телефон, адрес и мессенджеры из шапки',
        fix: { label: 'Убрать текст из блока', replace: '' },
      })
    }
    return diagnostics
  })
}

export const contactsRule: Rule = (context) => [
  ...phoneRule(context), ...contactUsernameRule(context), ...primaryRule(context),
  ...noContactsRule(context), ...contactsBlockRule(context),
]
