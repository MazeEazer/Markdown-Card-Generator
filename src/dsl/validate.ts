import type { CardData } from '../types/card.ts'
import type { DocumentNode } from './ast.ts'
import { readCardHeader } from './cardData.ts'
import { parseDocument } from './parser.ts'
import { accentRule } from './rules/accent.ts'
import { blockDetailsRule } from './rules/blockDetails.ts'
import { blockSyntaxRule } from './rules/blockSyntax.ts'
import { contactsRule } from './rules/contacts.ts'
import { checkFields, type CheckedFields } from './rules/fields.ts'
import { frontmatterSyntaxRule } from './rules/frontmatterSyntax.ts'
import { hoursRule } from './rules/hours.ts'
import { locationRule } from './rules/location.ts'
import type { Diagnostic, Severity } from './types.ts'

export interface RuleContext {
  text: string
  ast: DocumentNode
  header: Omit<CardData, 'sections'> | null
  fields: CheckedFields
}

export type Rule = (context: RuleContext) => Diagnostic[]

const RULES: Rule[] = [
  frontmatterSyntaxRule, blockSyntaxRule, accentRule,
  contactsRule, locationRule, hoursRule, blockDetailsRule,
]
const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 }

export function validateDocument(ast: DocumentNode, header = readCardHeader(ast.frontmatter)): Diagnostic[] {
  const { fields, diagnostics } = checkFields(ast)
  const context = { text: ast.text, ast, header, fields }
  return [...RULES.flatMap((rule) => rule(context)), ...diagnostics].sort(
    (a, b) => a.from - b.from || SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
  )
}

export function validate(text: string): Diagnostic[] {
  return validateDocument(parseDocument(text))
}
