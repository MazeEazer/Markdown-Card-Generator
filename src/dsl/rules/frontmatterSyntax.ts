// Синтаксис шапки: незакрытая шапка и ошибки YAML — с понятным сообщением вместо английского текста библиотеки.
import { yamlValue } from '../frontmatter.ts'
import type { Diagnostic, DiagnosticFix, Range } from '../types.ts'
import type { Rule } from '../validate.ts'
import { lineAt } from '../position.ts'
import { indentBeforeFrontmatter } from './helpers.ts'

/** Значение после первого `ключ: ` в строке, если в нём есть двоеточие. */
function valueWithColon(text: string, line: Range): Range | null {
  const match = text.slice(line.from, line.to).match(/^(\s*[^\s:#][^:#]*:\s+)(.*\S)\s*$/)
  if (!match || !match[2].includes(':') || /^["']/.test(match[2])) return null
  const from = line.from + match[1].length
  return { from, to: from + match[2].length }
}

function describe(code: string, text: string, range: Range): { message: string; fix?: DiagnosticFix } {
  const line = lineAt(text, range.from)

  switch (code) {
    case 'DUPLICATE_KEY': {
      const key = text.slice(line.from, line.to).split(':')[0].trim()
      return { message: `Поле «${key}» указано в шапке дважды — оставьте одно` }
    }
    case 'TAB_AS_INDENT':
      return {
        message: 'Отступ сделан клавишей Tab — в шапке нужны пробелы',
        fix: { label: 'Заменить на пробелы', replace: '  ', from: range.from, to: range.to },
      }
    case 'MISSING_CHAR':
      return { message: 'Не хватает закрывающей кавычки или скобки' }
    case 'BAD_SCALAR_START':
      // Частый случай: «telegram: @ivan» — @ в начале значения в YAML запрещён
      if (text[range.from] === '@') {
        return {
          message: 'Имя пользователя пишется без @',
          fix: { label: 'Убрать @', replace: '', from: range.from, to: range.from + 1 },
        }
      }
      return { message: 'Значение начинается с особого символа — возьмите его в кавычки' }
    case 'MULTIPLE_DOCS':
      return { message: 'Лишняя строка --- внутри шапки: шапка должна быть одна' }
    case 'BLOCK_AS_IMPLICIT_KEY': {
      const value = valueWithColon(text, line)
      if (value) {
        const quoted = `"${text.slice(value.from, value.to).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
        return {
          message: 'В значении есть двоеточие — возьмите значение в кавычки',
          fix: { label: `Заменить на ${quoted}`, replace: quoted, ...value },
        }
      }
      break
    }
  }

  return { message: 'Ошибка в шапке: проверьте в этой строке отступы, двоеточие после названия поля и кавычки' }
}

/**
 * Где закрыть шапку: после последнего непустого поля перед первым разделом «##» или блоком «:::».
 * GigaChat-3-Lightning часто не пишет закрывающую строку --- (шаг 8: 6 из 13 ответов), а исправить по просьбе
 * не может. Если между --- и разделом есть строки не вида «поле: значение» — граница неочевидна: это догадка.
 */
function closingPoint(text: string): number | null {
  const lines = text.split('\n')
  const body = lines.findIndex((line, i) => i > 0 && /^(##(\s|$)|:::)/.test(line))
  if (body < 0) return null
  let last = body - 1
  while (last > 0 && !lines[last].trim()) last--
  if (last === 0) return null
  const header = lines.slice(1, last + 1)
  const yamlLike = header.every((line) => !line.trim() || /^\s*(#|-\s|[\w-]+\s*:)/.test(line) || /^\s+\S/.test(line))
  const at = lines.slice(0, last + 1).join('\n').length + 1
  return yamlLike ? at : null
}

export const frontmatterSyntaxRule: Rule = ({ text, frontmatter }) => {

  // Шапка есть, но не с первой строки — парсер её не видит; остальные проблемы шапки — после исправления
  const indent = indentBeforeFrontmatter(text)
  if (indent > 0) {
    return [
      {
        from: indent,
        to: indent + 3,
        severity: 'error',
        code: 'frontmatter-not-first',
        message: 'Шапка должна начинаться с первой строки: перед --- не должно быть пустых строк и пробелов',
        fix: { label: 'Убрать пустые строки в начале', replace: '', from: 0, to: indent },
      },
    ]
  }

  if (!frontmatter) {
    if (!/^---\r?\n/.test(text)) return [{
      ...lineAt(text, 0), severity: 'error', code: 'missing-frontmatter',
      message: 'Нет шапки с названием — сайт не покажется. Добавьте в начало шапку с полем name',
      fix: { label: 'Добавить шапку', replace: '---\nname: Моё название\n---\n\n', from: 0, to: 0 },
    }]
    const close = closingPoint(text)
    return [
      {
        ...lineAt(text, 0),
        severity: 'error',
        code: 'unclosed-frontmatter',
        message: 'Шапка не закрыта: после последнего поля шапки нужна строка ---',
        fix: close === null ? undefined : { label: 'Закрыть шапку', replace: '---\n', from: close, to: close },
      },
    ]
  }

  if (!frontmatter.yaml.errors.length) {
    const name = frontmatter.fields.find((field) => field.key === 'name')
    if (!name) return [{
      from: 0, to: 3, severity: 'error', code: 'missing-name',
      message: 'В шапке нет названия (name) — сайт не покажется',
      fix: { label: 'Добавить поле name', replace: 'name: Моё название\n', from: frontmatter.yamlFrom, to: frontmatter.yamlFrom },
    }]
    if (!String(yamlValue(name.node) ?? '').trim()) return [{
      ...name.keyRange, severity: 'error', code: 'missing-name',
      message: 'Название (name) пустое — сайт не покажется',
    }]
    return []
  }

  // Одна ошибка на строку: библиотека часто выдаёт по несколько на одну причину
  const seenLines = new Set<number>()
  const diagnostics: Diagnostic[] = []
  for (const error of frontmatter.yaml.errors) {
    const range = { from: frontmatter.yamlFrom + error.pos[0], to: frontmatter.yamlFrom + error.pos[1] }
    const line = lineAt(text, range.from)
    if (seenLines.has(line.from)) continue
    seenLines.add(line.from)

    // Подчёркиваем всю строку: позиция ошибки YAML часто указывает на один символ, где разбор остановился
    diagnostics.push({ ...line, severity: 'error', code: 'invalid-yaml', ...describe(error.code, text, range) })
  }
  return diagnostics
}
