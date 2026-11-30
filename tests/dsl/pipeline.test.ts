import { expect, it } from 'vitest'
import { processResponse } from '../../src/dsl/generate.ts'
import { PIPELINE_PROBES } from '../fixtures/generation/pipelineProbes.ts'

it.each(PIPELINE_PROBES)('контрольный ответ: $description', ({ description, output, business }) => {
  const result = processResponse(output, description, { business })
  expect({
    errors: result.model.diagnostics.map(({ code }) => code),
    fixes: result.autofix?.fixedCodes,
    markdown: result.autofix?.output,
  }).toMatchSnapshot()
})
