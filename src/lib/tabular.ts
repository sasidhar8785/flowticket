/**
 * Reading and writing tabular files in the browser: CSV, Excel (.xlsx) and JSON.
 *
 * No third-party package is used. The only spreadsheet library in the repository (xlsx 0.18.5, reports-service only) has
 * published vulnerabilities for untrusted files and cannot be resolved from the browser, so .xlsx is handled here with the
 * platform's DecompressionStream (inflate) and DOMParser. Supported: Excel 2007+ workbooks (.xlsx) with shared or inline
 * strings, dates (converted to ISO 8601), several sheets. Not supported: the legacy binary .xls format (save it as .xlsx
 * or CSV) and password protected workbooks.
 */

export interface ParsedSheet {
  name: string;
  columns: string[];
  rows: Record<string, unknown>[];
}

export interface ParsedFile {
  kind: 'csv' | 'xlsx' | 'json';
  fileName: string;
  sheets: ParsedSheet[];
}

export class TabularError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TabularError';
  }
}

export const MAX_ROWS = 50_000;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

// ---------------------------------------------------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------------------------------------------------

export function detectDelimiter(sample: string): string {
  const candidates = [',', ';', '\t', '|'];
  let best = ',';
  let bestScore = -1;
  const firstLines = sample.split(/\r?\n/).slice(0, 5).filter((l) => l.length > 0);
  for (const d of candidates) {
    const counts = firstLines.map((line) => {
      let inQuotes = false;
      let n = 0;
      for (const ch of line) {
        if (ch === '"') inQuotes = !inQuotes;
        else if (ch === d && !inQuotes) n += 1;
      }
      return n;
    });
    if (counts.length === 0 || counts[0] === 0) continue;
    // Consistent column count across lines scores higher.
    const consistent = counts.every((c) => c === counts[0]);
    const score = counts[0] * (consistent ? 2 : 1);
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

/** RFC 4180 parser: quoted fields, doubled quotes, embedded newlines, CRLF or LF. */
export function parseCsvText(input: string, delimiter?: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const d = delimiter || detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const pushField = () => {
    row.push(field);
    field = '';
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      i += 1;
    } else if (ch === d) {
      pushField();
      i += 1;
    } else if (ch === '\r') {
      pushRow();
      i += text[i + 1] === '\n' ? 2 : 1;
    } else if (ch === '\n') {
      pushRow();
      i += 1;
    } else {
      field += ch;
      i += 1;
    }
  }
  if (inQuotes) throw new TabularError('The CSV file has an opening quote that is never closed');
  if (field !== '' || row.length > 0) pushRow();
  return rows;
}

/** Undo the apostrophe added by toCsv/writeXlsx to neutralise spreadsheet formulas. */
const unprotect = (s: string) => (/^'[=+\-@]/.test(s) ? s.slice(1) : s);
const protect = (s: string) => (/^[=@]/.test(s) || /^[+-][^0-9.\s]/.test(s) ? `'${s}` : s);

const cellText = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map(cellText).join(';');
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

export function toCsv(columns: string[], rows: Record<string, unknown>[], { bom = true }: { bom?: boolean } = {}): string {
  const quote = (s: string) => (/[",\r\n;]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = [columns.map((c) => quote(c)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => quote(protect(cellText(r[c])))).join(','));
  return (bom ? '﻿' : '') + lines.join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------------------------------------------------------------
// Grid -> sheet (header detection, de-duplication of column names)
// ---------------------------------------------------------------------------------------------------------------------

export function gridToSheet(name: string, grid: unknown[][]): ParsedSheet {
  const nonEmpty = grid.filter((r) => r.some((c) => cellText(c).trim() !== ''));
  if (nonEmpty.length === 0) return { name, columns: [], rows: [] };
  if (nonEmpty.length - 1 > MAX_ROWS) throw new TabularError(`The file has more than ${MAX_ROWS.toLocaleString()} rows. Split it into smaller files.`);
  const header = nonEmpty[0];
  const width = Math.max(header.length, ...nonEmpty.slice(1, 200).map((r) => r.length));
  const seen = new Map<string, number>();
  const columns: string[] = [];
  const keep: number[] = [];
  for (let i = 0; i < width; i++) {
    let label = cellText(header[i]).trim();
    const hasData = nonEmpty.slice(1).some((r) => cellText(r[i]).trim() !== '');
    if (!label && !hasData) continue; // trailing empty column
    if (!label) label = `Column ${i + 1}`;
    const count = (seen.get(label.toLowerCase()) || 0) + 1;
    seen.set(label.toLowerCase(), count);
    columns.push(count > 1 ? `${label} (${count})` : label);
    keep.push(i);
  }
  const rows = nonEmpty.slice(1).map((r) => {
    const obj: Record<string, unknown> = {};
    keep.forEach((srcIndex, k) => {
      const v = r[srcIndex];
      obj[columns[k]] = typeof v === 'string' ? unprotect(v) : v ?? '';
    });
    return obj;
  });
  return { name, columns, rows };
}

// ---------------------------------------------------------------------------------------------------------------------
// ZIP (just enough for .xlsx)
// ---------------------------------------------------------------------------------------------------------------------

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  offset: number;
}

function readZipDirectory(bytes: Uint8Array): ZipEntry[] {
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new TabularError('This is not a valid .xlsx file (zip directory not found)');
  const count = u16(bytes, eocd + 10);
  let p = u32(bytes, eocd + 16);
  const entries: ZipEntry[] = [];
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (u32(bytes, p) !== 0x02014b50) throw new TabularError('The .xlsx file is damaged (bad zip entry)');
    const method = u16(bytes, p + 10);
    const compressedSize = u32(bytes, p + 20);
    const nameLen = u16(bytes, p + 28);
    const extraLen = u16(bytes, p + 30);
    const commentLen = u16(bytes, p + 32);
    const offset = u32(bytes, p + 42);
    entries.push({ name: decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen)), method, compressedSize, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new TabularError('This browser cannot open .xlsx files. Use a current version of Chrome, Edge, Safari or Firefox, or upload CSV.');
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const done = writer.write(data as unknown as BufferSource).then(() => writer.close());
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done: finished } = await reader.read();
    if (finished) break;
    total += value.length;
    if (total > 200 * 1024 * 1024) throw new TabularError('The .xlsx file expands to an unreasonable size');
    chunks.push(value);
  }
  await done;
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

async function readZipText(bytes: Uint8Array, entries: ZipEntry[], name: string): Promise<string | null> {
  const entry = entries.find((e) => e.name === name);
  if (!entry) return null;
  const o = entry.offset;
  if (u32(bytes, o) !== 0x04034b50) throw new TabularError('The .xlsx file is damaged (bad zip header)');
  const start = o + 30 + u16(bytes, o + 26) + u16(bytes, o + 28);
  const raw = bytes.subarray(start, start + entry.compressedSize);
  const data = entry.method === 0 ? raw : entry.method === 8 ? await inflateRaw(raw) : null;
  if (!data) throw new TabularError('The .xlsx file uses an unsupported compression');
  return new TextDecoder('utf-8').decode(data);
}

// ---------------------------------------------------------------------------------------------------------------------
// XLSX reading
// ---------------------------------------------------------------------------------------------------------------------

const xml = (text: string): Document => {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) throw new TabularError('The .xlsx file contains invalid XML');
  return doc;
};
const els = (node: Document | Element, name: string): Element[] => Array.from(node.getElementsByTagNameNS('*', name));

function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() || 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

function isDateFormat(code: string): boolean {
  const stripped = code.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[[^\]]*\]/g, '');
  return /[dmyhs]/i.test(stripped) && !/^(general|0|#)/i.test(stripped.trim());
}

export function excelSerialToIso(serial: number, date1904 = false): string {
  const epoch = Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30);
  const ms = Math.round(serial * 86_400_000);
  const d = new Date(epoch + ms);
  const iso = d.toISOString();
  return Number.isInteger(serial) ? iso.slice(0, 10) : iso.replace('.000Z', 'Z');
}

function sharedStringText(si: Element): string {
  return els(si, 't')
    .filter((t) => t.parentElement?.localName !== 'rPh')
    .map((t) => t.textContent || '')
    .join('');
}

export async function readXlsx(buffer: ArrayBuffer): Promise<ParsedSheet[]> {
  const bytes = new Uint8Array(buffer);
  const entries = readZipDirectory(bytes);
  if (entries.some((e) => e.name === 'EncryptedPackage')) throw new TabularError('Password protected workbooks cannot be imported. Remove the password and try again.');
  const workbookXml = await readZipText(bytes, entries, 'xl/workbook.xml');
  if (!workbookXml) throw new TabularError('This is not an Excel workbook (xl/workbook.xml is missing)');
  const workbook = xml(workbookXml);
  const date1904 = els(workbook, 'workbookPr')[0]?.getAttribute('date1904') === '1';
  const relsXml = await readZipText(bytes, entries, 'xl/_rels/workbook.xml.rels');
  const rels = new Map<string, string>();
  if (relsXml) for (const r of els(xml(relsXml), 'Relationship')) rels.set(r.getAttribute('Id') || '', r.getAttribute('Target') || '');

  const sharedXml = await readZipText(bytes, entries, 'xl/sharedStrings.xml');
  const shared = sharedXml ? els(xml(sharedXml), 'si').map(sharedStringText) : [];

  const stylesXml = await readZipText(bytes, entries, 'xl/styles.xml');
  const dateStyles = new Set<number>();
  if (stylesXml) {
    const styles = xml(stylesXml);
    const customDate = new Set<number>();
    for (const nf of els(styles, 'numFmt')) {
      if (isDateFormat(nf.getAttribute('formatCode') || '')) customDate.add(Number(nf.getAttribute('numFmtId')));
    }
    const cellXfs = els(styles, 'cellXfs')[0];
    if (cellXfs) {
      els(cellXfs, 'xf').forEach((xf, index) => {
        const id = Number(xf.getAttribute('numFmtId') || 0);
        if (BUILTIN_DATE_FORMATS.has(id) || customDate.has(id)) dateStyles.add(index);
      });
    }
  }

  const sheets: ParsedSheet[] = [];
  for (const sheet of els(workbook, 'sheet')) {
    if (sheet.getAttribute('state') === 'hidden' || sheet.getAttribute('state') === 'veryHidden') continue;
    const name = sheet.getAttribute('name') || `Sheet ${sheets.length + 1}`;
    const rid = sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || sheet.getAttribute('r:id') || '';
    let target = rels.get(rid) || `worksheets/sheet${sheets.length + 1}.xml`;
    target = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    const sheetXml = await readZipText(bytes, entries, target);
    if (!sheetXml) continue;
    const grid: unknown[][] = [];
    for (const rowEl of els(xml(sheetXml), 'row')) {
      const rowIndex = Number(rowEl.getAttribute('r') || grid.length + 1) - 1;
      const row: unknown[] = [];
      for (const c of Array.from(rowEl.children).filter((n) => n.localName === 'c')) {
        const ref = c.getAttribute('r') || '';
        const col = ref ? columnIndex(ref) : row.length;
        const type = c.getAttribute('t');
        const v = Array.from(c.children).find((n) => n.localName === 'v')?.textContent ?? '';
        let value: unknown = '';
        if (type === 's') value = shared[Number(v)] ?? '';
        else if (type === 'inlineStr') value = els(c, 't').map((t) => t.textContent || '').join('');
        else if (type === 'str') value = v;
        else if (type === 'b') value = v === '1' ? 'true' : 'false';
        else if (type === 'e') value = '';
        else if (type === 'd') value = v;
        else if (v !== '') {
          const num = Number(v);
          if (Number.isFinite(num) && dateStyles.has(Number(c.getAttribute('s') || 0))) value = excelSerialToIso(num, date1904);
          else if (Number.isFinite(num)) value = String(Number.isInteger(num) ? num : parseFloat(num.toPrecision(15)));
          else value = v;
        }
        row[col] = value;
      }
      for (let k = 0; k < row.length; k++) if (row[k] === undefined) row[k] = '';
      grid[rowIndex] = row;
    }
    for (let k = 0; k < grid.length; k++) if (!grid[k]) grid[k] = [];
    const parsed = gridToSheet(name, grid);
    if (parsed.columns.length > 0) sheets.push(parsed);
  }
  if (sheets.length === 0) throw new TabularError('The workbook has no sheet with data');
  return sheets;
}

// ---------------------------------------------------------------------------------------------------------------------
// XLSX writing (stored zip, inline strings)
// ---------------------------------------------------------------------------------------------------------------------

let crcTable: Uint32Array | null = null;
function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const stripControl = (s: string) => Array.from(s).filter((ch) => { const c = ch.charCodeAt(0); return c >= 32 || c === 9 || c === 10 || c === 13; }).join('');
const esc = (s: string) =>
  stripControl(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function columnName(i: number): string {
  let s = '';
  let n = i + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function zipStore(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const header = (size: number) => new DataView(new ArrayBuffer(size));
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const lh = header(30);
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x0800, true); // UTF-8 names
    lh.setUint16(8, 0, true); // stored
    lh.setUint32(14, crc, true);
    lh.setUint32(18, f.data.length, true);
    lh.setUint32(22, f.data.length, true);
    lh.setUint16(26, name.length, true);
    parts.push(new Uint8Array(lh.buffer), name, f.data);
    const ch = header(46);
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, f.data.length, true);
    ch.setUint32(24, f.data.length, true);
    ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const centralSize = central.reduce((n, p) => n + p.length, 0);
  const end = header(22);
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of all) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export interface SheetInput {
  name: string;
  columns: string[];
  rows: Record<string, unknown>[];
}

export function writeXlsx(sheets: SheetInput[]): Uint8Array {
  const enc = new TextEncoder();
  const safeName = (n: string, i: number) => (n.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || `Sheet${i + 1}`);
  const files: { name: string; data: Uint8Array }[] = [];
  files.push({
    name: '[Content_Types].xml',
    data: enc.encode(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets
        .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
        .join('')}</Types>`
    )
  });
  files.push({
    name: '_rels/.rels',
    data: enc.encode(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
    )
  });
  files.push({
    name: 'xl/workbook.xml',
    data: enc.encode(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
        .map((s, i) => `<sheet name="${esc(safeName(s.name, i))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets></workbook>`
    )
  });
  files.push({
    name: 'xl/_rels/workbook.xml.rels',
    data: enc.encode(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
        .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
        .join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
    )
  });
  files.push({
    name: 'xl/styles.xml',
    data: enc.encode(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>'
    )
  });
  sheets.forEach((s, i) => {
    const widths = s.columns.map((c) => {
      const longest = Math.max(c.length, ...s.rows.slice(0, 200).map((r) => Math.min(cellText(r[c]).length, 60)));
      return Math.min(Math.max(longest + 2, 8), 60);
    });
    const cell = (value: string, row: number, col: number, style = 0) =>
      value === '' ? '' : `<c r="${columnName(col)}${row}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
    const rowsXml = [
      `<row r="1">${s.columns.map((c, col) => cell(c, 1, col, 1)).join('')}</row>`,
      ...s.rows.map((r, rowIndex) => `<row r="${rowIndex + 2}">${s.columns.map((c, col) => cell(protect(cellText(r[c])), rowIndex + 2, col)).join('')}</row>`)
    ].join('');
    files.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: enc.encode(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths
          .map((w, k) => `<col min="${k + 1}" max="${k + 1}" width="${w}" customWidth="1"/>`)
          .join('')}</cols><sheetData>${rowsXml}</sheetData></worksheet>`
      )
    });
  });
  return zipStore(files);
}

// ---------------------------------------------------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------------------------------------------------

function flatten(value: unknown, prefix: string, out: Record<string, unknown>, depth = 0) {
  if (value && typeof value === 'object' && !Array.isArray(value) && depth < 3) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out, depth + 1);
    return;
  }
  if (Array.isArray(value)) {
    out[prefix] = value.every((v) => v === null || ['string', 'number', 'boolean'].includes(typeof v)) ? value.join(';') : JSON.stringify(value);
    return;
  }
  out[prefix] = value === null || value === undefined ? '' : value;
}

export function parseJsonText(text: string): ParsedSheet[] {
  let data: unknown;
  try {
    data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    throw new TabularError('The file is not valid JSON');
  }
  const arrays: { name: string; items: unknown[] }[] = [];
  if (Array.isArray(data)) arrays.push({ name: 'Data', items: data });
  else if (data && typeof data === 'object') {
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) if (Array.isArray(v)) arrays.push({ name: k, items: v });
  }
  if (arrays.length === 0) throw new TabularError('The JSON must be a list of records, or an object that contains a list');
  return arrays
    .map((a) => {
      const columns: string[] = [];
      const rows = a.items.slice(0, MAX_ROWS).map((item) => {
        const flat: Record<string, unknown> = {};
        flatten(item, '', flat);
        if (!item || typeof item !== 'object') flat['value'] = item;
        delete flat[''];
        for (const k of Object.keys(flat)) if (!columns.includes(k)) columns.push(k);
        return flat;
      });
      return { name: a.name, columns, rows };
    })
    .filter((s) => s.columns.length > 0);
}

// ---------------------------------------------------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------------------------------------------------

function decodeText(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer); // Excel's "CSV" on Windows
  }
}

export async function parseFile(file: { name: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> }): Promise<ParsedFile> {
  if (file.size > MAX_FILE_BYTES) throw new TabularError(`The file is larger than ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB. Split it into smaller files.`);
  const buffer = await file.arrayBuffer();
  const lower = file.name.toLowerCase();
  const head = new Uint8Array(buffer.slice(0, 4));
  const isZip = head[0] === 0x50 && head[1] === 0x4b;
  if (lower.endsWith('.xls') && !isZip) throw new TabularError('Legacy .xls files are not supported. In Excel choose Save As, then Excel Workbook (.xlsx) or CSV.');
  if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm') || isZip) return { kind: 'xlsx', fileName: file.name, sheets: await readXlsx(buffer) };
  const text = decodeText(buffer);
  if (lower.endsWith('.json') || /^\s*[[{]/.test(text.slice(0, 20))) return { kind: 'json', fileName: file.name, sheets: parseJsonText(text) };
  const grid = parseCsvText(text);
  const sheet = gridToSheet(file.name.replace(/\.[^.]+$/, '') || 'Data', grid);
  if (sheet.columns.length === 0) throw new TabularError('The file has no data');
  return { kind: 'csv', fileName: file.name, sheets: [sheet] };
}

export function downloadBytes(fileName: string, data: Uint8Array | string, mime: string) {
  const blob = new Blob([data as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export type ExportFormat = 'csv' | 'xlsx' | 'json';

export function downloadTable(baseName: string, format: ExportFormat, columns: string[], rows: Record<string, unknown>[], sheetName = 'Data') {
  if (format === 'csv') return downloadBytes(`${baseName}.csv`, toCsv(columns, rows), 'text/csv;charset=utf-8');
  if (format === 'json') return downloadBytes(`${baseName}.json`, JSON.stringify(rows, null, 2), 'application/json');
  return downloadBytes(`${baseName}.xlsx`, writeXlsx([{ name: sheetName, columns, rows }]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}
