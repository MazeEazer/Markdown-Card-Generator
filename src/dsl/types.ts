export interface Diagnostic {
  severity: 'error' | 'warning'
  code: string
  message: string
  field?: string
  section?: number
}
