import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface CopyFieldProps {
  id: string;
  label: string;
  value: string;
  hint?: string;
  mono?: boolean;
}

/** Read-only value with a copy button; announces the copy to screen readers. */
const CopyField = ({ id, label, value, hint, mono = true }: CopyFieldProps) => {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number>();

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: select the text so the user can copy it manually.
      (document.getElementById(id) as HTMLInputElement | null)?.select();
    }
  };

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input id={id} readOnly value={value} onFocus={(e) => e.currentTarget.select()} className={`h-11 ${mono ? 'font-mono text-sm' : ''}`} />
        <Button type="button" variant="outline" className="h-11 shrink-0 gap-2" onClick={copy} aria-label={`Copy ${label}`} disabled={!value}>
          {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </Button>
      </div>
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
      <span className="sr-only" role="status" aria-live="polite">
        {copied ? `${label} copied to the clipboard` : ''}
      </span>
    </div>
  );
};

export default CopyField;
