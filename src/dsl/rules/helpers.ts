// Общие помощники правил: строки текста, поля YAML с позициями, схема Zod.
import type { Range } from '../types.ts'

/**
 * Длина «отступа» перед шапкой: пустые строки, пробелы, табы, BOM перед строкой `---`.
 * 0 — шапка начинается с первой строки (или её нет вовсе).
 */
export function indentBeforeFrontmatter(text: string): number {
  return text.match(/^(?:[^\S\n]*\n)*[^\S\n]*(?=---\r?\n)/)?.[0].length ?? 0
}

/** Поле со строковым значением и его позицией — для правил о контактах. */
export interface TextField {
  value: string
  valueRange: Range
}

/** Хвост сообщения и исправление для подсказки «возможно, вы имели в виду». */
export function didYouMean(suggestion: string): { hint: string; fix: { label: string; replace: string } } {
  return {
    hint: `Возможно, вы имели в виду «${suggestion}»?`,
    fix: { label: `Заменить на ${suggestion}`, replace: suggestion },
  }
}
