import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import apiClient from '@/lib/api-client';
import { decodeSanitized, NO_LONGER_IN_LIST, type TicketField } from '@/lib/customFieldValues';

interface Props {
  field: TicketField;
  value: unknown;
  onChange: (value: unknown) => void;
  error?: string;
  disabled?: boolean;
  /** id prefix so the same field can appear twice on a page without clashing ids */
  idPrefix?: string;
  /** Only the control (no name, badges or help text): the surrounding form already names the field. */
  bare?: boolean;
}

const NONE = '__none__';

/** Options of a dropdown that is filled from a data source (everyone who fills the ticket form may read them). */
function useSourceOptions(field: TicketField, current: string[]) {
  // the value(s) already chosen are always asked for, so their label shows even when they are beyond the first page of a long list
  const include = useRef(current).current;
  const [options, setOptions] = useState<Array<{ value: string; label: string }> | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const sourceBacked = Boolean(field.data_source_id);

  const load = useCallback(async () => {
    if (!sourceBacked) return;
    setLoading(true);
    setFailed(false);
    try {
      const response = await apiClient.fetchRaw(`/api/custom-fields/dynamic/${encodeURIComponent(field.id)}/data?limit=500${include.map((v) => `&include=${encodeURIComponent(v)}`).join('')}`);
      if (!response.ok) throw new Error('not loaded');
      const body = await response.json();
      setOptions((Array.isArray(body?.data) ? body.data : []).map((i: { value: unknown; label?: unknown }) => ({ value: String(i.value), label: String(i.label ?? i.value) })));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [sourceBacked, field.id, include]);

  useEffect(() => {
    load();
  }, [load]);

  return { options: sourceBacked ? options ?? [] : field.options.map((o) => ({ value: o, label: o })), loading, failed, retry: load, sourceBacked };
}

/**
 * One custom field of a ticket as a form control: label, help text, the control for the field type and an inline
 * error. Text-like controls avoid the browser's own validation bubbles (type=email/number) so people always see the same
 * plain-language message next to the field.
 */
export const TicketCustomFieldInput: React.FC<Props> = ({ field, value, onChange, error, disabled, idPrefix = 'cf', bare = false }) => {
  const id = `${idPrefix}-${field.id}`;
  const helpId = field.description ? `${id}-help` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [helpId, errorId].filter(Boolean).join(' ') || undefined;
  const { options, loading, failed, retry, sourceBacked } = useSourceOptions(field, Array.isArray(value) ? value.map(String) : typeof value === 'string' && value ? [value] : []);
  const str = typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
  const invalid = Boolean(error);
  const controlProps = { id, disabled, 'aria-invalid': invalid || undefined, 'aria-describedby': describedBy, 'data-field-id': field.id } as const;

  // Values that left the list stay as they are (nothing is blanked silently); say so gently, unless the list could not be read
  const chosen = Array.isArray(value) ? value.map(String) : str ? [str] : [];
  const gone = (field.field_type === 'select' || field.field_type === 'multiselect') && !loading && !failed
    ? chosen.filter((c) => !options.some((o) => o.value === c))
    : [];

  let control: React.ReactNode;
  switch (field.field_type) {
    case 'textarea':
      control = <Textarea {...controlProps} value={str} rows={4} className="min-h-[7rem] bg-card" onChange={(e) => onChange(e.target.value)} />;
      break;
    case 'number':
      control = <Input {...controlProps} type="text" inputMode="decimal" autoComplete="off" value={str} className="h-11 bg-card" onChange={(e) => onChange(e.target.value)} />;
      break;
    case 'email':
      control = <Input {...controlProps} type="text" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="name@example.com" value={str} className="h-11 bg-card" onChange={(e) => onChange(e.target.value)} />;
      break;
    case 'url':
      control = <Input {...controlProps} type="text" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="https://" value={str} className="h-11 bg-card" onChange={(e) => onChange(e.target.value)} />;
      break;
    case 'date':
      control = <Input {...controlProps} type="date" value={str} className="h-11 bg-card" onChange={(e) => onChange(e.target.value)} />;
      break;
    case 'datetime':
      control = <Input {...controlProps} type="datetime-local" value={str} className="h-11 bg-card" onChange={(e) => onChange(e.target.value)} />;
      break;
    case 'select': {
      const list = options.some((o) => o.value === str) || !str ? options : [{ value: str, label: str }, ...options];
      control = (
        <Select value={str} onValueChange={(v) => onChange(v === NONE ? '' : v)} disabled={disabled || (sourceBacked && loading)}>
          <SelectTrigger {...controlProps} id={id} className="h-11 bg-card">
            <SelectValue placeholder={sourceBacked && loading ? 'Loading the list…' : 'Choose an option'} />
          </SelectTrigger>
          <SelectContent>
            {!field.is_required && str && <SelectItem value={NONE} className="min-h-11 text-muted-foreground">No selection</SelectItem>}
            {list.map((option) => (
              <SelectItem key={option.value} value={option.value} className="min-h-11">
                {decodeSanitized(option.label)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
      break;
    }
    case 'multiselect': {
      const selected = Array.isArray(value) ? value.map(String) : [];
      const list = [...options, ...selected.filter((s) => !options.some((o) => o.value === s)).map((s) => ({ value: s, label: s }))];
      control = (
        <div role="group" aria-labelledby={`${id}-label`} aria-describedby={describedBy} data-field-id={field.id} className="rounded-md border border-input bg-card">
          {loading && <p className="flex items-center gap-2 p-3 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Loading the list…</p>}
          {list.map(({ value: option, label }) => {
            const optionId = `${id}-${option}`;
            const checked = selected.includes(option);
            return (
              <label key={option} htmlFor={optionId} className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                <Checkbox
                  id={optionId}
                  checked={checked}
                  disabled={disabled}
                  onCheckedChange={(c) => { const next = c === true ? [...selected, option] : selected.filter((x) => x !== option); onChange(list.map((o) => o.value).filter((o) => next.includes(o))); }}
                />
                <span className="min-w-0 break-words">{decodeSanitized(label)}</span>
              </label>
            );
          })}
          {!loading && list.length === 0 && <p className="p-3 text-sm text-muted-foreground">No options have been set up for this field.</p>}
        </div>
      );
      break;
    }
    case 'boolean':
      control = (
        <label htmlFor={id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-input bg-card px-3 py-2 text-sm">
          <Checkbox id={id} checked={value === true} disabled={disabled} aria-invalid={invalid || undefined} aria-describedby={describedBy} data-field-id={field.id} onCheckedChange={(c) => onChange(c === true)} />
          <span>Yes</span>
        </label>
      );
      break;
    default:
      control = <Input {...controlProps} type="text" value={str} className="h-11 bg-card" onChange={(e) => onChange(e.target.value)} />;
  }

  const goneHint = gone.length > 0 && (
    <p className="text-sm text-muted-foreground" data-testid="value-not-in-list">
      {gone.map((g) => `"${decodeSanitized(g)}"`).join(', ')} {gone.length === 1 ? 'is' : 'are'} {NO_LONGER_IN_LIST.toLowerCase()}. {gone.length === 1 ? 'It stays' : 'They stay'} as saved until you choose something else.
    </p>
  );

  if (bare) {
    return (
      <div className="space-y-2" data-testid={`custom-field-${field.name}`}>
        {control}
        {goneHint}
        {sourceBacked && failed && (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            The list could not be loaded.
            <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={retry}>Try again</Button>
          </p>
        )}
        {error && (
          <p id={errorId} role="alert" className="flex items-start gap-2 text-sm text-destructive">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="break-words">{error}</span>
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2" data-testid={`custom-field-${field.name}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={field.field_type === 'multiselect' ? undefined : id} id={`${id}-label`} className="break-words text-sm font-medium text-foreground">
          {decodeSanitized(field.name)}
        </Label>
        {field.is_required ? (
          <Badge variant="outline" className="border-destructive/40 bg-destructive/10 text-xs text-destructive">Required</Badge>
        ) : (
          <span className="text-xs text-muted-foreground">Optional</span>
        )}
        {field.staff_only && <Badge variant="secondary" className="text-xs">Staff only</Badge>}
      </div>
      {field.description && (
        <p id={helpId} className="break-words text-sm text-muted-foreground">
          {decodeSanitized(field.description)}
        </p>
      )}
      {control}
      {goneHint}
      {sourceBacked && failed && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          The list could not be loaded.
          <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={retry}>Try again</Button>
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="flex items-start gap-2 text-sm text-destructive">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="break-words">{error}</span>
        </p>
      )}
    </div>
  );
};

export default TicketCustomFieldInput;
