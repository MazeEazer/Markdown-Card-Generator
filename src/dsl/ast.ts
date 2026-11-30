import type { Document, Node } from 'yaml'
import type { TableData } from '../types/card.ts'
import type { HoursLineResult } from './hours.ts'
import type { Range } from './types.ts'

// Дерево разбора документа. Все диапазоны — смещения в исходном тексте целиком,
// не в отдельной секции или шапке: валидатор и редактор работают с ними напрямую.

export interface FrontmatterField {
  key: string
  keyRange: Range
  /** null — поле без значения (`accent:` или `accent: #abc`, где `#abc` — YAML-комментарий) */
  valueRange: Range | null
  node: Node | null
}

/** Шапка между строками `---`. */
export interface FrontmatterNode {
  end: number
  /** Смещение начала YAML-текста: диапазоны внутри `yaml` считаются от него */
  yamlFrom: number
  /** Документ библиотеки yaml — для правил, которым нужны вложенные поля (contacts) */
  yaml: Document
  /** Значение шапки как объект; при ошибках YAML или не-объекте — {} */
  data: Record<string, unknown>
  fields: FrontmatterField[]
}

/** Поле элемента блока: `key: value` плюс строки-продолжения без ключа. */
export interface BlockFieldNode {
  /** Имя поля в нижнем регистре */
  key: string
  keyRange: Range
  /** Строки значения склеены пробелом, как в CardData */
  value: string
  /** От начала значения в строке с ключом до конца последней строки-продолжения */
  valueRange: Range
}

/** Элемент блока — группа строк между пустыми строками. */
export interface BlockItemNode {
  from: number
  fields: BlockFieldNode[]
  /** Строки без ключа до первого поля — они не попадают в CardData */
  stray: Range[]
}

export interface SourceLine extends Range {
  text: string
}

/** Блок `:::name attrs … :::`. */
export interface BlockNode {
  /** Имя блока в нижнем регистре */
  name: string
  nameRange: Range
  attrs: string
  /** Строка открытия `:::name …` */
  openRange: Range
  /** Строка закрытия `:::`; null — блок не закрыт и тянется до конца документа */
  closeRange: Range | null
  items: BlockItemNode[]
  lines: SourceLine[]
  hours?: { line: SourceLine; result: HoursLineResult }[]
}

/** Секция `## Заголовок` (или текст до первого заголовка). */
export interface SectionNode {
  from: number
  title: string
  /** Содержимое ровно так, как его видит CardData: обрезано, `##` без названия заменено на `***` */
  content: string
  table?: TableData
  blocks: BlockNode[]
}

export interface DocumentNode {
  text: string
  frontmatter: FrontmatterNode | null
  /** Все секции, включая пустые (в CardData пустые не попадают) */
  sections: SectionNode[]
  invalidHeadings: Range[]
}
