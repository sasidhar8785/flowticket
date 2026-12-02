import React from 'react';

// Search matches arrive wrapped in these markers (see backend-ex/microservices/search-service/fts.js).
export const HL_START = '⟦';
export const HL_STOP = '⟧';

/**
 * Split a snippet into plain and highlighted parts. Also understands MeiliSearch's <em>…</em> highlighting; any other
 * markup is dropped so a snippet can never inject HTML.
 */
export function parseHighlights(text: string): Array<{ text: string; match: boolean }> {
  const normalised = String(text ?? '')
    .replace(/<em>/gi, HL_START)
    .replace(/<\/em>/gi, HL_STOP)
    .replace(/<[^>]*>/g, ' ');
  const parts: Array<{ text: string; match: boolean }> = [];
  let match = false;
  let buffer = '';
  for (const ch of normalised) {
    if (ch === HL_START || ch === HL_STOP) {
      if (buffer) parts.push({ text: buffer, match });
      buffer = '';
      match = ch === HL_START;
    } else {
      buffer += ch;
    }
  }
  if (buffer) parts.push({ text: buffer, match });
  return parts;
}

/** Renders a search snippet with the matches marked (theme-aware, no innerHTML). */
export const HighlightedText: React.FC<{ text: string; className?: string }> = ({ text, className }) => (
  <span className={className}>
    {parseHighlights(text).map((part, i) =>
      part.match ? (
        <mark key={i} className="rounded-sm bg-primary/15 px-0.5 font-medium text-foreground">{part.text}</mark>
      ) : (
        <React.Fragment key={i}>{part.text}</React.Fragment>
      )
    )}
  </span>
);

export default HighlightedText;
