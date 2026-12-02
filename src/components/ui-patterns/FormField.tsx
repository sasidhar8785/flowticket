import * as React from 'react';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

export interface FieldA11yProps {
  id: string;
  'aria-invalid': boolean;
  'aria-required'?: boolean;
  'aria-describedby'?: string;
}

export interface FormFieldProps {
  /** Always-visible label (a placeholder is never a label) */
  label: React.ReactNode;
  /** Stable id for the control; defaults to a generated one */
  id?: string;
  /** Marks the field required: an asterisk after the label and aria-required on the control */
  required?: boolean;
  /** Short help shown under the field, linked to it with aria-describedby */
  hint?: React.ReactNode;
  /** Inline error. Shown in red under the field and linked with aria-describedby + aria-invalid */
  error?: string | null;
  /** Live character counter, shown from 80% of the limit */
  counter?: { value: number; max: number };
  className?: string;
  /** Hide the label visually but keep it for assistive tech (use sparingly, e.g. a search box) */
  labelHidden?: boolean;
  /** Either a render function receiving the a11y props, or one element that receives them via cloneElement */
  children: React.ReactNode | ((props: FieldA11yProps) => React.ReactNode);
}

/**
 * The one pattern for label + control + hint + error. Wire any input through it and the control gets the
 * id, aria-invalid, aria-required and aria-describedby it needs, so keyboard and screen reader users get the
 * same feedback as everyone else.
 *
 *   <FormField label="Email" required error={errors.email} hint="We never share it">
 *     {(field) => <Input {...field} type="email" value={...} onChange={...} />}
 *   </FormField>
 */
export function FormField({ label, id, required, hint, error, counter, className, labelHidden, children }: FormFieldProps) {
  const autoId = React.useId();
  const fieldId = id ?? `field-${autoId.replace(/:/g, '')}`;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;
  const showCounter = !!counter && counter.value >= Math.floor(counter.max * 0.8);
  const counterId = showCounter ? `${fieldId}-counter` : undefined;
  const overLimit = !!counter && counter.value > counter.max;
  const describedBy = [errorId, hintId, counterId].filter(Boolean).join(' ') || undefined;

  const a11y: FieldA11yProps = {
    id: fieldId,
    'aria-invalid': !!error || overLimit,
    ...(required ? { 'aria-required': true } : {}),
    ...(describedBy ? { 'aria-describedby': describedBy } : {}),
  };

  let control: React.ReactNode;
  if (typeof children === 'function') control = children(a11y);
  else if (React.isValidElement(children)) control = React.cloneElement(children as React.ReactElement<any>, { ...a11y, ...(children.props as object) });
  else control = children;

  return (
    <div className={cn('space-y-2', className)}>
      {/* The required asterisk is drawn with CSS: decorative, not part of the label's text for assistive tech */}
      <Label
        htmlFor={fieldId}
        className={cn(required && "after:ml-0.5 after:text-destructive after:content-['*']", labelHidden && 'sr-only')}
      >
        {label}
      </Label>
      {control}
      {hint && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {showCounter && counter && (
        <p
          id={counterId}
          aria-live={overLimit ? 'polite' : 'off'}
          className={cn('text-xs tabular-nums', overLimit ? 'text-destructive' : 'text-muted-foreground')}
        >
          {counter.value.toLocaleString()} / {counter.max.toLocaleString()}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
