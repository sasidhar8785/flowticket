import { describe, it, expect } from 'vitest';
import { csvCell, toCsv } from '../../shared/csv.js';

describe('shared/csv', () => {
  it('quotes every cell and doubles embedded quotes', () => {
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell(42)).toBe('"42"');
  });

  it('neutralises spreadsheet formulas (CSV injection)', () => {
    for (const evil of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tx', '\rx']) {
      expect(csvCell(evil).startsWith(`"'`)).toBe(true);
    }
    expect(csvCell('safe = text')).toBe('"safe = text"');
  });

  it('writes dates as ISO 8601, not the locale Date#toString()', () => {
    expect(csvCell(new Date('2026-01-02T03:04:05.000Z'))).toBe('"2026-01-02T03:04:05.000Z"');
  });

  it('builds header + rows', () => {
    expect(toCsv(['a', 'b'], [[1, 'x'], [2, '=y']])).toBe('a,b\n"1","x"\n"2","\'=y"');
  });
});
