export function extractHistoricalMarkdown(output: string): string {
  let text = output.trim()
  const fenced = text.match(/```[a-zA-Z]*[ \t]*\r?\n([\s\S]*?)\r?\n?```/)
  if (fenced) text = fenced[1].trim()
  if (!text.startsWith('---')) {
    const header = text.search(/^---[ \t]*$/m)
    if (header > 0) text = text.slice(header)
  }
  return text.endsWith('\n') ? text : text + '\n'
}
