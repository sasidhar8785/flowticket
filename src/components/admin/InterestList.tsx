import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Loader2, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { formatDate } from '@/lib/datetime';
import { DEPLOYMENT_LABELS, TEAM_SIZE_LABELS, interestService, type InterestOverview, type InterestRow } from '@/services/interestService';

/** CSV cells that start with = + - @ are prefixed with ' so spreadsheets never run them as formulas. */
const csvCell = (value: unknown) => {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

function toCsv(rows: InterestRow[]): string {
  const header = ['Name', 'Email', 'Company', 'Role', 'Team size', 'Deployment', 'Message', 'Source', 'Signed up'];
  const lines = rows.map((r) => [r.name, r.email, r.company, r.roleTitle, r.teamSize, r.deployment, r.message, r.source, r.createdAt].map(csvCell).join(','));
  return [header.map(csvCell).join(','), ...lines].join('\r\n');
}

/** Admin > Interest: the people who left their details on the landing page (platform administrators only). */
export const InterestList: React.FC = () => {
  const { toast } = useToast();
  const [data, setData] = useState<InterestOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [toDelete, setToDelete] = useState<InterestRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await interestService.list());
    } catch {
      setError('We could not load the list. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!data) return [];
    if (!q) return data.signups;
    return data.signups.filter((r) => [r.name, r.email, r.company, r.roleTitle, r.message].some((v) => (v || '').toLowerCase().includes(q)));
  }, [data, filter]);

  const download = () => {
    const blob = new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `flowticket-interest-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await interestService.remove(toDelete.id);
      toast({ title: 'Removed', description: `${toDelete.email} is no longer on the list.` });
      setToDelete(null);
      await load();
    } catch {
      toast({ title: 'Could not remove that person', description: 'Please try again.', variant: 'destructive' });
    } finally {
      setDeleting(false);
    }
  };

  if (loading && !data) {
    return <div className="flex items-center gap-2 py-10 text-muted-foreground" role="status"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Loading</div>;
  }
  if (error) {
    return (
      <Card><CardContent className="space-y-3 py-10 text-center">
        <p className="text-muted-foreground">{error}</p>
        <Button className="h-11" onClick={() => void load()}>Try again</Button>
      </CardContent></Card>
    );
  }
  if (!data) return null;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <Card><CardHeader className="pb-2"><CardDescription>Interested people</CardDescription><CardTitle className="text-3xl">{data.total}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Joined in the last 7 days</CardDescription><CardTitle className="text-3xl">{data.lastSevenDays}</CardTitle></CardHeader></Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>How they would run it</CardDescription></CardHeader>
          <CardContent className="flex flex-wrap gap-2 text-sm">
            {Object.entries(data.byDeployment).length === 0 && <span className="text-muted-foreground">No answers yet</span>}
            {Object.entries(data.byDeployment).map(([key, count]) => (
              <Badge key={key} variant="secondary">{(DEPLOYMENT_LABELS as Record<string, string>)[key] ?? 'Did not say'}: {count}</Badge>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between sm:space-y-0">
          <div>
            <CardTitle>Who is interested</CardTitle>
            <CardDescription>People who left their details on the landing page. They agreed to be contacted about FlowTicket.</CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Input aria-label="Search the list" placeholder="Search" className="h-11 w-full sm:w-56" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <Button variant="outline" className="h-11" onClick={download} disabled={rows.length === 0}>
              <Download className="mr-2 h-4 w-4" aria-hidden="true" />Download CSV
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {rows.length === 0 ? (
            <p className="py-10 text-center text-muted-foreground">{data.total === 0 ? 'Nobody has signed up yet. The form is on the landing page.' : 'Nobody matches that search.'}</p>
          ) : (
            <ul className="divide-y">
              {rows.map((r) => (
                <li key={r.id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <p className="font-medium">{r.name}{r.roleTitle ? <span className="font-normal text-muted-foreground">, {r.roleTitle}</span> : null}</p>
                    <p className="break-all text-sm"><a className="text-primary underline-offset-4 hover:underline" href={`mailto:${r.email}`}>{r.email}</a></p>
                    <p className="text-sm text-muted-foreground">
                      {[r.company, r.teamSize ? TEAM_SIZE_LABELS[r.teamSize] : null, r.deployment ? DEPLOYMENT_LABELS[r.deployment] : null].filter(Boolean).join(' · ') || 'No other details'}
                    </p>
                    {r.message && <p className="whitespace-pre-wrap break-words text-sm">{r.message}</p>}
                    <p className="text-xs text-muted-foreground">Signed up {formatDate(r.createdAt)}</p>
                  </div>
                  <Button variant="ghost" className="h-11 shrink-0 text-destructive hover:text-destructive" onClick={() => setToDelete(r)} aria-label={`Remove ${r.email}`}>
                    <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={!!toDelete} onOpenChange={(open) => { if (!open && !deleting) setToDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this person?</AlertDialogTitle>
            <AlertDialogDescription>{toDelete?.name} ({toDelete?.email}) will be deleted from the list. Use this when someone asks to be removed.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-11" disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction className="h-11" disabled={deleting} onClick={(e) => { e.preventDefault(); void confirmDelete(); }}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default InterestList;
