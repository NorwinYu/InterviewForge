/**
 * CSV cell escaping.
 *
 * Quoting alone is not enough: a spreadsheet treats `=…`, `+…`, `-…` and `@…` as a formula
 * even inside quotes, so `=HYPERLINK("http://evil","click")` in an audit `detail` field
 * executes when the export is opened. Prefix those cells with a tab, which spreadsheets
 * treat as literal text.
 */
export function csvCell(value: unknown): string {
  const raw = String(value ?? '')
  const neutralised = /^[=+\-@\t\r]/.test(raw) ? `\t${raw}` : raw
  return `"${neutralised.replace(/"/g, '""')}"`
}

/** Build a CSV document with a BOM so Excel detects UTF-8. */
export function csvDocument(header: string[], rows: unknown[][]): string {
  return '\ufeff' + [header.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n')
}
