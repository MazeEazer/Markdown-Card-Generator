import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planBlockRepair, readReplacements, replaceBlocks } from '../src/document/generation/blockRepair.ts'
import { generateSite } from '../src/document/generation/generate.ts'
import { parseDsl } from '../src/document/dsl.ts'

const header = ':::header\nname: Лаборатория\n:::'
const text = ':::text[О работе]\nМакеты **из бумаги**.\n:::'
const table = ':::table[Каталог]\n| Вид | Цена |\n| --- | --- |\n| Модель | 260 ₽ |\n:::'
const services = ':::services[Работы]\n| Название | Цена | Длительность |\n| --- | --- | --- |\n| Сборка | 500 | 30 минут |\n:::'
const damaged = [header, text, table.replace(':::table[Каталог]', ':::table[Каталог]{bad="value"}'), services.replace('Длительность', 'Время')].join('\n\n')
const description = 'Лаборатория. Макеты из бумаги. В каталоге модель за 260 рублей. Сборка — 500 рублей, 30 минут.'

test('раздельный и групповой запросы заменяют только ошибочные позиции', async () => {
  for (const strategy of ['single', 'batch'] as const) {
    const plan = planBlockRepair(damaged, description, strategy)!
    const groups = plan.groups
    assert.deepEqual(groups.flatMap(({ targets }) => targets.map(({ index, line }) => [index, line])), [[2, 9], [3, 15]])
    const replacements = strategy === 'batch' ? [table + '\n\n' + services] : [table, services]
    const merged = replaceBlocks(plan.source, groups.flatMap(({ targets }, i) => readReplacements(replacements[i], targets)!.changes))
    assert.equal(parseDsl(merged).parts[1], text)
    const calls: string[] = []
    const result = await generateSite({
      repairStrategy: strategy, description, model: 'GigaChat-3-Ultra', deadlineMs: 10000,
      askGigaChat: async (_, system, request) => {
        calls.push(system)
        if (calls.length > 1) assert(!request.includes('**из бумаги**'))
        return { text: calls.length === 1 ? damaged : replacements[calls.length - 2], finishReason: 'stop' }
      },
    })
    assert.equal(result.outcome, 'valid')
    assert.equal(calls.length, strategy === 'batch' ? 2 : 3)
    assert(calls[1].length < calls[0].length)
  }
})

test('шапка исправляется по позиции, лишние или переставленные блоки отклоняются', () => {
  const plan = planBlockRepair(damaged.replace('name: Лаборатория', 'name: 42'), description, 'batch')!
  const { targets } = plan.groups[0]
  assert.deepEqual(targets.map(({ type }) => type), ['header', 'table', 'services'])
  assert.equal(readReplacements([header, services, table].join('\n\n'), targets), undefined)
  assert.equal(readReplacements([header, table, services, text].join('\n\n'), targets), undefined)
})

test('неоднозначная граница ведёт к полному повтору', async () => {
  const broken = damaged.replace(text, text.slice(0, -3))
  assert.equal(planBlockRepair(broken, description, 'batch'), undefined)
  let calls = 0
  const fixed = [header, text, table, services].join('\n\n')
  const result = await generateSite({
    repairStrategy: 'batch', description, model: 'GigaChat-3-Ultra', deadlineMs: 10000,
    askGigaChat: async () => ({ text: ++calls === 1 ? broken : fixed, finishReason: 'stop' }),
  })
  assert.equal(result.outcome, 'valid')
  assert.equal(calls, 2)
  assert.equal(result.attempts[1].repair, undefined)
})

test('подтверждённое публичное удобство без ключа остаётся текстом', async () => {
  const result = await generateSite({
    description: 'Лаборатория. Для клиентов есть пеленальный столик. Личное кресло не публиковать.',
    model: 'GigaChat-3-Ultra', deadlineMs: 10000,
    askGigaChat: async () => ({ text: header + '\n\n:::amenities\ntitle: Удобства\nitems:\n' +
      '  - key: changing-table\n    text: Пеленальный столик\n  - key: personal-chair\n    text: Личное кресло\n:::' }),
  })
  assert.equal(result.attempts.length, 1)
  assert.equal(result.outcome, 'valid')
  assert.deepEqual(result.document?.sections, [{ type: 'text', title: 'Для посетителей', content: 'Для клиентов есть пеленальный столик' }])
})

test('предупреждения об отсутствующих контактах не требуют запроса', async () => {
  const result = await generateSite({
    repairStrategy: 'batch', description, model: 'GigaChat-3-Ultra', deadlineMs: 10000,
    askGigaChat: async () => ({ text: header + '\n\n' + text }),
  })
  assert.equal(result.outcome, 'valid')
  assert.equal(result.attempts.length, 1)
  assert(result.attempts[0].document?.diagnostics.some(({ code }) => code === 'no-contacts'))
})

test('бюджет времени ограничивает второй отдельный запрос', async () => {
  let now = 0
  let calls = 0
  const result = await generateSite({
    repairStrategy: 'single', description, model: 'GigaChat-3-Ultra', deadlineMs: 35, minAttemptMs: 20,
    now: () => now,
    askGigaChat: async (_, __, ___, timeout) => {
      assert.equal(timeout, 35 - now)
      now += 10
      return { text: ++calls === 1 ? damaged : table, finishReason: 'stop' }
    },
  })
  assert.equal(calls, 2)
  assert.equal(result.failureReason, 'deadline')
})

test('пакет с двумя повреждёнными блоками одного типа требует полного повтора', () => {
  const block = table.replace(':::table[Каталог]', ':::table[Каталог]{bad="value"}')
  const source = [header, block, block.replace('Каталог', 'Другой каталог')].join('\n\n')
  assert.equal(planBlockRepair(source, description, 'batch'), undefined)
  assert.equal(planBlockRepair(source, description, 'single')?.groups.length, 2)
})

test('после слияния проверяются приватность шапки и достоверность нового расписания', async () => {
  const damagedHeader = ':::header\nname: 12\n:::'
  const secretHeader = ':::header\nname: Лаборатория\ncity: Казань\naddress: ул. Садовая, 12\n:::'
  const schedule = ':::hours[Часы]\n- Пн: 09:00–21:00\n:::'
  let calls = 0
  const result = await generateSite({
    repairStrategy: 'batch', description: 'Лаборатория делает макеты из бумаги онлайн. Домашний адрес: Казань, ул. Садовая, 12. Адрес не публиковать.',
    model: 'GigaChat-3-Ultra', deadlineMs: 10000,
    askGigaChat: async () => ({ text: ++calls === 1
      ? [damagedHeader, text, schedule.replace('- Пн:', 'Пн:')].join('\n\n')
      : [secretHeader, schedule].join('\n\n'), finishReason: 'stop' }),
  })
  assert.equal(result.outcome, 'valid')
  assert.equal(calls, 2)
  assert.deepEqual(result.document?.sections.map(({ type }) => type), ['text'])
  assert.doesNotMatch(JSON.stringify(result.document), /Казан|Садов|21:00/)
})
