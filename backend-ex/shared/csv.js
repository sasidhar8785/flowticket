/**
 * CSV helpers shared by the services that export data.
 *
 * - Every cell is quoted (RFC 4180) with embedded quotes doubled.
 * - Dates are written as ISO 8601 (not the server-locale Date#toString()).
 * - Cells that start with = + - @ (or a tab / carriage return) get a leading apostrophe so that spreadsheet
 *   applications show them as text instead of evaluating them as formulas (CSV injection).
 */
export function csvCell(value) {
  let text = value instanceof Date ? value.toISOString() : String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/** @param {string[]} headers  @param {Array<Array<unknown>>} rows */
export function toCsv(headers, rows) {
  return [headers.join(','), ...rows.map((row) => row.map(csvCell).join(','))].join('\n');
}
