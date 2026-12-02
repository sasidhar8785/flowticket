import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { apiClient } from '@/lib/api-client';
import { toast } from '@/hooks/use-toast';

interface NewNotificationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const AUDIENCES = [
  { value: 'everyone', label: 'Everyone' },
  { value: 'staff', label: 'Agents and admins' },
  { value: 'admins', label: 'Admins only' },
];
const PRIORITIES = [
  { value: '1', label: 'Low' },
  { value: '2', label: 'Normal' },
  { value: '3', label: 'High' },
];

/** Admin broadcast: sends an in-app notification to the people of the organization (POST /api/admin/notifications/broadcast). */
export const NewNotificationDialog = ({ open, onOpenChange }: NewNotificationDialogProps) => {
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [audience, setAudience] = useState('everyone');
  const [priority, setPriority] = useState('2');
  const [errors, setErrors] = useState<{ title?: string; message?: string; form?: string }>({});
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (open) {
      setTitle('');
      setMessage('');
      setAudience('everyone');
      setPriority('2');
      setErrors({});
    }
  }, [open]);

  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    const next: typeof errors = {};
    if (!title.trim()) next.title = 'Enter a title.';
    if (!message.trim()) next.message = 'Enter a message.';
    setErrors(next);
    if (Object.keys(next).length) return;

    setSending(true);
    try {
      const result = await apiClient.post<{ recipients?: number }>('/api/admin/notifications/broadcast', {
        title: title.trim(),
        message: message.trim(),
        audience,
        priority: Number(priority),
      });
      const count = result?.recipients ?? 0;
      toast({
        title: 'Notification sent',
        description: `${count} ${count === 1 ? 'person' : 'people'} will see it in their notifications.`,
      });
      onOpenChange(false);
    } catch (error) {
      setErrors({ form: error instanceof Error && error.message ? error.message : "We couldn't send the notification. Try again." });
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !sending && onOpenChange(next)}>
      <DialogContent className="max-w-lg">
        <form onSubmit={send} noValidate className="space-y-4">
          <DialogHeader>
            <DialogTitle>New notification</DialogTitle>
            <DialogDescription>Send an announcement to the notification panel of your colleagues.</DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <Label htmlFor="broadcast-title">Title</Label>
            <Input
              id="broadcast-title"
              className="h-11"
              value={title}
              maxLength={150}
              aria-invalid={!!errors.title}
              aria-describedby={errors.title ? 'broadcast-title-error' : undefined}
              onChange={(e) => setTitle(e.target.value)}
            />
            {errors.title && <p id="broadcast-title-error" className="text-sm text-destructive">{errors.title}</p>}
          </div>

          <div className="space-y-2">
            <Label htmlFor="broadcast-message">Message</Label>
            <Textarea
              id="broadcast-message"
              rows={4}
              value={message}
              maxLength={2000}
              aria-invalid={!!errors.message}
              aria-describedby={errors.message ? 'broadcast-message-error' : undefined}
              onChange={(e) => setMessage(e.target.value)}
            />
            {errors.message && <p id="broadcast-message-error" className="text-sm text-destructive">{errors.message}</p>}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="broadcast-audience">Send to</Label>
              <Select value={audience} onValueChange={setAudience}>
                <SelectTrigger id="broadcast-audience" className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {AUDIENCES.map((a) => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="broadcast-priority">Priority</Label>
              <Select value={priority} onValueChange={setPriority}>
                <SelectTrigger id="broadcast-priority" className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PRIORITIES.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          {errors.form && <p role="alert" className="text-sm text-destructive">{errors.form}</p>}

          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => onOpenChange(false)} disabled={sending}>Cancel</Button>
            <Button type="submit" className="min-h-[44px]" disabled={sending}>
              {sending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />}
              Send notification
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default NewNotificationDialog;
