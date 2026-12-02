import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { apiClient } from '@/lib/api-client';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { getErrorMessage } from '@/lib/form-errors';
import { LIMITS, focusFirstInvalidSoon } from '@/lib/validation';

interface Holiday {
  id: string;
  holiday_date: string; // YYYY-MM-DD
  name: string;
}

const formatDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * Per-organization holidays. Policies that count business hours only treat these dates as non-working days;
 * policies that count calendar hours ignore them.
 */
export const SlaHolidays: React.FC = () => {
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [problems, setProblems] = useState<{ date?: string; name?: string }>({});
  const [addError, setAddError] = useState<string | null>(null);
  const formRef = React.useRef<HTMLFormElement>(null);
  const { confirm, confirmDialog } = useConfirm();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.request('/api/sla/holidays', { method: 'GET' });
      setHolidays(Array.isArray(res) ? res : []);
    } catch (e) {
      setError(getErrorMessage(e, "Couldn't load holidays."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError(null);
    const found: typeof problems = {};
    if (!date) found.date = 'Choose the date of the holiday.';
    else if (holidays.some((h) => h.holiday_date.slice(0, 10) === date)) found.date = 'That date is already in the list.';
    if (!name.trim()) found.name = 'Enter a name for the holiday.';
    setProblems(found);
    if (Object.keys(found).length > 0) { focusFirstInvalidSoon(formRef.current); return; }
    setSaving(true);
    try {
      await apiClient.request('/api/sla/holidays', { method: 'POST', body: JSON.stringify({ holiday_date: date, name: name.trim() }) });
      setDate('');
      setName('');
      await load();
      toast.success('Holiday added');
    } catch (err) {
      setAddError(getErrorMessage(err, "We couldn't add the holiday. What you entered is still here. Try again."));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (holiday: Holiday) => {
    const ok = await confirm({
      title: `Remove "${holiday.name}"?`,
      description: `${formatDate(holiday.holiday_date)} will count as a working day again for policies that use business hours.`,
      confirmLabel: 'Remove holiday',
      destructive: true,
    });
    if (!ok) return;
    try {
      await apiClient.request(`/api/sla/holidays/${holiday.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      toast.error("Couldn't remove the holiday", getErrorMessage(err, 'Try again.'));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Holidays</CardTitle>
        <CardDescription>
          Days with no business hours. Only policies set to count business hours use them; policies that count calendar hours run through holidays.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <form ref={formRef} onSubmit={add} noValidate className="space-y-3">
          <div className="flex flex-wrap items-start gap-3">
            <FormField label="Date" id="holiday_date" required error={problems.date}>
              {(f) => <Input {...f} type="date" className="min-h-[44px] w-44" value={date} onChange={(e) => { setDate(e.target.value); setProblems((p) => ({ ...p, date: undefined })); setAddError(null); }} />}
            </FormField>
            <FormField label="Name" id="holiday_name" required error={problems.name} className="min-w-[12rem] flex-1">
              {(f) => <Input {...f} className="min-h-[44px]" value={name} maxLength={LIMITS.short} placeholder="Christmas Day" autoComplete="off" onChange={(e) => { setName(e.target.value); setProblems((p) => ({ ...p, name: undefined })); setAddError(null); }} />}
            </FormField>
            <Button type="submit" className="mt-[1.625rem] min-h-[44px]" disabled={saving}>
              <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
              Add holiday
            </Button>
          </div>
          <FormAlert message={addError} />
        </form>

        {loading ? (
          <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading holidays…
          </div>
        ) : error ? (
          <div className="flex items-center gap-3 text-sm text-destructive">
            {error}
            <Button variant="outline" size="sm" onClick={load}>Try again</Button>
          </div>
        ) : holidays.length === 0 ? (
          <p className="text-sm text-muted-foreground">No holidays yet.</p>
        ) : (
          <div className="relative overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead className="w-16"><span className="sr-only">Actions</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {holidays.map((h) => (
                  <TableRow key={h.id}>
                    <TableCell>{formatDate(h.holiday_date)}</TableCell>
                    <TableCell>{h.name}</TableCell>
                    <TableCell>
                      <Button variant="ghost" size="icon" className="h-11 w-11 text-destructive hover:text-destructive" aria-label={`Remove ${h.name}`} onClick={() => remove(h)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
      {confirmDialog}
    </Card>
  );
};

export default SlaHolidays;
