import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { GENERATION_MODELS } from '../../../src/dsl/generate'
import { GenerateSiteDialog } from '../../../src/components/GenerateSiteDialog'

// Вызов функции generate-site в разметке не нужен — без него тест не тянет клиент Supabase
vi.mock('../../../src/lib/generateSite', () => ({ generateSiteFromDescription: vi.fn() }))

describe('GenerateSiteDialog', () => {
  const html = renderToStaticMarkup(
    <GenerateSiteDialog createSite={async () => ({ data: null, error: null })} onCreated={() => {}} onClose={() => {}} />,
  )

  it('нет «Настроек для эксперимента»: ни выбора модели, ни режима', () => {
    expect(html).not.toContain('Настройки для эксперимента')
    expect(html).not.toContain('<select')
    for (const model of GENERATION_MODELS) expect(html).not.toContain(model)
    expect(html).not.toContain('markdown')
  })

  it('для генерации есть поле описания без выбора ниши', () => {
    expect(html).toContain('<textarea')
    expect(html).not.toContain('role="radiogroup"')
    expect(html).not.toContain('aria-label="Вид бизнеса"')
  })
})
