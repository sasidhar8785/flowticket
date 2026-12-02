import { describe, it, expect } from 'vitest';
import { sanitizeValue, restoreHarmlessAngles } from '../../shared/input-sanitizer.js';

describe('sanitizeValue', () => {
  it('keeps ordinary text with arrows and comparisons readable', () => {
    expect(sanitizeValue('Login -> redirect loop')).toBe('Login -> redirect loop');
    expect(sanitizeValue('CPU < 90 and RAM > 8GB')).toBe('CPU < 90 and RAM > 8GB');
    expect(sanitizeValue('5 > 3 && 2 < 3')).toBe('5 > 3 && 2 < 3');
    expect(sanitizeValue('temp<90')).toBe('temp<90');
  });

  it('never lets anything that could open a tag through unescaped', () => {
    const out = sanitizeValue('<script>alert(1)</script>');
    expect(out).not.toMatch(/<script/i);
    expect(out).not.toMatch(/<\/script/i);
    expect(sanitizeValue('<img src=x onerror=alert(1)>')).not.toMatch(/onerror/i);
    expect(sanitizeValue('a<b')).toBe('a&lt;b');
    expect(sanitizeValue('<iframe src=javascript:alert(1)>')).not.toMatch(/<iframe/i);
  });

  it('still allows the harmless formatting tags the editor produces', () => {
    expect(sanitizeValue('x <b>bold</b> y')).toBe('x <b>bold</b> y');
  });

  it('leaves credentials byte for byte and walks nested values', () => {
    expect(sanitizeValue({ password: 'a<b>&"c', nested: [{ title: 'x -> y' }] })).toEqual({ password: 'a<b>&"c', nested: [{ title: 'x -> y' }] });
  });

  it('restoreHarmlessAngles only touches the safe cases', () => {
    expect(restoreHarmlessAngles('&lt;3 &gt; &lt; x &lt;a &lt;/a &lt;!x &lt;?x')).toBe('<3 > < x &lt;a &lt;/a &lt;!x &lt;?x');
  });
});
