import type { CardData } from '../types/card.ts'
import type { DocumentNode, FrontmatterNode } from './ast.ts'
import { readCardHeader } from './cardData.ts'
import { parseDocument } from './parser.ts'
import { accentRule } from './rules/accent.ts'
import { checkBlockSyntax, checkHeadings } from './rules/blockSyntax.ts'
import { checkContactsBlock, contactsRule } from './rules/contacts.ts'
import { checkBlockFields, checkHeaderFields, type CheckedFields } from './rules/fields.ts'
import { frontmatterSyntaxRule } from './rules/frontmatterSyntax.ts'
import { checkHours } from './rules/hours.ts'
import { addressRule, checkMap } from './rules/location.ts'
import type { Diagnostic, Severity } from './types.ts'

export interface RuleContext {
  text: string
  frontmatter: FrontmatterNode | null
  header: Omit<CardData, 'sections'> | null
  fields: CheckedFields
}

export type Rule = (context: RuleContext) => Diagnostic[]

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 }

export function validateDocument(ast: DocumentNode, header = readCardHeader(ast.frontmatter)): Diagnostic[] {
  const { text, frontmatter } = ast
  const { fields, diagnostics: headerFields } = checkHeaderFields(frontmatter)
  const context = { text, frontmatter, header, fields }
  const diagnostics = [
    ...frontmatterSyntaxRule(context), ...checkHeadings(ast.invalidHeadings), ...accentRule(context),
    ...contactsRule(context), ...addressRule(context), ...headerFields,
  ]
  const serviceTitles = new Set<string>()
  for (const section of ast.sections) {
    for (const block of section.blocks) {
      diagnostics.push(...checkBlockSyntax(block, text))
      switch (block.name) {
        case 'hours': diagnostics.push(...checkHours(block)); break
        case 'contacts': diagnostics.push(...checkContactsBlock(block, header)); break
        case 'map': diagnostics.push(...checkMap(block, header)); break
      }
      diagnostics.push(...checkBlockFields(block, text, serviceTitles))
    }
  }
  return diagnostics.sort((a, b) => a.from - b.from || SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
}

export function validate(text: string): Diagnostic[] {
  return validateDocument(parseDocument(text))
}
