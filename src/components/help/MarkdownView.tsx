import React from 'react';
import { Link } from 'react-router';

/**
 * Small, dependency-free markdown renderer for the in-app documentation.
 * It builds React elements (never raw HTML), so document content cannot inject markup or scripts.
 * Supports headings, paragraphs, bullet / numbered lists, fenced code, tables, block quotes, rules,
 * bold, italic, inline code and links.
 */

export const slugifyHeading = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-');

const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]|\u{FE0F}|\u{200D}/gu;
const clean = (text: string) => text.replace(EMOJI, '').replace(/ {2,}/g, ' ');

export interface MarkdownViewProps {
  source: string;
  /** Resolves a relative link to another document (returns an in-app path) or null when unknown. */
  resolveDocLink?: (href: string) => string | null;
}

type InlineCtx = Pick<MarkdownViewProps, 'resolveDocLink'>;

const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(\[[^\]]+\]\([^)\s]+\))|(\*[^*\s][^*]*\*)/g;

function renderInline(text: string, ctx: InlineCtx, keyPrefix: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(text.slice(last, idx));
    const token = m[0];
    const key = `${keyPrefix}-${n++}`;
    if (m[1]) {
      out.push(<code key={key} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.85em]">{token.slice(1, -1)}</code>);
    } else if (m[2] || m[3]) {
      out.push(<strong key={key}>{renderInline(token.slice(2, -2), ctx, key)}</strong>);
    } else if (m[4]) {
      const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token)!;
      const label = renderInline(lm[1], ctx, key);
      const href = lm[2];
      if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
        out.push(<a key={key} href={href} target="_blank" rel="noopener noreferrer" className="text-primary underline-offset-4 hover:underline">{label}</a>);
      } else if (href.startsWith('#')) {
        out.push(<a key={key} href={href} className="text-primary underline-offset-4 hover:underline">{label}</a>);
      } else {
        const target = ctx.resolveDocLink?.(href) ?? null;
        out.push(target
          ? <Link key={key} to={target} className="text-primary underline-offset-4 hover:underline">{label}</Link>
          : <span key={key}>{label}</span>);
      }
    } else if (m[5]) {
      out.push(<em key={key}>{renderInline(token.slice(1, -1), ctx, key)}</em>);
    }
    last = idx + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isTableRule = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const splitRow = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

export const MarkdownView: React.FC<MarkdownViewProps> = ({ source, resolveDocLink }) => {
  const ctx: InlineCtx = { resolveDocLink };
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let k = 0;
  const key = () => `b${k++}`;
  const startsBlock = (l: string) =>
    /^\s*```/.test(l) || /^#{1,6}\s/.test(l) || /^\s*([-*+]|\d+\.)\s+/.test(l) || /^\s*>/.test(l) || /^\s*(---+|\*\*\*+)\s*$/.test(l) || isTableRow(l);

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }

    const fence = /^\s*```(\w*)/.exec(line);
    if (fence) {
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) { code.push(lines[i]); i += 1; }
      i += 1;
      blocks.push(
        <pre key={key()} className="overflow-x-auto rounded-lg border bg-muted/60 p-4 text-[13px] leading-relaxed">
          <code className="font-mono">{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      const level = h[1].length;
      const text = clean(h[2]).replace(/[`*_]/g, '').trim();
      const id = slugifyHeading(text);
      const hk = key();
      const content = renderInline(clean(h[2]), ctx, hk);
      if (level === 1) blocks.push(<h1 key={hk} id={id} className="mb-4 scroll-mt-24 text-3xl font-semibold tracking-tight">{content}</h1>);
      else if (level === 2) blocks.push(<h2 key={hk} id={id} className="mb-3 mt-10 scroll-mt-24 border-b pb-2 text-xl font-semibold tracking-tight">{content}</h2>);
      else if (level === 3) blocks.push(<h3 key={hk} id={id} className="mb-2 mt-6 scroll-mt-24 text-lg font-semibold">{content}</h3>);
      else blocks.push(<h4 key={hk} id={id} className="mb-2 mt-5 scroll-mt-24 text-base font-semibold">{content}</h4>);
      i += 1;
      continue;
    }

    if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) { blocks.push(<hr key={key()} className="my-6 border-border" />); i += 1; continue; }

    if (isTableRow(line) && i + 1 < lines.length && isTableRule(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && isTableRow(lines[i])) { rows.push(splitRow(lines[i])); i += 1; }
      const tk = key();
      blocks.push(
        <div key={tk} className="my-4 overflow-x-auto rounded-lg border">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted/60">
              <tr>{head.map((c, ci) => <th key={ci} className="px-3 py-2 font-medium">{renderInline(clean(c), ctx, `${tk}h${ci}`)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri} className="border-t">
                  {r.map((c, ci) => <td key={ci} className="px-3 py-2 align-top">{renderInline(clean(c), ctx, `${tk}r${ri}c${ci}`)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) { quote.push(lines[i].replace(/^\s*>\s?/, '')); i += 1; }
      const qk = key();
      blocks.push(<blockquote key={qk} className="my-4 border-l-4 border-primary/40 bg-muted/40 py-2 pl-4 pr-3 text-sm text-muted-foreground">{renderInline(clean(quote.join(' ')), ctx, qk)}</blockquote>);
      continue;
    }

    const li = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line);
    if (li) {
      const ordered = /\d+\./.test(li[2]);
      const items: { text: string; indent: number }[] = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(lines[i]);
        if (m) { items.push({ text: m[3], indent: Math.min(2, Math.floor(m[1].length / 2)) }); i += 1; continue; }
        if (lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && items.length) { items[items.length - 1].text += ` ${lines[i].trim()}`; i += 1; continue; }
        break;
      }
      const lk = key();
      const Tag = ordered ? 'ol' : 'ul';
      blocks.push(
        <Tag key={lk} className={`my-3 space-y-1.5 pl-6 ${ordered ? 'list-decimal' : 'list-disc'} marker:text-muted-foreground`}>
          {items.map((it, ii) => (
            <li key={ii} style={it.indent ? { marginLeft: `${it.indent * 1.25}rem` } : undefined} className="leading-relaxed">
              {renderInline(clean(it.text), ctx, `${lk}i${ii}`)}
            </li>
          ))}
        </Tag>,
      );
      continue;
    }

    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i])) { para.push(lines[i].trim()); i += 1; }
    if (!para.length) { para.push(lines[i].trim()); i += 1; }
    const pk = key();
    blocks.push(<p key={pk} className="my-3 leading-relaxed">{renderInline(clean(para.join(' ')), ctx, pk)}</p>);
  }

  return <div className="text-[15px] text-foreground">{blocks}</div>;
};

export default MarkdownView;
