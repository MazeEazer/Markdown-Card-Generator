# Результат упрощения генерации MD Card

Эталон — `c969cbad930d3eee2b03db7397f2b52da44c475d`. Новый идентификатор — `mdcard-markdown-dsl-recovery`. Решение принимает первый технически пригодный DSL, сохраняя два полных запроса и два точечных ремонта. Локальное восстановление начинается после штатных попыток, использует исходники от позднего к раннему и возвращает проверенный `DocumentJson`. При отсутствии имени используется «Новый сайт». При отсутствии полезного содержимого форма показывает ошибку без создания сайта. Три схемы и правила остановки приведены в [описании конвейера](GENERATION.md). [Архитектурный анализ](GENERATION_ARCHITECTURE_ANALYSIS.md)

## Сложность

| Модуль | Строки до → после | Объявления типов до → после | Экспортируемые объявления до → после |
|---|---:|---:|---:|
| `generate.ts` | 291 → 219 | 9 → 8 | 14 → 14 |
| `decode.ts` | 188 → 212 | 2 → 1 | 9 → 8 |
| `blocks.ts` | 123 → 123 | 3 → 3 | 3 → 3 |
| `journal.ts` | 135 → 130 | 2 → 2 | 4 → 4 |
| `prompt.ts` | 107 → 107 | 0 → 0 | 3 → 3 |
| `dsl.ts` | 447 → 447 | Грамматика прежняя | Контракт прежний |

Измерение управляющего кода через TypeScript AST учитывает `if`, циклы, тернарные выражения и `case` в теле `generateSite` и его локальных функциях. Получилось 36 → 23. Публичных исходов 6 → 3. До изменения сравнивались наличие имени, счёт строк и порядок источников при равенстве, отдельно проверялся размер уже пригодного документа. После изменения действуют приём первого строгого результата и обход восстановимых версий от поздней к ранней. Источник, в котором удалось извлечь только имя, пропускается.

Удалены `CheckedDocument`, публичный `PartialDocument`, `best`, `contentSize`, `losesContent` и `fallback` с изменением записей попыток. Сырые поля дерева остаются внутри парсера. Проверенный документ, диагностика и источник итогового DSL доступны из дискриминированного результата. Отдельная модель для редактора больше не нужна. Оркестратор использует проверку из `decode.ts`, ремонт из `blocks.ts` и промпт из `prompt.ts`. Прямого вызова `validateDocument` из оркестратора нет. Журнал использует явный номер источника вместо сравнения ссылок на объекты. На защите остаётся объяснить этапы проверки, ремонта и восстановления. Оценка наполнения и конкуренция промежуточных документов исчезли.

## Офлайн-сравнение

- 159 цепочек обработаны с подстановкой только ответов на совпадающий пользовательский запрос. Полностью воспроизведена 71 цепочка, включая 21 из v12–v14. Обе реализации выполнили по 86 запросов. 65 исходов `valid` теперь называются `success`; шесть `recovered` сохранились. Все 71 DSL пригодны для штатного разбора при создании и открытии сайта, прошли предметную проверку и отрендерились общим React-рендером с разбираемым JSON-LD.
- У 70 цепочек совпали DSL, HTML и Markdown-экспорт. Единственная разница содержимого DSL у «Паузы» v12. Источник изменился с попытки №1 на №4, сообщение о связи только по электронной почте и отсутствии телефона и соцсетей оформлено цитатой. Остальные части DSL, факты, пригодность и четыре вызова совпадают. В некоторых цепочках изменился номер выбранного источника при совпадающем DSL. Это видно в ведомости.
- У 45 из 88 незавершённых цепочек нужный ответ отсутствует, у 43 не совпал текст следующего запроса. Для них проверен доступный префикс, а локальный запас указан отдельно от итога. Для всех 104 безымянных кандидатов подстановка имени прошла проверку модели, сериализацию и повторный разбор.
- В регрессионном тесте с Анной и Максимом пригодный ремонт сохраняет только Анну за два вызова. Эталон давал оба отзыва за четыре. Это согласованное изменение, а не наблюдение новой живой серии.

[Ведомость фактического прогона](../experiments/generation-recovery-replay.csv) · [Ведомость предварительного анализа](../experiments/generation-architecture-analysis.csv)

## Ограничение обратного порядка

Финальная проверка взяла все 159 записанных цепочек. Отдельно восстановлены полные ответы и целые DSL после подстановок, которые принимает текущий `applyBlockRepair`. Получено 195 пригодных кандидатных документов. В 36 цепочках был выбор между несколькими кандидатами, в 11 первый и последний кандидаты различались по DSL. Это сравнение записанных источников, поэтому оно включает ответы на запросы старых версий. Полный точный повтор по-прежнему возможен для 71 цепочки.

- В раннем парном архиве №09 первый пригодный кандидат сохраняет отзыв Сергея от 3 марта 2026 года «Согласовали замену заранее». Поздний пригодный кандидат теряет весь этот отзыв. В №12 аналогично исчезает отзыв Максима от 6 мая 2026 года «Вовремя согласовали крепления». Текущие запросы продолжения расходятся с архивными. Это наблюдаемая потеря фактов при выборе между кандидатами, финал современных цепочек неизвестен. [Парный архив](../experiments/markdown-dsl-final-pair-run.zip)
- В плоской серии №04 «Льняной складень» в позднем кандидате исчезает карта. Адрес, условия приёма ткани и тарифы остаются в тексте и таблице. Это потеря способа представления, а адрес сохранён. Полный точный повтор этой цепочки недоступен. [Архив плоской серии](../experiments/markdown-dsl-flat-pair-run.zip)
- Среди полностью воспроизведённых запусков, завершившихся восстановлением, существенная потеря полезных фактов из-за обратного порядка не обнаружена. У «Паузы» изменилось оформление, у «Северного берега» и «Тихого листа» размещение ссылок, а у «Поворота» поздний источник сохранил дополнительную карточку «Набережная» с описанием и фотографией.

Технически пригодный поздний кандидат может опускать сведения из раннего. Конвейер сохраняет детерминированный обратный порядок. Смысловую полноту следует оценивать по фактам в отдельных офлайн-проверках.

## Область изменений

- Генерация: `generate.ts`, `decode.ts`, `journal.ts`, `generate-site/handler.ts`.
- Клиент: `useGeneration.ts`, `GenerateSiteDialog.tsx`, `PlaygroundPage.tsx`, `App.tsx`.
- Аналитика и документация: `experiments/run.mjs`, `experiments/evaluate.mjs`, `experiments/README.md`, `README.md`, руководства в `docs/` и две поцепочечные ведомости.
- Тесты: контракт HTTP и Deno, логические вызовы и выбор источника, клиентская очередь и существующие проверки DSL, тарифов, расписания и отображения.

Для дальнейшей офлайн-проверки полезно добавить реальные сохранённые примеры, где разный набор важных сведений сохранился в разных попытках. Это позволит оценивать политику выбора по конкретным фактам. Доказательств того, что новая политика повышает смысловую полноту на произвольных вводах, выборка не даёт.

## Проверки реализации варианта B

[Финальная проверка после исправления валютной предпроверки B04](../experiments/MD_CARD_FINAL_B04_QUALITY_AUDIT.md).

- Node — 119 тестов. Deno — один тест штатного обработчика. Проверка типов и клиентская сборка прошли. Собраны `generate-site` и `publish-site` штатным скриптом с кешированным Deno 2.9.6.
- Lint — четыре имеющихся предупреждения Fast Refresh. Клиентская сборка предупреждает о размере чанка.
- В Chrome с временной SQLite проверены автоматическое открытие редактора для восстановленного сайта с нейтральным именем, раскрытие и закрытие предупреждения, сохранение правки и повторное открытие. При ответах без полезного содержимого форма сохранила описание и показала ошибку. Новая запись в SQLite не появилась.
- На 71 архивном документе проверены штатный HTML, встроенный JSON-LD и Markdown-экспорт. Полноценный живой прогон потребуется для оценки частоты смысловых потерь на новых ответах.

### Файлы текущей реализации

- `README.md`
- `docs/ARCHITECTURE.md`
- `docs/ARCHITECTURE_GUIDE.md`
- `docs/CODE_WALKTHROUGH.md`
- `docs/GENERATION.md`
- `experiments/README.md`
- `experiments/evaluate.mjs`
- `experiments/run.mjs`
- `src/App.tsx`
- `src/components/GenerateSiteDialog.tsx`
- `src/components/PlaygroundPage.tsx`
- `src/document/generation/decode.ts`
- `src/document/generation/generate.ts`
- `src/document/generation/journal.ts`
- `src/hooks/useGeneration.ts`
- `supabase/functions/generate-site/handler.ts`
- `tests/deno-dsl.test.ts`
- `tests/dsl.test.mts`
- `tests/generate-api.test.mts`
- `tests/generation-block-repair.test.mts`
- `tests/generation-client.test.mts`
- `tests/generation-dsl-repair.test.mts`
- `tests/postprocessing-audit.test.mts`
- `tests/tariff-recovery.test.mts`
- `tests/text-tariffs.test.mts`
- `docs/GENERATION_ARCHITECTURE_ANALYSIS.md`
- `docs/GENERATION_RECOVERY_RESULTS.md`
- `experiments/generation-architecture-analysis.csv`
- `experiments/generation-recovery-replay.csv`

## Полный код основной функции

```ts
export async function generateSite({
  description, business, model, askGigaChat, deadlineMs,
  requestTimeoutMs = deadlineMs, minAttemptMs = 0, now = Date.now, systemPrompt = buildSystemPrompt({ business }),
}: GenerateOptions): Promise<GenerationResult> {
  const deadline = now() + deadlineMs
  const attempts: Attempt[] = []
  const trace = { systemPrompt, attempts }
  const error = (failureReason: FailureReason): GenerationResult =>
    ({ ...trace, outcome: 'error', document: null, failureReason })

  if (namesForeignCurrency(description)) return error('unsupported-currency')

  let blockRepairs = 0
  let reason: FailureReason = 'invalid-dsl'
  let request = `Описание бизнеса:\n${description}`

  async function ask(request: string) {
    const started = now()
    const remaining = deadline - started
    if (remaining <= 0 || (attempts.length && remaining < minAttemptMs)) return
    const attempt: Attempt = { request, reachedModel: true, latencyMs: 0 }
    attempts.push(attempt)
    try {
      attempt.reply = await askGigaChat(model, systemPrompt, request, Math.min(remaining, requestTimeoutMs))
      return { attempt, reason: attempt.reply.finishReason === 'blacklist' ? 'refused' : undefined } as const
    } catch (error) {
      attempt.reachedModel = !(error instanceof ModelNotReachedError)
      attempt.error = error instanceof Error ? error.message : String(error)
      return { attempt, reason: error instanceof ModelNotReachedError && error.reason === 'busy'
        ? 'busy' : now() >= deadline ? 'deadline' : 'model-error' } as const
    } finally {
      attempt.latencyMs = now() - started
    }
  }

  function check(attempt: Attempt, source: string) {
    const checked = checkModelDsl(source)
    attempt.source = checked.source
    attempt.decodeDiagnostics = checked.diagnostics
    return checked
  }

  function accepted(document: DocumentJson, diagnostics: Diagnostic[], fixedCodes: string[] = []): GenerationResult {
    const downgraded = fixedCodes.includes('section-downgraded')
    const common = { ...trace, document, fixedCodes, selectedAttempt: attempts.length }
    if (!downgraded) return { ...common, outcome: 'success', diagnostics }
    return { ...common, outcome: 'recovered', failureReason: reason, diagnostics: [...diagnostics, {
      severity: 'warning', code: 'section-downgraded', message: 'Повреждённая секция сохранена как обычный текст.',
    }] }
  }

  full: for (let index = 0; index < MAX_ATTEMPTS; index++) {
    const call = await ask(request)
    if (call?.reason === 'refused') return error('refused')
    if (!call?.attempt.reply) {
      reason = call?.reason ?? 'deadline'
      break
    }
    const { attempt } = call
    const reply = call.attempt.reply
    const first = check(attempt, reply.text)
    if (reply.finishReason === 'length') {
      reason = 'length'
      break
    }
    if (first.ok) return accepted(first.document, first.diagnostics)

    reason = first.reason
    const plan = inspectDsl(first.source)
    while (plan && blockRepairs < MAX_BLOCK_REPAIRS) {
      const repair = await ask(buildBlockRepairRequest(description, plan))
      if (!repair) break
      blockRepairs++
      if (repair.reason === 'refused') return error('refused')
      if (repair.reason === 'busy') {
        reason = 'busy'
        break full
      }
      const replacement = repair.attempt.reply
      if (!replacement) break
      const applied = replacement.finishReason === 'length' ? null : applyBlockRepair(first.source, plan, replacement.text)
      if (!applied) {
        repair.attempt.decodeDiagnostics = [replacement.finishReason === 'length'
          ? { severity: 'error', code: 'block-repair-truncated', message: 'Ответ точечного ремонта обрезан.' }
          : { severity: 'error', code: 'block-repair-rejected', message: 'Ответ точечного ремонта не прошёл проверку формата или состава замен.' }]
        continue
      }
      const repaired = check(repair.attempt, applied.source)
      if (repaired.ok) return accepted(repaired.document, repaired.diagnostics,
        applied.downgraded ? ['block-repaired', 'section-downgraded'] : ['block-repaired'])
    }
    request = buildRepairRequest(description, first.source, first.diagnostics.filter(({ severity }) => severity === 'error'))
  }

  const recovered = recoverSources(attempts.map(({ source }, index) => ({ source, index: index + 1 })))
  return recovered
    ? { ...trace, ...recovered, outcome: 'recovered', failureReason: reason }
    : error(reason)
}
```
