import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { Example } from './intakeExamples';

/** One code sample with a Copy button that tells screen readers what happened. */
export const CodeSnippet = ({ code, label }: { code: string; label: string }) => {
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
      // Clipboard blocked: the text is on screen and selectable.
    }
  };

  return (
    <div className="relative">
      <pre
        tabIndex={0}
        aria-label={label}
        className="max-w-full overflow-x-auto rounded-lg border bg-muted/50 p-4 pr-24 font-mono text-[0.8125rem] leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {code}
      </pre>
      <Button type="button" variant="outline" className="absolute right-2 top-2 h-11 gap-2 bg-background" onClick={copy} aria-label={`Copy ${label}`}>
        {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
        <span>{copied ? 'Copied' : 'Copy'}</span>
      </Button>
      <span className="sr-only" role="status" aria-live="polite">{copied ? `${label} copied to the clipboard` : ''}</span>
    </div>
  );
};

/** Examples in several languages (or several variants) as tabs; a single example is shown without tabs. */
const CodeExamples = ({ examples, name }: { examples: Example[]; name: string }) => {
  if (examples.length === 1) return <CodeSnippet code={examples[0].code} label={`${name}: ${examples[0].label}`} />;
  return (
    <Tabs defaultValue={examples[0].label}>
      <TabsList className="h-auto max-w-full flex-wrap justify-start">
        {examples.map((e) => (
          <TabsTrigger key={e.label} value={e.label} className="min-h-11">{e.label}</TabsTrigger>
        ))}
      </TabsList>
      {examples.map((e) => (
        <TabsContent key={e.label} value={e.label} className="pt-2">
          <CodeSnippet code={e.code} label={`${name}: ${e.label}`} />
        </TabsContent>
      ))}
    </Tabs>
  );
};

export default CodeExamples;
