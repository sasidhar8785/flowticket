import React from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { ActionField } from '@/services/integrationsService';

/** Renders the input fields of an integration action (quick actions in the hub, ticket actions on a ticket). */
export const ActionFields = ({
  idPrefix,
  fields,
  values,
  onChange,
  disabled,
}: {
  idPrefix: string;
  fields: ActionField[];
  values: Record<string, string>;
  onChange: (name: string, value: string) => void;
  disabled?: boolean;
}) => (
  <div className="space-y-4">
    {fields.map((field) => {
      const id = `${idPrefix}-${field.name}`;
      const value = values[field.name] ?? field.default ?? '';
      return (
        <div key={field.name} className="space-y-2">
          <Label htmlFor={id}>
            {field.label}
            {field.required && <span aria-hidden="true" className="ml-0.5 text-destructive">*</span>}
          </Label>
          {field.type === 'textarea' ? (
            <Textarea id={id} value={value} onChange={(e) => onChange(field.name, e.target.value)} placeholder={field.placeholder} disabled={disabled} rows={3} />
          ) : field.type === 'select' ? (
            <Select value={value || undefined} onValueChange={(v) => onChange(field.name, v)} disabled={disabled}>
              <SelectTrigger id={id} className="h-11">
                <SelectValue placeholder={field.placeholder || 'Choose'} />
              </SelectTrigger>
              <SelectContent>
                {(field.options || []).map((o) => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input id={id} value={value} onChange={(e) => onChange(field.name, e.target.value)} placeholder={field.placeholder} disabled={disabled} autoComplete="off" className="h-11" />
          )}
          {field.type === 'list' && <p className="text-xs text-muted-foreground">Separate several values with commas.</p>}
        </div>
      );
    })}
  </div>
);

/** Default values of fields (from saved settings) merged with what the user typed. */
export const withDefaults = (fields: ActionField[], values: Record<string, string>) =>
  Object.fromEntries(fields.map((f) => [f.name, values[f.name] ?? f.default ?? '']));
