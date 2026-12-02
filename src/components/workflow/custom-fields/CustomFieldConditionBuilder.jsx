import React, { useMemo } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

const OPERATOR_MAP = {
    text: [
      { value: 'equals', label: 'Equals' },
      { value: 'not_equals', label: 'Not equals' },
      { value: 'contains', label: 'Contains' },
      { value: 'not_contains', label: 'Does not contain' },
      { value: 'starts_with', label: 'Starts with' },
      { value: 'ends_with', label: 'Ends with' },
      { value: 'is_empty', label: 'Is empty' },
      { value: 'is_not_empty', label: 'Is not empty' }
    ],
    textarea: [
      { value: 'contains', label: 'Contains' },
      { value: 'not_contains', label: 'Does not contain' },
      { value: 'is_empty', label: 'Is empty' },
      { value: 'is_not_empty', label: 'Is not empty' }
    ],
    number: [
      { value: 'equals', label: 'Equals' },
      { value: 'not_equals', label: 'Not equals' },
      { value: 'greater_than', label: 'Greater than' },
      { value: 'less_than', label: 'Less than' },
      { value: 'greater_equal', label: 'Greater than or equal' },
      { value: 'less_equal', label: 'Less than or equal' },
      { value: 'is_empty', label: 'Is empty' },
      { value: 'is_not_empty', label: 'Is not empty' }
    ],
    date: [
      { value: 'date_equals', label: 'Date equals' },
      { value: 'date_before', label: 'Before' },
      { value: 'date_after', label: 'After' },
      { value: 'date_within', label: 'Within days' },
      { value: 'is_empty', label: 'Is empty' },
      { value: 'is_not_empty', label: 'Is not empty' }
    ],
    select: [
      { value: 'equals', label: 'Equals' },
      { value: 'not_equals', label: 'Not equals' },
      { value: 'in_array', label: 'Is one of' },
      { value: 'not_in_array', label: 'Is not one of' },
      { value: 'is_empty', label: 'Is empty' },
      { value: 'is_not_empty', label: 'Is not empty' }
    ],
    multi_select: [
      { value: 'array_contains', label: 'Contains' },
      { value: 'array_not_contains', label: 'Does not contain' },
      { value: 'array_intersects', label: 'Has any of' },
      { value: 'is_empty', label: 'Is empty' },
      { value: 'is_not_empty', label: 'Is not empty' }
    ],
    checkbox: [
      { value: 'equals', label: 'Is checked' },
      { value: 'not_equals', label: 'Is not checked' }
    ]
  };

const NO_VALUE = ['is_empty', 'is_not_empty'];

/**
 * Type-aware condition for one custom field: pick the field, then an operator that fits its type, then a value
 * input of the right kind (text, number, date, one or many options, checkbox).
 */
const CustomFieldConditionBuilder = ({ customFields = [], value, onChange }) => {
  const selectedField = useMemo(() => customFields.find((f) => f.name === value?.field) || null, [customFields, value?.field]);
  const operators = useMemo(() => (selectedField ? OPERATOR_MAP[selectedField.type] || OPERATOR_MAP.text : []), [selectedField]);

  const set = (patch) => onChange({ ...value, ...patch });
  const options = selectedField?.options?.options || (Array.isArray(selectedField?.options) ? selectedField.options : []);
  const multiple = selectedField?.type === 'multi_select' || ['in_array', 'not_in_array'].includes(value?.operator);
  const list = Array.isArray(value?.value) ? value.value : value?.value ? [value.value] : [];

  const renderValue = () => {
    if (!selectedField || !value?.operator || NO_VALUE.includes(value.operator)) return null;
    switch (selectedField.type) {
      case 'number':
        return <Input id="cf-value" className="h-11" type="number" inputMode="decimal" placeholder="Enter a number" value={value.value ?? ''} onChange={(e) => set({ value: e.target.value === '' ? null : Number(e.target.value) })} />;
      case 'date':
        return <Input id="cf-value" className="h-11" type={value.operator === 'date_within' ? 'number' : 'date'} placeholder={value.operator === 'date_within' ? 'Days' : undefined} value={value.value ?? ''} onChange={(e) => set({ value: e.target.value })} />;
      case 'checkbox':
        return (
          <div className="flex min-h-[44px] items-center gap-2">
            <Checkbox id="cf-value" checked={Boolean(value.value)} onCheckedChange={(c) => set({ value: c === true })} />
            <Label htmlFor="cf-value" className="font-normal">Checked</Label>
          </div>
        );
      case 'select':
      case 'multi_select':
        if (multiple) {
          return (
            <div className="space-y-1" role="group" aria-label="Values">
              {options.map((o) => (
                <div key={o} className="flex min-h-[44px] items-center gap-2">
                  <Checkbox id={`cf-opt-${o}`} checked={list.includes(o)} onCheckedChange={(c) => set({ value: c === true ? [...list, o] : list.filter((x) => x !== o) })} />
                  <Label htmlFor={`cf-opt-${o}`} className="font-normal">{o}</Label>
                </div>
              ))}
            </div>
          );
        }
        return (
          <Select value={value.value ?? ''} onValueChange={(v) => set({ value: v })}>
            <SelectTrigger id="cf-value" className="h-11"><SelectValue placeholder="Choose a value" /></SelectTrigger>
            <SelectContent>{options.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
          </Select>
        );
      default:
        return <Input id="cf-value" className="h-11" placeholder="Enter a value" value={value.value ?? ''} onChange={(e) => set({ value: e.target.value })} />;
    }
  };

  return (
    <div className="space-y-4">
      {customFields.length === 0 && (
        <Alert><AlertDescription>No custom fields exist yet. Create them in Settings, Custom fields, then build conditions on them here.</AlertDescription></Alert>
      )}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="cf-field">Custom field</Label>
          <Select value={value?.field ?? ''} onValueChange={(name) => onChange({ ...value, field: name, operator: null, value: null })}>
            <SelectTrigger id="cf-field" className="h-11"><SelectValue placeholder="Choose a custom field" /></SelectTrigger>
            <SelectContent>
              {customFields.map((f) => <SelectItem key={f.name} value={f.name}>{f.label || f.name} ({f.type})</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cf-operator">Check</Label>
          <Select value={value?.operator ?? ''} disabled={!selectedField} onValueChange={(op) => onChange({ ...value, operator: op, value: null })}>
            <SelectTrigger id="cf-operator" className="h-11"><SelectValue placeholder="Choose a check" /></SelectTrigger>
            <SelectContent>{operators.map((op) => <SelectItem key={op.value} value={op.value}>{op.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cf-value">Value</Label>
          {renderValue() || <p className="min-h-[44px] pt-3 text-sm text-muted-foreground">{selectedField && value?.operator ? 'No value needed' : 'Choose a field and a check first'}</p>}
        </div>
      </div>
      {selectedField && (
        <dl className="grid grid-cols-2 gap-2 rounded-lg bg-muted/50 p-3 text-sm sm:grid-cols-4">
          <div><dt className="text-muted-foreground">Type</dt><dd>{selectedField.type}</dd></div>
          <div><dt className="text-muted-foreground">Required</dt><dd>{selectedField.required ? 'Yes' : 'No'}</dd></div>
          {selectedField.category && <div><dt className="text-muted-foreground">Category</dt><dd>{selectedField.category}</dd></div>}
          {options.length > 0 && <div><dt className="text-muted-foreground">Options</dt><dd>{options.join(', ')}</dd></div>}
        </dl>
      )}
    </div>
  );
};

export default CustomFieldConditionBuilder;
