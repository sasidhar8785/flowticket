import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { buildSnippets, KEY_PLACEHOLDER } from './snippets';

interface Props {
  url: string;
  /** A real key (just created): it is filled in. Without it a placeholder shows. */
  apiKey?: string | null;
  idPrefix?: string;
}

const CodeBlock = ({ code, label }: { code: string; label: string }) => {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false); // clipboard blocked: the text is selectable
    }
  };
  return (
    <div className="space-y-2">
      <pre tabIndex={0} aria-label={label} className="max-h-72 overflow-auto whitespace-pre rounded-xl border bg-muted/50 p-4 font-mono text-xs leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {code}
      </pre>
      <Button type="button" variant="outline" className="min-h-11 gap-2" onClick={copy}>
        {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
        {copied ? 'Copied' : 'Copy'}
      </Button>
      <span className="sr-only" role="status" aria-live="polite">{copied ? 'Copied to the clipboard' : ''}</span>
    </div>
  );
};

/** Copy-paste setup for Claude Code, Claude Desktop, Cursor and VS Code. */
export const McpSnippets = ({ url, apiKey, idPrefix = 'mcp' }: Props) => {
  const snippets = useMemo(() => buildSnippets(url, apiKey), [url, apiKey]);
  const usingPlaceholder = !apiKey;
  return (
    <div className="space-y-3">
      <Tabs defaultValue="claude-code" className="space-y-4">
        <TabsList aria-label="Choose your assistant">
          {snippets.map((s) => (
            <TabsTrigger key={s.id} value={s.id} className="min-h-11">{s.label}</TabsTrigger>
          ))}
        </TabsList>
        {snippets.map((s) => (
          <TabsContent key={s.id} value={s.id} className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Put this in <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{s.where}</code>
            </p>
            <CodeBlock code={s.code} label={`${s.label} setup`} />
            <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
              {s.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </TabsContent>
        ))}
      </Tabs>
      {usingPlaceholder && (
        <p className="text-sm text-muted-foreground" id={`${idPrefix}-placeholder-note`}>
          Replace <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{KEY_PLACEHOLDER}</code> with a key from "Connect an assistant" below. Keys are shown only once.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        Using the claude.ai or ChatGPT web app? Add FlowTicket as a custom connector instead: it signs in with OAuth and needs no key (see "Connect from claude.ai or ChatGPT" above).
      </p>
    </div>
  );
};
