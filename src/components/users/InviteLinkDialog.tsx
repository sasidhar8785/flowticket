import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface InviteLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** Why the link is shown, e.g. "Email isn't set up — copy this link and send it yourself." */
  notice: string;
  link: string;
  /** Who the link is for (shown as context). */
  recipient?: string;
}

/** Shows a one-time link for the admin to copy, with a clearly confirmed copy button. */
export const InviteLinkDialog = ({ open, onOpenChange, title, notice, link, recipient }: InviteLinkDialogProps) => {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setCopied(false);
      setCopyFailed(false);
    }
  }, [open, link]);

  const copy = async () => {
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      // Clipboard API unavailable (insecure context / permissions): select the text so Cmd/Ctrl+C works.
      inputRef.current?.select();
      setCopyFailed(true);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{notice}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2 py-2">
          <Label htmlFor="invite-link">{recipient ? `Link for ${recipient}` : "Link"}</Label>
          <div className="flex gap-2">
            <Input id="invite-link" ref={inputRef} readOnly value={link} className="h-11 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
            <Button type="button" className="h-11 min-w-[110px]" onClick={copy}>
              {copied ? <Check className="mr-2 h-4 w-4" aria-hidden="true" /> : <Copy className="mr-2 h-4 w-4" aria-hidden="true" />}
              {copied ? "Copied" : "Copy link"}
            </Button>
          </div>
          <p role="status" aria-live="polite" className="min-h-[1.25rem] text-sm text-muted-foreground">
            {copied && "Link copied to your clipboard."}
            {copyFailed && "Couldn't copy automatically. The link is selected, press Cmd/Ctrl+C."}
          </p>
          <p className="text-sm text-muted-foreground">Anyone with this link can use it once. It stops working when it expires or is replaced.</p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" className="h-11" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default InviteLinkDialog;
