import React from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { ActionConfigValues, ActionDefinition } from './actionCatalog';
import { McpWorkflowField } from '@/components/settings/integrations/mcp-client/McpWorkflowFields';
import { CustomFieldStepFields } from './CustomFieldStepFields';

interface ActionConfigFieldsProps {
  definition: ActionDefinition;
  values: ActionConfigValues;
  errors: Record<string, string>;
  /** Show errors only after the user tried to save (or touched the field). */
  showErrors: boolean;
  onChange: (key: string, value: any) => void;
  idPrefix: string;
}

/** Renders the settings of one workflow action from the catalog (labels, help, required markers, errors). */
export const ActionConfigFields: React.FC<ActionConfigFieldsProps> = ({ definition, values, errors, showErrors, onChange, idPrefix }) => (
  <div className="space-y-4">
    {definition.fields.map((field) => {
      if (field.showWhen && !field.showWhen(values)) return null;
      const id = `${idPrefix}-${field.key}`;
      const required = typeof field.required === 'function' ? field.required(values) : Boolean(field.required);
      const error = showErrors ? errors[field.key] : undefined;
      const describedBy = error ? `${id}-error` : field.help ? `${id}-help` : undefined;
      const value = values[field.key];

      if (field.kind === 'mcp_server' || field.kind === 'mcp_tool' || field.kind === 'mcp_arguments') {
        return (
          <McpWorkflowField key={field.key} kind={field.kind} fieldKey={field.key} label={field.label} required={required} help={field.help}
            values={values} error={error} onChange={onChange} idPrefix={idPrefix} />
        );
      }

      if (field.kind === 'custom_field' || field.kind === 'custom_field_value') {
        // the two settings share one component so the value control always matches the chosen field; each is its own row
        return (
          <CustomFieldStepFields
            key={field.key}
            idPrefix={`${idPrefix}-${field.key}`}
            part={field.kind === 'custom_field' ? 'field' : 'value'}
            fieldKey={values.customFieldKey}
            value={values.value}
            onFieldChange={(name) => onChange('customFieldKey', name)}
            onValueChange={(v) => onChange('value', v)}
            fieldError={field.kind === 'custom_field' ? error : undefined}
            valueError={field.kind === 'custom_field_value' ? error : undefined}
          />
        );
      }

      if (field.kind === 'boolean') {
        const checked = value === undefined ? field.default === true : value === true || value === 'true';
        return (
          <div key={field.key} className="flex min-h-[44px] items-center gap-3">
            <Checkbox id={id} checked={checked} onCheckedChange={(c) => onChange(field.key, c === true)} aria-describedby={describedBy} />
            <Label htmlFor={id} className="cursor-pointer text-sm font-normal">{field.label}</Label>
          </div>
        );
      }

      return (
        <div key={field.key} className="space-y-1.5">
          <Label htmlFor={id}>
            {field.label}
            {required && <span className="text-destructive" aria-hidden="true"> *</span>}
          </Label>

          {field.kind === 'select' && (
            <Select value={value === undefined || value === null ? '' : String(value)} onValueChange={(v) => onChange(field.key, v)}>
              <SelectTrigger id={id} className="h-11" aria-invalid={Boolean(error)} aria-describedby={describedBy}>
                <SelectValue placeholder={`Choose ${field.label.toLowerCase()}`} />
              </SelectTrigger>
              <SelectContent>
                {(field.options || []).map((o) => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {(field.kind === 'textarea' || field.kind === 'code') && (
            <Textarea
              id={id}
              rows={field.rows ?? (field.kind === 'code' ? 6 : 3)}
              className={field.kind === 'code' ? 'font-mono text-sm' : undefined}
              spellCheck={field.kind === 'code' ? false : undefined}
              value={value ?? ''}
              placeholder={field.placeholder}
              maxLength={field.max}
              onChange={(e) => onChange(field.key, e.target.value)}
              aria-invalid={Boolean(error)}
              aria-describedby={describedBy}
            />
          )}

          {(field.kind === 'text' || field.kind === 'number') && (
            <Input
              id={id}
              className="h-11"
              type={field.kind === 'number' ? 'number' : 'text'}
              inputMode={field.kind === 'number' ? 'numeric' : undefined}
              min={field.min}
              max={field.max}
              value={value ?? ''}
              placeholder={field.placeholder}
              onChange={(e) => onChange(field.key, field.kind === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value)}
              aria-invalid={Boolean(error)}
              aria-describedby={describedBy}
            />
          )}

          {error ? (
            <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>
          ) : field.help ? (
            <p id={`${id}-help`} className="text-sm text-muted-foreground">{field.help}</p>
          ) : null}
        </div>
      );
    })}
  </div>
);

export default ActionConfigFields;
