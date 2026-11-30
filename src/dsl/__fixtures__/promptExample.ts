import { buildSystemPrompt } from '../prompt.ts'
import { documentSchema } from '../schema/document.ts'

const example = buildSystemPrompt().split('\nПример ответа:\n')[1].split('\n\nОтвет —')[0]
export const EXAMPLE_JSON = documentSchema.parse(JSON.parse(example))
