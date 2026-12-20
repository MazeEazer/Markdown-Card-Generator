import { contactLinks, USERNAME_CONTACTS, usernameFromLink, type ContactKind } from '../../../src/document/domain/contactLinks.ts'
import { markdown } from '../../../src/document/dsl.ts'
import type { DocumentJson } from '../../../src/document/schema/document.ts'
import { hasMissingPrimary, type Diagnostic } from '../../../src/document/validate.ts'

const emailToken = /[\w.!#$%&'*+/=?^_{|}~-]+@[\w-]+(?:\.[\w-]+)+/gi
const webToken = /https?:\/\/[^\s<>"'«»]+|(?<![@\p{L}\d./-])(?:[\p{L}\d-]+\.)+[\p{L}]{2,}(?::\d+)?(?:[/?#][^\s<>"'«»]*)?/giu
const webOrEmail = new RegExp('(' + webToken.source + ')|' + emailToken.source, 'giu')
const phoneToken = /(?<![\p{L}\d])(?:(?<wa>whatsapp|ватсап)[ \t]*[:—-]?[ \t]*)?(?<phone>\+?(?:\(\d{2,4}\)|\d)[\d ().\u00a0\u202f-]{7,}\d)(?![\p{L}\d])/giu
const handles = /(?<!\p{L})(telegram|телеграм|vk|вк|вконтакте|instagram|инстаграм)(?:[ \t]*[:—-][ \t]*@?|[ \t]+@)([\w.]+)(?![\p{L}\p{N}_.@:/-])/giu
const platforms: Record<string, 'telegram' | 'vk' | 'instagram'> = {
  telegram: 'telegram', телеграм: 'telegram', vk: 'vk', вк: 'vk', вконтакте: 'vk', instagram: 'instagram', инстаграм: 'instagram',
}

function key(href: string) {
  if (/^mailto:/i.test(href)) return 'mailto:' + href.slice(7).replace(/@[^@]+$/, domain => domain.toLowerCase())
  if (/^tel:/i.test(href)) return numberHref(endpoint('phone', href.slice(4)))
  const url = URL.parse(href)
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) return
  if (!url.search && !url.hash) for (const kind of USERNAME_CONTACTS) {
    const account = usernameFromLink(kind, url.href)
    if (account) return kind + ':' + account.toLowerCase()
  }
  return url.host + url.pathname + url.search + url.hash
}

function endpoint(kind: ContactKind, value: string) {
  return contactLinks(kind === 'phone' ? { phone: value } : { contacts: { [kind]: value } })[0]?.href
}

function numberHref(href?: string | null) {
  return /^(?:tel:\+|https:\/\/wa\.me\/)[1-9]\d{7,14}$/.test(href ?? '') ? href : null
}

export function verifyGeneratedHeader(document: DocumentJson, description: string) {
  const diagnostics: Diagnostic[] = []
  if (!document.phone && !document.contacts && !document.links?.length) return { document, diagnostics }
  const supplied = new Set<string>()
  function add(href?: string | null) {
    const address = href && key(href)
    if (address) supplied.add(address)
  }
  function record(href: string) {
    add(href)
    const url = URL.parse(href)
    if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) return
    const number = url.hostname === 'wa.me' ? url.pathname.slice(1)
      : url.hostname === 'api.whatsapp.com' && url.pathname === '/send' ? url.searchParams.get('phone') : null
    if (number && /^[1-9]\d{7,14}$/.test(number)) add(endpoint('whatsapp', '+' + number))
    for (const kind of USERNAME_CONTACTS) {
      const account = usernameFromLink(kind, href)
      if (account) supplied.add(kind + ':' + account.toLowerCase())
    }
  }

  type Node = ReturnType<typeof markdown.parse>['children'][number]
  function read(node: Node) {
    if (node.type === 'link' || node.type === 'definition') record(node.url)
    else if ('children' in node) node.children.forEach(child => read(child as Node))
    else if (node.type === 'text') {
      const text = node.value.replace(handles, (_, platform: string, account: string) => {
        add(endpoint(platforms[platform.toLowerCase()], account.replace(/\.$/, '').toLowerCase()))
        return '\0'
      }).replace(webOrEmail, (value, url: string | undefined) => {
        if (url) record((/^https?:\/\//i.test(url) ? '' : 'https://') + url.replace(/[.,;!?)]+$/, ''))
        else add(endpoint('email', value))
        return '\0'
      })
      for (const match of text.matchAll(phoneToken)) {
        const { wa, phone } = match.groups!
        const suffix = text.slice(match.index + match[0].length)
        add(endpoint(wa || /^[ \t]*(?:\([ \t]*)?(?:whatsapp|ватсап)(?!\p{L})/iu.test(suffix) ? 'whatsapp' : 'phone', phone))
      }
    }
  }
  markdown.parse(description).children.forEach(read)

  const checked = { ...document, contacts: document.contacts && { ...document.contacts } }
  function keep(href: string | null | undefined, field: string) {
    const address = href && key(href)
    if (address && supplied.has(address)) return true
    diagnostics.push({ severity: 'warning', code: 'contact-origin-unconfirmed', field,
      message: 'Удалён реквизит, который не подтверждается исходным описанием.' })
    return false
  }
  for (const { kind, href } of contactLinks(document)) {
    if (kind === 'phone') {
      if (!keep(numberHref(href), 'phone')) delete checked.phone
    } else if (!keep(kind === 'whatsapp' ? numberHref(href) : href, 'contacts.' + kind)) delete checked.contacts?.[kind]
  }
  if (checked.contacts?.primary && hasMissingPrimary(checked)) {
    keep(null, 'contacts.primary')
    delete checked.contacts.primary
  }
  if (checked.contacts && !Object.keys(checked.contacts).length) delete checked.contacts
  if (document.links?.length) {
    checked.links = document.links.filter(({ url }, index) => keep(url.trim(), 'links[' + index + ']'))
    if (!checked.links.length) delete checked.links
  }
  return { document: diagnostics.length ? checked : document, diagnostics }
}
