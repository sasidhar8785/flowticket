import React, { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Check, Copy } from 'lucide-react';

interface Props {
  open: boolean;
  title: string;
  description: string;
  secret: string;
  onClose: () => void;
  children?: React.ReactNode;
}

/** Shows a secret exactly once (new API key, webhook signing secret) with a copy button. */
export const SecretRevealDialog: React.FC<Props> = ({ open, title, description, secret, onClose, children }) => {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false); // clipboard unavailable: the value is selectable below
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { setCopied(false); onClose(); } }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 select-all break-all rounded-md border bg-muted px-3 py-2 font-mono text-sm" data-testid="revealed-secret">
              {secret}
            </code>
            <Button type="button" variant="outline" className="min-h-[44px] shrink-0" onClick={copy}>
              {copied ? <Check className="mr-2 h-4 w-4" aria-hidden="true" /> : <Copy className="mr-2 h-4 w-4" aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <p className="text-sm font-medium text-destructive">You won't be able to see this again. Store it somewhere safe now.</p>
          {children}
        </div>
        <DialogFooter>
          <Button className="min-h-[44px]" onClick={() => { setCopied(false); onClose(); }}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default SecretRevealDialog;
