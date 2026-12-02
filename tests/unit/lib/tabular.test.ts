import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  detectDelimiter,
  excelSerialToIso,
  parseCsvText,
  parseFile,
  parseJsonText,
  readXlsx,
  toCsv,
  writeXlsx,
  gridToSheet,
} from '@/lib/tabular';

const fixture = () => {
  const buf = readFileSync(resolve(__dirname, '../fixtures/sample.xlsx'));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
};

describe('CSV', () => {
  it('parses quotes, embedded newlines, doubled quotes and a BOM', () => {
    const rows = parseCsvText('﻿a,b\r\n"x, y","say ""hi"""\r\n"multi\nline",z\r\n');
    expect(rows).toEqual([['a', 'b'], ['x, y', 'say "hi"'], ['multi\nline', 'z']]);
  });
  it('detects semicolon and tab delimiters', () => {
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';');
    expect(detectDelimiter('a\tb\tc\n1\t2\t3')).toBe('\t');
  });
  it('rejects an unterminated quote', () => {
    expect(() => parseCsvText('a,b\n"oops,1')).toThrow(/quote/);
  });
  it('round trips through toCsv and neutralises formulas', () => {
    const csv = toCsv(['a', 'b'], [{ a: '=1+1', b: 'x,y' }, { a: '+1 555', b: '' }]);
    expect(csv).toContain("'=1+1");
    expect(csv).toContain('+1 555');
    const sheet = gridToSheet('t', parseCsvText(csv));
    expect(sheet.rows[0].a).toBe('=1+1');
    expect(sheet.rows[0].b).toBe('x,y');
  });
  it('renames duplicate and blank headers and drops empty rows', () => {
    const sheet = gridToSheet('t', [['a', 'a', ''], ['1', '2', '3'], ['', '', ''], ['4', '5', '6']]);
    expect(sheet.columns).toEqual(['a', 'a (2)', 'Column 3']);
    expect(sheet.rows).toHaveLength(2);
  });
});

describe('XLSX', () => {
  it('reads an Excel written workbook: sheets, dates, unicode, multi-line cells', async () => {
    const sheets = await readXlsx(fixture());
    expect(sheets.map((s) => s.name)).toEqual(['Tickets', 'Other']);
    const t = sheets[0];
    expect(t.columns).toEqual(['Ticket ID', 'Subject', 'Created', 'Priority', 'Notes']);
    expect(t.rows[0]['Subject']).toBe('VPN drops, hourly');
    expect(String(t.rows[0]['Created'])).toMatch(/^2024-03-05T\d\d:/);
    expect(t.rows[0]['Notes']).toBe('line1\nline2');
    expect(t.rows[1]['Subject']).toBe('Printer "jam"');
    expect(t.rows[2]['Subject']).toBe('Ünïcode ✓');
    expect(t.rows[2]['Created']).toBe('45000'); // a number without a date format stays a number
    expect(sheets[1].rows[0]['Name']).toBe('Second sheet');
  });

  it('round trips through writeXlsx', async () => {
    const bytes = writeXlsx([
      { name: 'People', columns: ['Name', 'Note'], rows: [{ Name: 'Zoë <b>', Note: 'a & b' }, { Name: '=cmd', Note: '' }] },
    ]);
    const sheets = await readXlsx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(sheets[0].name).toBe('People');
    expect(sheets[0].rows[0]).toEqual({ Name: 'Zoë <b>', Note: 'a & b' });
    expect(sheets[0].rows[1].Name).toBe('=cmd');
  });

  it('parseFile picks the reader from the content, not the extension', async () => {
    const buf = fixture();
    const file = { name: 'export.csv', size: buf.byteLength, arrayBuffer: async () => buf };
    const parsed = await parseFile(file);
    expect(parsed.kind).toBe('xlsx');
  });

  it('refuses legacy xls and garbage', async () => {
    const junk = new TextEncoder().encode('not a zip').buffer as ArrayBuffer;
    await expect(parseFile({ name: 'a.xls', size: 9, arrayBuffer: async () => junk })).rejects.toThrow(/xls/);
    await expect(readXlsx(junk)).rejects.toThrow();
  });

  it('converts serial dates', () => {
    expect(excelSerialToIso(45000)).toBe('2023-03-15');
    expect(excelSerialToIso(45000.5)).toBe('2023-03-15T12:00:00Z');
  });
});

describe('JSON', () => {
  it('flattens nested objects and finds lists inside an object', () => {
    const sheets = parseJsonText(JSON.stringify({ tickets: [{ id: 1, requester: { email: 'a@b.co' }, tags: ['x', 'y'] }] }));
    expect(sheets[0].name).toBe('tickets');
    expect(sheets[0].rows[0]).toEqual({ id: 1, 'requester.email': 'a@b.co', tags: 'x;y' });
  });
  it('rejects non-lists', () => {
    expect(() => parseJsonText('{"a":1}')).toThrow();
    expect(() => parseJsonText('nope')).toThrow(/JSON/);
  });
});
