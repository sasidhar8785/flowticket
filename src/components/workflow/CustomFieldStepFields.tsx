import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TicketCustomFieldInput } from '@/components/customFields/TicketCustomFieldInput';
import { customFieldsService } from '@/services/CustomFieldsService';
import type { TicketField } from '@/lib/customFieldValues';
import { controlValueToSetting, findCustomField, knownCustomFields, rememberCustomFields, settingToControlValue } from '@/lib/workflowCustomFields';

/** The tenant's custom fields, loaded once and shared by every "Update custom field" step on the page. */
let inflight: Promise<TicketField[]> | null = null;
const loadFields = (force = false): Promise<TicketField[]> => {
  if (!inflight || force) {
    inflight = customFieldsService.getAllCustomFields().then((fields) => {
      rememberCustomFields(fields);
      return fields;
    }).catch((error) => {
      inflight = null;
      throw error;
    });
  }
  return inflight;
};

export function useTenantCustomFields() {
  const [fields, setFields] = useState<TicketField[] | null>(knownCustomFields());
  const [failed, setFailed] = useState(false);
  const load = useCallback((force = false) => {
    setFailed(false);
    loadFields(force).then(setFields).catch(() => setFailed(true));
  }, []);
  useEffect(() => { load(); }, [load]);
  return { fields, failed, retry: () => load(true) };
}

interface Props {
  idPrefix: string;
  /** name (or id) of the chosen custom field, as saved in the step */
  fieldKey: unknown;
  /** the value as saved in the step */
  value: unknown;
  onFieldChange: (key: string) => void;
  onValueChange: (value: unknown) => void;
  fieldError?: string;
  valueError?: string;
  /** which of the two controls to show (the settings form renders them as two separate rows) */
  part?: 'both' | 'field' | 'value';
}

/**
 * The two settings of the "Update custom field" step: a dropdown of the organization's custom fields, then a control that
 * matches the chosen field (a dropdown of its options, a date picker, a Yes/No box, a number box ...), so only values the
 * ticket form would accept can be entered. Free text is only possible for text-like fields.
 */
export const CustomFieldStepFields: React.FC<Props> = ({ idPrefix, fieldKey, value, onFieldChange, onValueChange, fieldError, valueError, part = 'both' }) => {
  const { fields, failed, retry } = useTenantCustomFields();
  const key = String(fieldKey ?? '').trim();
  const field = fields ? findCustomField(fields, key) : undefined;
  const unknown = Boolean(fields && key && !field);
  const fieldId = `${idPrefix}-field`;

  // Another field was chosen: what was entered for the old one is cleared (it may not fit the new one). Done after the render
  // so it never races with the update that changed the field.
  const previousFieldId = useRef<string | undefined>(field?.id);
  useEffect(() => {
    if (part === 'field') return;
    if (previousFieldId.current && field && previousFieldId.current !== field.id) onValueChange(field.field_type === 'boolean' ? 'false' : '');
    previousFieldId.current = field?.id;
  });

  const picker = (
    <div className="space-y-1.5">
      <Label htmlFor={fieldId}>Custom field <span className="text-destructive" aria-hidden="true">*</span></Label>
      <Select value={key || undefined} onValueChange={onFieldChange} disabled={!fields && !failed}>
        <SelectTrigger id={fieldId} className="h-11" aria-invalid={Boolean(fieldError) || unknown || undefined} aria-describedby={fieldError ? `${fieldId}-error` : undefined}>
          <SelectValue placeholder={!fields && !failed ? 'Loading your custom fields…' : 'Choose a custom field'} />
        </SelectTrigger>
        <SelectContent>
          {(fields || []).map((f) => (
            <SelectItem key={f.id} value={f.name} className="min-h-11">
              {f.name}{f.category ? ` (${f.category})` : ''}
            </SelectItem>
          ))}
          {unknown && <SelectItem value={key} className="min-h-11 text-muted-foreground">{key} (not found)</SelectItem>}
        </SelectContent>
      </Select>
      {failed && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          Your custom fields could not be loaded.
          <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={retry}>Try again</Button>
        </p>
      )}
      {fields && fields.length === 0 && <p className="text-sm text-muted-foreground">No custom fields have been set up yet. Add them under Settings, then come back.</p>}
      {fieldError && <p id={`${fieldId}-error`} role="alert" className="text-sm text-destructive">{fieldError}</p>}
    </div>
  );

  const valueRow = (
    <div className="space-y-1.5">
      <Label htmlFor={`${idPrefix}-value`}>New value <span className="text-destructive" aria-hidden="true">*</span></Label>
      {field ? (
        <TicketCustomFieldInput
          bare
          field={{ ...field, is_required: false }}
          idPrefix={`${idPrefix}-value-ctl`}
          value={settingToControlValue(field, value)}
          error={valueError}
          onChange={(v) => onValueChange(controlValueToSetting(field, v))}
        />
      ) : (
        <>
          <input
            id={`${idPrefix}-value`}
            className="flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
            value={typeof value === 'string' ? value : ''}
            disabled={!key || unknown}
            placeholder={key && !unknown ? '' : 'Choose a custom field first'}
            onChange={(e) => onValueChange(e.target.value)}
            aria-invalid={Boolean(valueError) || undefined}
          />
          {valueError && <p role="alert" className="text-sm text-destructive">{valueError}</p>}
        </>
      )}
    </div>
  );

  if (part === 'field') return picker;
  if (part === 'value') return valueRow;
  return <div className="space-y-4">{picker}{valueRow}</div>;
};

/**
 * The value of a workflow CONDITION on a custom field. For dropdown and yes/no fields compared with "is" / "is not", people
 * choose from the options by the label they know; the condition stores (and compares) the stored value, not the label.
 * Anything else (numbers, text, "contains", ranges ...) stays a plain box.
 */
export const CustomFieldConditionValue: React.FC<{ idPrefix: string; fieldKey: unknown; operator: string; value: unknown; onChange: (v: string) => void }> = ({ idPrefix, fieldKey, operator, value, onChange }) => {
  const { fields } = useTenantCustomFields();
  const field = fields ? findCustomField(fields, fieldKey) : undefined;
  const typed = field && ['equals', 'not_equals'].includes(operator) && (field.field_type === 'select' || field.field_type === 'boolean');
  if (!field || !typed) {
    return (
      <input
        id={`${idPrefix}-value`}
        className="flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
        value={typeof value === 'string' || typeof value === 'number' ? String(value) : ''}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  return (
    <TicketCustomFieldInput
      bare
      field={{ ...field, is_required: false }}
      idPrefix={`${idPrefix}-cond`}
      value={settingToControlValue(field, value)}
      onChange={(v) => onChange(String(controlValueToSetting(field, v) ?? ''))}
    />
  );
};

export default CustomFieldStepFields;
