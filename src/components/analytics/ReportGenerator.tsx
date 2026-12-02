import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import { Download, FileText, Loader2, Play } from 'lucide-react';
import { advancedAnalyticsService, type QuickReportType } from '@/services/advancedAnalyticsService';
import { customReportBuilderService, type SavedCustomReport } from '@/services/customReportBuilderService';
import { toast } from '@/components/common/appToast';
import { getErrorMessage } from '@/lib/form-errors';

type Row = Record<string, unknown>;

interface ResultView {
  title: string;
  summary: Array<[string, string]>;
  rows: Row[];
}

const QUICK_REPORTS: Array<{ value: QuickReportType; label: string; description: string }> = [
  { value: 'performance', label: 'Agent performance', description: 'Assigned and resolved tickets and average resolution time per agent.' },
  { value: 'sla', label: 'SLA by priority', description: 'Tickets and SLA breaches for each priority.' },
  { value: 'user_activity', label: 'Team activity', description: 'Everyone in your organization with role and last sign-in.' },
];

const humanize = (key: string) => {
  const text = key.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const cell = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toLocaleString();
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

function downloadCsv(name: string, rows: Row[]) {
  const columns = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  const escape = (v: unknown) => `"${cell(v).replace(/^—$/, '').replace(/"/g, '""')}"`;
  const csv = [columns.map(humanize).map((c) => `"${c}"`).join(','), ...rows.map((r) => columns.map((c) => escape(r[c])).join(','))].join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const ResultTable = memo(function ResultTable({ view }: { view: ResultView }) {
  const columns = useMemo(() => Array.from(new Set(view.rows.flatMap((r) => Object.keys(r)))), [view.rows]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-medium">{view.title}</h3>
          {view.summary.map(([label, value]) => <Badge key={label} variant="secondary">{label}: {value}</Badge>)}
        </div>
        <Button variant="outline" className="min-h-[44px]" disabled={view.rows.length === 0} onClick={() => { downloadCsv(view.title, view.rows); toast.success('Report downloaded'); }}>
          <Download className="mr-2 h-4 w-4" aria-hidden="true" />
          Download CSV
        </Button>
      </div>
      {view.rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">This report has no rows for the chosen period.</p>
      ) : (
        <div className="max-h-96 overflow-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>{columns.map((c) => <TableHead key={c} className="whitespace-nowrap">{humanize(c)}</TableHead>)}</TableRow>
            </TableHeader>
            <TableBody>
              {view.rows.slice(0, 500).map((row, i) => (
                <TableRow key={i}>{columns.map((c) => <TableCell key={c} className="whitespace-nowrap text-sm">{cell(row[c])}</TableCell>)}</TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {view.rows.length > 500 && <p className="text-xs text-muted-foreground">Showing the first 500 of {view.rows.length} rows. The CSV has them all.</p>}
    </div>
  );
});

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Generate a report on the spot: three quick reports from the analytics service (any date range) and the saved
 * reports of this organization (reports service). Results show as a table and download as CSV.
 */
const ReportGenerator = memo(function ReportGenerator({ title = 'Report generator' }: { title?: string }) {
  const [type, setType] = useState<QuickReportType>('performance');
  const [start, setStart] = useState(() => isoDay(new Date(Date.now() - 30 * 86400000)));
  const [end, setEnd] = useState(() => isoDay(new Date()));
  const [running, setRunning] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [quick, setQuick] = useState<ResultView | null>(null);

  const [saved, setSaved] = useState<SavedCustomReport[] | null>(null);
  const [savedError, setSavedError] = useState<string | null>(null);
  const [savedId, setSavedId] = useState('');
  const [runningSaved, setRunningSaved] = useState(false);
  const [savedResult, setSavedResult] = useState<ResultView | null>(null);
  const [savedRunError, setSavedRunError] = useState<string | null>(null);

  const loadSaved = useCallback(async () => {
    setSavedError(null);
    try {
      setSaved(await customReportBuilderService.getSavedReports());
    } catch (e) {
      setSavedError(getErrorMessage(e, "Saved reports couldn't be loaded."));
    }
  }, []);
  useEffect(() => { void loadSaved(); }, [loadSaved]);

  const runQuick = async () => {
    if (start && end && start > end) {
      setQuickError('The start date must be before the end date.');
      return;
    }
    setRunning(true);
    setQuickError(null);
    try {
      const report = await advancedAnalyticsService.runQuickReport(type, start ? `${start}T00:00:00.000Z` : undefined, end ? `${end}T23:59:59.999Z` : undefined);
      setQuick({
        title: QUICK_REPORTS.find((r) => r.value === type)?.label ?? 'Report',
        summary: Object.entries(report.data.summary).map(([k, v]) => [humanize(k), String(v)]),
        rows: report.data.records,
      });
    } catch (e) {
      setQuick(null);
      setQuickError(getErrorMessage(e, "The report couldn't be generated."));
    } finally {
      setRunning(false);
    }
  };

  const runSaved = async () => {
    if (!savedId) return;
    setRunningSaved(true);
    setSavedRunError(null);
    try {
      const result = await customReportBuilderService.executeSavedReport(savedId);
      setSavedResult({
        title: result.report_name,
        summary: [['Rows', String(result.total_records ?? result.results.length)]],
        rows: result.results,
      });
    } catch (e) {
      setSavedResult(null);
      setSavedRunError(getErrorMessage(e, "The report couldn't be run."));
    } finally {
      setRunningSaved(false);
    }
  };

  const description = QUICK_REPORTS.find((r) => r.value === type)?.description;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><FileText className="h-4 w-4" aria-hidden="true" />{title}</CardTitle>
          <CardDescription>Pick a report and a period. Results come from your live ticket data.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-2">
              <Label htmlFor="quick-report-type">Report</Label>
              <Select value={type} onValueChange={(v) => setType(v as QuickReportType)}>
                <SelectTrigger id="quick-report-type" className="min-h-[44px] w-56"><SelectValue /></SelectTrigger>
                <SelectContent>{QUICK_REPORTS.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {type !== 'user_activity' && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="quick-report-start">From</Label>
                  <Input id="quick-report-start" type="date" value={start} max={end || undefined} onChange={(e) => setStart(e.target.value)} className="min-h-[44px] w-44" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="quick-report-end">To</Label>
                  <Input id="quick-report-end" type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} className="min-h-[44px] w-44" />
                </div>
              </>
            )}
            <Button className="min-h-[44px]" onClick={runQuick} disabled={running}>
              {running ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Play className="mr-2 h-4 w-4" aria-hidden="true" />}
              Generate report
            </Button>
          </div>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
          {quickError && <p role="alert" className="text-sm text-destructive">{quickError}</p>}
          {quick && <ResultTable view={quick} />}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Saved reports</CardTitle>
          <CardDescription>
            Run one of your saved reports. Build and manage them in the <Link to="/reports" className="underline underline-offset-4">Reports</Link> page.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {savedError ? (
            <div className="space-y-2">
              <p role="alert" className="text-sm text-destructive">{savedError}</p>
              <Button variant="outline" className="min-h-[44px]" onClick={loadSaved}>Try again</Button>
            </div>
          ) : saved === null ? (
            <Skeleton className="h-11 w-full max-w-sm" />
          ) : saved.length === 0 ? (
            <p className="text-sm text-muted-foreground">You have no saved reports yet. Create one in Reports and it will show up here.</p>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-2">
                <Label htmlFor="saved-report">Saved report</Label>
                <Select value={savedId} onValueChange={setSavedId}>
                  <SelectTrigger id="saved-report" className="min-h-[44px] w-72"><SelectValue placeholder="Choose a report" /></SelectTrigger>
                  <SelectContent>{saved.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <Button className="min-h-[44px]" onClick={runSaved} disabled={!savedId || runningSaved}>
                {runningSaved ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Play className="mr-2 h-4 w-4" aria-hidden="true" />}
                Run report
              </Button>
            </div>
          )}
          {savedRunError && <p role="alert" className="text-sm text-destructive">{savedRunError}</p>}
          {savedResult && <ResultTable view={savedResult} />}
        </CardContent>
      </Card>
    </div>
  );
});

export default ReportGenerator;
