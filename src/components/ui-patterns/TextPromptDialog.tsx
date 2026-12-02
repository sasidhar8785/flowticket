import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from './FormField';
import { focusFirstInvalidSoon } from '@/lib/validation';

export interface TextPromptDialogProps {
  open: boolean;
  title: string;
  description?: string;
  label: string;
  placeholder?: string;
  submitLabel?: string;
  initialValue?: string;
  inputType?: 'text' | 'url' | 'email';
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode'];
  maxLength?: number;
  /** Return a plain-language message when the value is not acceptable. Blank values are always rejected. */
  validate?: (value: string) => string | undefined;
  /** Message for a blank value */
  requiredMessage?: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

/**
 * Replacement for window.prompt(): a named dialog with a visible label, inline validation, Enter to confirm
 * and Escape to cancel.
 */
export function TextPromptDialog({
  open, title, description, label, placeholder, submitLabel = 'Add', initialValue = '', inputType = 'text', inputMode, maxLength = 2048,
  validate, requiredMessage, onSubmit, onCancel,
}: TextPromptDialogProps) {
  const [value, setValue] = React.useState(initialValue);
  const [error, setError] = React.useState<string | undefined>();

  React.useEffect(() => {
    if (open) {
      setValue(initialValue);
      setError(undefined);
    }
  }, [open, initialValue]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    event.stopPropagation(); // the dialog can sit inside another form (the editor does)
    const trimmed = value.trim();
    const problem = trimmed ? validate?.(trimmed) : requiredMessage ?? `Enter ${label.toLowerCase()}.`;
    if (problem) {
      setError(problem);
      focusFirstInvalidSoon(event.currentTarget);
      return;
    }
    onSubmit(trimmed);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onCancel(); }}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} noValidate className="space-y-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className={description ? undefined : 'sr-only'}>{description ?? title}</DialogDescription>
          </DialogHeader>
          <FormField label={label} required error={error}>
            {(f) => (
              <Input
                {...f}
                type={inputType}
                inputMode={inputMode ?? (inputType === 'url' ? 'url' : inputType === 'email' ? 'email' : undefined)}
                autoCapitalize="none"
                spellCheck={false}
                autoComplete="off"
                autoFocus
                maxLength={maxLength}
                placeholder={placeholder}
                value={value}
                onChange={(e) => { setValue(e.target.value); if (error) setError(undefined); }}
              />
            )}
          </FormField>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
            <Button type="submit">{submitLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
