import React from 'react';
import { Braces } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { TICKET_FIELDS, type ArgField } from './schemaForm';

/**
 * Form generated from a tool's JSON input schema. With `templates` on (workflow steps) every text field offers
 * "Insert ticket field", which adds a {{ticket.title}}-style placeholder that is filled in when the workflow runs.
 */
export const ToolArgumentsForm = ({
  idPrefix,
  fields,
  values,
  onChange,
  errors = {},
  disabled,
  templates,
}: {
  idPrefix: string;
  fields: ArgField[];
  values: Record<string, unknown>;
  onChange: (name: string, value: string | boolean) => void;
  errors?: Record<string, string>;
  disabled?: boolean;
  templates?: boolean;
}) => {
  if (fields.length === 0) {
    return <p className="text-sm text-muted-foreground">This tool takes no arguments.</p>;
  }
  return (
    <div className="space-y-4">
      {fields.map((field) => {
        const id = `${idPrefix}-${field.name}`;
        const raw = values[field.name];
        const text = raw === undefined || raw === null ? '' : String(raw);
        const error = errors[field.name];
        const describedBy = error ? `${id}-error` : field.description ? `${id}-help` : undefined;

        if (field.kind === 'boolean') {
          const checked = raw === true || raw === 'true';
          return (
            <div key={field.name} className="space-y-1">
              <div className="flex min-h-11 items-center gap-3">
                <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(c) => onChange(field.name, c === true)} aria-describedby={describedBy} />
                <Label htmlFor={id} className="cursor-pointer text-sm font-normal">
                  {field.label}
                  {field.required && <span aria-hidden="true" className="ml-0.5 text-destructive">*</span>}
                </Label>
              </div>
              {field.description && <p id={`${id}-help`} className="text-sm text-muted-foreground">{field.description}</p>}
            </div>
          );
        }

        const canTemplate = templates && field.kind !== 'select';
        return (
          <div key={field.name} className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor={id}>
                {field.label}
                {field.required && <span aria-hidden="true" className="ml-0.5 text-destructive">*</span>}
              </Label>
              {canTemplate && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="ghost" size="sm" className="min-h-11 text-muted-foreground" disabled={disabled}>
                      <Braces className="mr-1.5 h-4 w-4" aria-hidden="true" />
                      Insert ticket field
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {TICKET_FIELDS.map((t) => (
                      <DropdownMenuItem key={t.key} className="min-h-11" onSelect={() => onChange(field.name, `${text}{{ticket.${t.key}}}`)}>
                        {t.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
            {field.kind === 'select' ? (
              <Select value={text || undefined} onValueChange={(v) => onChange(field.name, v)} disabled={disabled}>
                <SelectTrigger id={id} className="h-11" aria-invalid={Boolean(error)} aria-describedby={describedBy}>
                  <SelectValue placeholder={`Choose ${field.label.toLowerCase()}`} />
                </SelectTrigger>
                <SelectContent>
                  {(field.options || []).map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : field.kind === 'textarea' || field.kind === 'json' ? (
              <Textarea
                id={id}
                rows={field.kind === 'json' ? 4 : 3}
                className={field.kind === 'json' ? 'font-mono text-sm' : undefined}
                spellCheck={field.kind === 'json' ? false : undefined}
                value={text}
                placeholder={field.placeholder}
                disabled={disabled}
                onChange={(e) => onChange(field.name, e.target.value)}
                aria-invalid={Boolean(error)}
                aria-describedby={describedBy}
              />
            ) : (
              <Input
                id={id}
                className="h-11"
                inputMode={field.kind === 'number' || field.kind === 'integer' ? 'decimal' : undefined}
                value={text}
                placeholder={field.placeholder}
                disabled={disabled}
                autoComplete="off"
                onChange={(e) => onChange(field.name, e.target.value)}
                aria-invalid={Boolean(error)}
                aria-describedby={describedBy}
              />
            )}
            {error ? (
              <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>
            ) : field.description ? (
              <p id={`${id}-help`} className="text-sm text-muted-foreground">{field.description}</p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
};

export default ToolArgumentsForm;
