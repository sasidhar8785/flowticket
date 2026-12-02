import { describe, it, expect } from 'vitest';
import { parseHighlights, HL_START, HL_STOP } from '@/components/search/HighlightedText';

describe('parseHighlights', () => {
  it('splits a snippet into plain and matched parts', () => {
    expect(parseHighlights(`The ${HL_START}printer${HL_STOP} is jammed`)).toEqual([
      { text: 'The ', match: false },
      { text: 'printer', match: true },
      { text: ' is jammed', match: false },
    ]);
  });

  it('returns a single plain part when nothing matched', () => {
    expect(parseHighlights('no match here')).toEqual([{ text: 'no match here', match: false }]);
    expect(parseHighlights('')).toEqual([]);
  });

  it('understands MeiliSearch <em> highlighting', () => {
    expect(parseHighlights('a <em>vpn</em> b')).toEqual([
      { text: 'a ', match: false },
      { text: 'vpn', match: true },
      { text: ' b', match: false },
    ]);
  });

  it('drops any other markup instead of rendering it', () => {
    const parts = parseHighlights(`<img src=x onerror=alert(1)>${HL_START}hit${HL_STOP}<script>x</script>`);
    expect(parts.map((p) => p.text).join('')).not.toMatch(/[<>]/);
    expect(parts.find((p) => p.match)?.text).toBe('hit');
  });

  it('tolerates an unclosed marker', () => {
    expect(parseHighlights(`a ${HL_START}b`)).toEqual([{ text: 'a ', match: false }, { text: 'b', match: true }]);
  });
});
