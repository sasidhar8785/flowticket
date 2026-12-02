import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';
import { TicketCustomFieldInput } from '@/components/customFields/TicketCustomFieldInput';
import { initialFieldValue, isEmptyFieldValue, isoToLocalInput, toApiValue, validateTicketFieldValue, type TicketField, type TicketFieldType } from '@/lib/customFieldValues';
import type { DataSource, DynamicCustomField } from '@/services/dynamicCustomFieldsService';

type UiType = DynamicCustomField['fieldType'];

export const FIELD_TYPE_CHOICES: Array<{ value: UiType; label: string }> = [
  { value: 'text', label: 'Text (one line)' },
  { value: 'textarea', label: 'Long text' },
  { value: 'number', label: 'Number' },
  { value: 'select', label: 'Dropdown' },
  { value: 'multiselect', label: 'Multi-select list' },
  { value: 'dynamic_select', label: 'Dropdown filled from a data source' },
  { value: 'searchable_select', label: 'Searchable dropdown from a data source' },
  { value: 'checkbox', label: 'Checkbox (yes or no)' },
  { value: 'date', label: 'Date' },
  { value: 'datetime', label: 'Date and time' },
  { value: 'email', label: 'E-mail address' },
  { value: 'url', label: 'Web address' },
];

export const fieldTypeLabel = (type: string) => FIELD_TYPE_CHOICES.find((c) => c.value === type)?.label ?? type;

const ALL_CATEGORIES = '__all__';
const SOURCE_TYPES: UiType[] = ['dynamic_select', 'searchable_select', 'cascading_select'];
const OPTION_TYPES: UiType[] = ['select', 'multiselect'];

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The field being edited, or null to create one. */
  field: DynamicCustomField | null;
  nextOrder: number;
  dataSources: DataSource[];
  categories: string[];
  onSave: (values: Partial<DynamicCustomField>, id?: string) => Promise<void>;
  /** Lets the page protect against leaving while the form has unsaved changes. */
  onDirtyChange?: (dirty: boolean) => void;
}

interface FormState {
  name: string;
  fieldType: UiType;
  category: string;
  description: string;
  optionsText: string;
  dataSourceId: string;
  isRequired: boolean;
  isActive: boolean;
  staffOnly: boolean;
  defaultValue: unknown;
  min: string;
  max: string;
  minLength: string;
  maxLength: string;
  pattern: string;
  patternMessage: string;
}

const toTicketType = (t: UiType): TicketFieldType =>
  t === 'checkbox' ? 'boolean' : t === 'multiselect' ? 'multiselect' : SOURCE_TYPES.includes(t) ? 'select' : (t as TicketFieldType);

const blank = (): FormState => ({
  name: '', fieldType: 'text', category: '', description: '', optionsText: '', dataSourceId: '', isRequired: false, isActive: true, staffOnly: false,
  defaultValue: '', min: '', max: '', minLength: '', maxLength: '', pattern: '', patternMessage: '',
});

const fromField = (f: DynamicCustomField): FormState => ({
  name: f.name,
  fieldType: f.fieldType,
  category: f.category || '',
  description: f.description || '',
  optionsText: (f.staticOptions || []).join('\n'),
  dataSourceId: f.dataSourceId || '',
  isRequired: f.isRequired,
  isActive: f.isActive !== false,
  staffOnly: Boolean(f.staffOnly),
  defaultValue: f.fieldType === 'datetime' && typeof f.defaultValue === 'string' ? isoToLocalInput(f.defaultValue) : f.defaultValue ?? '',
  min: f.validation?.min !== undefined ? String(f.validation.min) : '',
  max: f.validation?.max !== undefined ? String(f.validation.max) : '',
  minLength: f.validation?.minLength !== undefined ? String(f.validation.minLength) : '',
  maxLength: f.validation?.maxLength !== undefined ? String(f.validation.maxLength) : '',
  pattern: f.validation?.pattern || '',
  patternMessage: (f.validation as { patternMessage?: string } | undefined)?.patternMessage || '',
});

const parseOptions = (text: string) => [...new Set(text.split('\n').map((o) => o.trim()).filter(Boolean))];

/** Dialog to create or edit a custom field: what it is, where it applies, how it is checked and who sees it. */
export const CustomFieldDialog: React.FC<Props> = ({ open, onOpenChange, field, nextOrder, dataSources, categories, onSave, onDirtyChange }) => {
  const [form, setForm] = useState<FormState>(blank);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const editing = field !== null;
  const errorRef = React.useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setForm(field ? fromField(field) : blank());
      setDirty(false);
      setError(null);
    }
  }, [open, field]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  // the message sits at the top of a long form: bring it into view
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);

  const patch = (changes: Partial<FormState>) => {
    setForm((prev) => ({ ...prev, ...changes }));
    setDirty(true);
    setError(null);
  };

  const sourceBacked = SOURCE_TYPES.includes(form.fieldType);
  const hasOptions = OPTION_TYPES.includes(form.fieldType);
  const isTextLike = form.fieldType === 'text' || form.fieldType === 'textarea';
  const options = useMemo(() => parseOptions(form.optionsText), [form.optionsText]);
  const categoryChoices = useMemo(() => (form.category && !categories.includes(form.category) ? [form.category, ...categories] : categories), [categories, form.category]);

  // The field as a ticket form would show it, used for the default value control and to check the default.
  const preview: TicketField = useMemo(
    () => ({
      id: 'default-value', name: 'Default value', field_type: toTicketType(form.fieldType), is_required: false, options: hasOptions ? options : [], display_order: 0,
      is_active: true, staff_only: false, data_source_id: null,
      validation_rules: {
        ...(form.min.trim() !== '' && { min: Number(form.min) }), ...(form.max.trim() !== '' && { max: Number(form.max) }),
        ...(form.minLength.trim() !== '' && { minLength: Number(form.minLength) }), ...(form.maxLength.trim() !== '' && { maxLength: Number(form.maxLength) }),
        ...(form.pattern.trim() !== '' && { pattern: form.pattern.trim() }),
      },
    }),
    [form.fieldType, form.min, form.max, form.minLength, form.maxLength, form.pattern, hasOptions, options]
  );

  const requestClose = (next: boolean) => {
    if (!next && dirty && !saving) {
      setConfirmDiscard(true);
      return;
    }
    onOpenChange(next);
  };

  const problem = (): string | null => {
    if (!form.name.trim()) return 'Give the field a name.';
    if (hasOptions && options.length === 0) return 'Add at least one option, one per line.';
    if (sourceBacked && !form.dataSourceId) return 'Choose the data source that fills this dropdown.';
    for (const [label, v] of [['Smallest number', form.min], ['Largest number', form.max], ['Fewest characters', form.minLength], ['Most characters', form.maxLength]] as const) {
      if (v.trim() !== '' && !Number.isFinite(Number(v))) return `${label} must be a number.`;
    }
    if (form.fieldType === 'number' && form.min.trim() !== '' && form.max.trim() !== '' && Number(form.min) > Number(form.max)) return 'The smallest number is larger than the largest number.';
    if (isTextLike && form.minLength.trim() !== '' && form.maxLength.trim() !== '' && Number(form.minLength) > Number(form.maxLength)) return 'The fewest characters is larger than the most characters.';
    if (form.pattern.trim()) {
      try {
        new RegExp(form.pattern.trim());
      } catch {
        return 'The required format is not a valid pattern.';
      }
    }
    if (!sourceBacked && !isEmptyFieldValue(form.defaultValue) && form.defaultValue !== false) {
      const message = validateTicketFieldValue(preview, form.defaultValue);
      if (message) return `The default value is not valid: ${message}`;
    }
    return null;
  };

  const save = async () => {
    const message = problem();
    if (message) {
      setError(message);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const validation: Record<string, unknown> = {};
      if (form.fieldType === 'number') {
        if (form.min.trim() !== '') validation.min = Number(form.min);
        if (form.max.trim() !== '') validation.max = Number(form.max);
      }
      if (isTextLike) {
        if (form.minLength.trim() !== '') validation.minLength = Number(form.minLength);
        if (form.maxLength.trim() !== '') validation.maxLength = Number(form.maxLength);
        if (form.pattern.trim()) {
          validation.pattern = form.pattern.trim();
          if (form.patternMessage.trim()) validation.patternMessage = form.patternMessage.trim();
        }
      }
      const values: Partial<DynamicCustomField> & Record<string, unknown> = {
        name: form.name.trim(),
        fieldType: form.fieldType,
        category: form.category,
        description: form.description.trim(),
        isRequired: form.isRequired,
        isActive: form.isActive,
        staffOnly: form.staffOnly,
        validation: validation as DynamicCustomField['validation'],
        staticOptions: hasOptions ? options : [],
        dataSourceId: sourceBacked ? form.dataSourceId : '',
        defaultValue: sourceBacked ? null : toApiValue(preview, form.defaultValue),
      };
      if (!editing) values.displayOrder = nextOrder;
      await onSave(values, field?.id);
      setDirty(false);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The field could not be saved. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={requestClose}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit custom field' : 'Create custom field'}</DialogTitle>
            <DialogDescription>Choose what people fill in on a ticket, where it appears and how it is checked.</DialogDescription>
          </DialogHeader>

          <form
            className="space-y-5"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            {error && (
              <div ref={errorRef} role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="break-words">{error}</span>
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="cf-name">Field name</Label>
                <Input id="cf-name" className="h-11" maxLength={100} value={form.name} placeholder="For example: Office location" onChange={(e) => patch({ name: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="cf-type">Field type</Label>
                <Select value={form.fieldType} onValueChange={(v) => patch({ fieldType: v as UiType, defaultValue: '' })}>
                  <SelectTrigger id="cf-type" className="h-11"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {FIELD_TYPE_CHOICES.map((c) => (
                      <SelectItem key={c.value} value={c.value} className="min-h-11">{c.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="cf-category">Shown on tickets in</Label>
              <Select value={form.category || ALL_CATEGORIES} onValueChange={(v) => patch({ category: v === ALL_CATEGORIES ? '' : v })}>
                <SelectTrigger id="cf-category" className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_CATEGORIES} className="min-h-11">All categories</SelectItem>
                  {categoryChoices.map((c) => (
                    <SelectItem key={c} value={c} className="min-h-11">{c}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-sm text-muted-foreground">Choose one category to ask this only on those tickets.</p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="cf-help">Help text</Label>
              <Textarea id="cf-help" rows={2} maxLength={500} value={form.description} placeholder="Shown under the field to explain what to enter" onChange={(e) => patch({ description: e.target.value })} />
            </div>

            {hasOptions && (
              <div className="space-y-2">
                <Label htmlFor="cf-options">Options</Label>
                <Textarea id="cf-options" rows={5} value={form.optionsText} placeholder={'Berlin\nLondon\nAustin'} onChange={(e) => patch({ optionsText: e.target.value })} />
                <p className="text-sm text-muted-foreground">One option per line. {options.length > 0 && `${options.length} option${options.length === 1 ? '' : 's'}.`}</p>
              </div>
            )}

            {sourceBacked && (
              <div className="space-y-2">
                <Label htmlFor="cf-source">Data source</Label>
                <Select value={form.dataSourceId || undefined} onValueChange={(v) => patch({ dataSourceId: v })}>
                  <SelectTrigger id="cf-source" className="h-11"><SelectValue placeholder="Choose a data source" /></SelectTrigger>
                  <SelectContent>
                    {dataSources.map((source) => (
                      <SelectItem key={source.id} value={source.id} className="min-h-11">{source.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-sm text-muted-foreground">
                  {dataSources.length === 0 ? 'No data source exists yet. Close this window and use Add data source first.' : 'The choices people see come from this source.'}
                </p>
              </div>
            )}

            {form.fieldType === 'number' && (
              <fieldset className="grid gap-4 sm:grid-cols-2">
                <legend className="mb-2 text-sm font-medium">Allowed range (optional)</legend>
                <div className="space-y-2">
                  <Label htmlFor="cf-min">Smallest number</Label>
                  <Input id="cf-min" className="h-11" inputMode="decimal" value={form.min} onChange={(e) => patch({ min: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="cf-max">Largest number</Label>
                  <Input id="cf-max" className="h-11" inputMode="decimal" value={form.max} onChange={(e) => patch({ max: e.target.value })} />
                </div>
              </fieldset>
            )}

            {isTextLike && (
              <fieldset className="space-y-4">
                <legend className="mb-2 text-sm font-medium">Checks on the text (optional)</legend>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="cf-minlen">Fewest characters</Label>
                    <Input id="cf-minlen" className="h-11" inputMode="numeric" value={form.minLength} onChange={(e) => patch({ minLength: e.target.value })} />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="cf-maxlen">Most characters</Label>
                    <Input id="cf-maxlen" className="h-11" inputMode="numeric" value={form.maxLength} onChange={(e) => patch({ maxLength: e.target.value })} />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="cf-pattern">Required format</Label>
                  <Input id="cf-pattern" className="h-11 font-mono" value={form.pattern} placeholder="^[A-Z]{2}-[0-9]+$" onChange={(e) => patch({ pattern: e.target.value })} />
                  <p className="text-sm text-muted-foreground">A pattern (regular expression) the text must match, for example an asset tag like AB-123.</p>
                </div>
                {form.pattern.trim() !== '' && (
                  <div className="space-y-2">
                    <Label htmlFor="cf-pattern-msg">Message when it does not match</Label>
                    <Input id="cf-pattern-msg" className="h-11" maxLength={200} value={form.patternMessage} placeholder="Use the format AB-123" onChange={(e) => patch({ patternMessage: e.target.value })} />
                  </div>
                )}
              </fieldset>
            )}

            {!sourceBacked && (
              <div>
                <TicketCustomFieldInput
                  field={{ ...preview, description: 'Filled in automatically on new tickets. People can change it.' }}
                  idPrefix="cf-default"
                  value={form.defaultValue === undefined || form.defaultValue === null ? initialFieldValue({ ...preview, default_value: undefined }) : form.defaultValue}
                  onChange={(v) => patch({ defaultValue: v })}
                />
                {!isEmptyFieldValue(form.defaultValue) && form.defaultValue !== false && (
                  <Button type="button" variant="ghost" className="mt-1 min-h-11" onClick={() => patch({ defaultValue: '' })}>Remove the default value</Button>
                )}
              </div>
            )}

            <div className="divide-y rounded-md border">
              <SwitchRow id="cf-required" label="Required" hint="Tickets cannot be saved until this is filled in." checked={form.isRequired} onChange={(v) => patch({ isRequired: v })} />
              <SwitchRow id="cf-active" label="Show on tickets" hint="Turn off to hide the field. Values already saved are kept." checked={form.isActive} onChange={(v) => patch({ isActive: v })} />
              <SwitchRow id="cf-staff" label="Staff only" hint="Customers never see or fill in this field." checked={form.staffOnly} onChange={(v) => patch({ staffOnly: v })} />
            </div>

            <DialogFooter className="gap-2 sm:gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => requestClose(false)} disabled={saving}>Cancel</Button>
              <Button type="submit" className="min-h-11" disabled={saving}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                {saving ? 'Saving…' : 'Save field'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <UnsavedChangesDialog
        open={confirmDiscard}
        description="You have unsaved changes to this field. If you close it now, they will be lost."
        confirmText="Discard changes"
        cancelText="Keep editing"
        onConfirm={() => {
          setConfirmDiscard(false);
          setDirty(false);
          onOpenChange(false);
        }}
        onCancel={() => setConfirmDiscard(false)}
      />
    </>
  );
};

const SwitchRow: React.FC<{ id: string; label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }> = ({ id, label, hint, checked, onChange }) => (
  <div className="flex min-h-14 items-center justify-between gap-4 px-4 py-3">
    <div className="min-w-0">
      <Label htmlFor={id} className="text-sm font-medium">{label}</Label>
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">{hint}</p>
    </div>
    <Switch id={id} aria-describedby={`${id}-hint`} checked={checked} onCheckedChange={onChange} />
  </div>
);

export default CustomFieldDialog;
