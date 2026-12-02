import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import { integrationsService, type Integration } from '@/services/integrationsService';

/** Which ticket events the integration receives, plus provider defaults (default project, minimum priority ...). */
export const EventsPanel = ({ integration, canEdit, onSaved }: { integration: Integration; canEdit: boolean; onSaved: () => Promise<void> | void }) => {
  const [events, setEvents] = useState<string[]>(integration.settings.events || []);
  const [values, setValues] = useState<Record<string, string | boolean>>(() =>
    Object.fromEntries(
      integration.settingsFields.map((f) => [f.name, (integration.settings[f.name] as string | boolean | undefined) ?? f.default ?? (f.type === 'boolean' ? false : '')])
    )
  );
  const [saving, setSaving] = useState(false);

  if (integration.events.length === 0 && integration.settingsFields.length === 0) {
    return <p className="text-sm text-muted-foreground">{integration.name} has no notification settings. Use it from a ticket or from workflows.</p>;
  }

  const toggle = (id: string, on: boolean) => setEvents((prev) => (on ? [...new Set([...prev, id])] : prev.filter((e) => e !== id)));

  const save = async () => {
    setSaving(true);
    try {
      await integrationsService.saveSettings(integration.id, events, values);
      toast({ title: `${integration.name} settings saved` });
      await onSaved();
    } catch (error) {
      toast({ title: 'Settings were not saved', description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const disabled = !canEdit || integration.status !== 'connected';

  return (
    <div className="space-y-6">
      {integration.status !== 'connected' && <p className="text-sm text-muted-foreground">Connect {integration.name} first, then choose what it receives.</p>}

      {integration.events.length > 0 && (
        <fieldset className="space-y-1" disabled={disabled}>
          <legend className="mb-2 text-sm font-medium">Send when</legend>
          {integration.events.map((event) => (
            <div key={event.id} className="flex min-h-11 items-center justify-between gap-4 rounded-lg px-1">
              <Label htmlFor={`${integration.id}-ev-${event.id}`} className="flex-1 cursor-pointer text-sm font-normal">{event.label}</Label>
              <Switch id={`${integration.id}-ev-${event.id}`} checked={events.includes(event.id)} onCheckedChange={(on) => toggle(event.id, on)} />
            </div>
          ))}
          <p className="pt-2 text-xs text-muted-foreground">Internal notes are never sent to other services.</p>
        </fieldset>
      )}

      {integration.settingsFields.map((field) => {
        const id = `${integration.id}-set-${field.name}`;
        if (field.type === 'boolean') {
          return (
            <div key={field.name} className="flex min-h-11 items-center justify-between gap-4 rounded-lg px-1">
              <Label htmlFor={id} className="flex-1 cursor-pointer text-sm font-normal">{field.label}</Label>
              <Switch id={id} checked={values[field.name] === true} onCheckedChange={(on) => setValues((p) => ({ ...p, [field.name]: on }))} disabled={disabled} />
            </div>
          );
        }
        return (
          <div key={field.name} className="space-y-2">
            <Label htmlFor={id}>{field.label}</Label>
            {field.type === 'select' ? (
              <Select value={String(values[field.name] || '') || undefined} onValueChange={(v) => setValues((p) => ({ ...p, [field.name]: v }))} disabled={disabled}>
                <SelectTrigger id={id} className="h-11"><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>
                  {(field.options || []).map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                </SelectContent>
              </Select>
            ) : (
              <Input id={id} value={String(values[field.name] ?? '')} onChange={(e) => setValues((p) => ({ ...p, [field.name]: e.target.value }))} placeholder={field.placeholder} disabled={disabled} autoComplete="off" className="h-11" />
            )}
          </div>
        );
      })}

      <Button type="button" className="min-h-11" onClick={save} disabled={disabled || saving}>
        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {saving ? 'Saving' : 'Save settings'}
      </Button>
    </div>
  );
};
