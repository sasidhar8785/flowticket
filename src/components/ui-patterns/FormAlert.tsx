import * as React from 'react';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface FormAlertProps {
  /** The message. When empty nothing is rendered, so it can be bound straight to state. */
  message?: string | null;
  /** error (default) or success */
  tone?: 'error' | 'success';
  /** Optional action, e.g. "Try again" after a connection problem */
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}

/**
 * Form-level feedback shown next to the form (top of the form, above the buttons), never only in a toast.
 * role="alert" makes screen readers announce it when it appears. Server and network errors go here, the
 * user's input stays in the fields.
 */
export function FormAlert({ message, tone = 'error', actionLabel, onAction, className }: FormAlertProps) {
  if (!message) return null;
  const Icon = tone === 'error' ? AlertCircle : CheckCircle2;
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-3 rounded-lg border p-3 text-sm',
        tone === 'error'
          ? 'border-destructive/40 bg-destructive/5 text-destructive'
          : 'border-green-600/40 bg-green-600/5 text-green-700 dark:text-green-400',
        className,
      )}
    >
      <Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <p className="min-w-0 flex-1 break-words">{message}</p>
      {actionLabel && onAction && (
        <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={onAction}>
          {actionLabel}
        </Button>
      )}
    </div>
  );
}
