import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { workflowService, type ExecutionDetail, type ExecutionStatus, type ExecutionStep, type ExecutionSummary } from '@/services/WorkflowService';
import { AlertCircle, Ban, CheckCircle2, ChevronDown, ChevronRight, CircleSlash, Clock, Eye, Hourglass, Loader2, RefreshCw, XCircle } from 'lucide-react';
import { getErrorMessage } from '@/lib/form-errors';

interface WorkflowExecutionHistoryProps {
  workflowId?: string;
  showWorkflowFilter?: boolean;
}

const STATUS_META: Record<ExecutionStatus, { label: string; className: string; icon: React.ReactNode }> = {
  pending: { label: 'Pending', className: 'bg-muted text-muted-foreground', icon: <Clock className="h-3 w-3" aria-hidden="true" /> },
  running: { label: 'Running', className: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300', icon: <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> },
  waiting: { label: 'Waiting', className: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300', icon: <Hourglass className="h-3 w-3" aria-hidden="true" /> },
  completed: { label: 'Completed', className: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300', icon: <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> },
  failed: { label: 'Failed', className: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300', icon: <XCircle className="h-3 w-3" aria-hidden="true" /> },
  cancelled: { label: 'Cancelled', className: 'bg-muted text-muted-foreground', icon: <Ban className="h-3 w-3" aria-hidden="true" /> }
};

const WAIT_LABELS: Record<string, string> = { delay: 'Waiting for a delay', schedule_task: 'Waiting for a set time', time_condition: 'Waiting for a time condition', approval: 'Waiting for an approval' };

export const StatusBadge: React.FC<{ status: ExecutionStatus }> = ({ status }) => {
  const meta = STATUS_META[status] || STATUS_META.pending;
  return <Badge className={`gap-1 ${meta.className}`}>{meta.icon}{meta.label}</Badge>;
};

const formatDuration = (ms: number | null | undefined) => {
  if (ms === null || ms === undefined) return '';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

const formatWhen = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : '');

const formatUntil = (iso: string | null) => {
  if (!iso) return 'until someone decides';
  const diff = new Date(iso).getTime() - Date.now();
  if (diff <= 0) return 'due now';
  const mins = Math.round(diff / 60_000);
  if (mins < 60) return `in ${Math.max(mins, 1)} min`;
  const hours = Math.round(mins / 60);
  return hours < 48 ? `in ${hours} h` : `in ${Math.round(hours / 24)} days`;
};

const STEP_ICON: Record<ExecutionStep['status'], React.ReactNode> = {
  completed: <CheckCircle2 className="h-4 w-4 text-green-600" aria-hidden="true" />,
  failed: <XCircle className="h-4 w-4 text-destructive" aria-hidden="true" />,
  skipped: <CircleSlash className="h-4 w-4 text-muted-foreground" aria-hidden="true" />,
  waiting: <Hourglass className="h-4 w-4 text-amber-600" aria-hidden="true" />
};
const STEP_LABEL: Record<ExecutionStep['status'], string> = { completed: 'Completed', failed: 'Failed', skipped: 'Skipped', waiting: 'Waiting' };

const StepItem: React.FC<{ step: ExecutionStep; index: number }> = ({ step, index }) => {
  const [open, setOpen] = useState(false);
  const hasOutput = step.output && Object.keys(step.output).length > 0;
  return (
    <li className="rounded-md border p-3">
      <div className="flex items-start gap-3">
        <span className="mt-0.5">{STEP_ICON[step.status]}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{index + 1}. {step.stepName}</span>
            <Badge variant="outline" className="text-xs">{step.stepType}</Badge>
            <span className="text-xs text-muted-foreground">{STEP_LABEL[step.status]}{step.duration ? ` in ${formatDuration(step.duration)}` : ''}</span>
          </div>
          {step.errorMessage && <p className="mt-1 break-words text-sm text-destructive">{step.errorMessage}</p>}
          {!step.errorMessage && step.message && <p className="mt-1 break-words text-sm text-muted-foreground">{step.message}</p>}
          {hasOutput && (
            <>
              <button type="button" className="mt-1 inline-flex min-h-[44px] items-center gap-1 text-sm text-primary underline-offset-4 hover:underline" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
                {open ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                Result
              </button>
              {open && <pre className="max-h-48 overflow-auto rounded bg-muted p-2 text-xs">{JSON.stringify(step.output, null, 2)}</pre>}
            </>
          )}
        </div>
      </div>
    </li>
  );
};

const RUNS_PAGE = 100;

export const WorkflowExecutionHistory: React.FC<WorkflowExecutionHistoryProps> = ({ workflowId }) => {
  const { toast } = useToast();
  const { confirm: confirmAction, confirmDialog } = useConfirm();
  const [executions, setExecutions] = useState<ExecutionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [timeFilter, setTimeFilter] = useState('7d');
  // which workflow (only on the all-workflows screen) and "load more" paging (the server returns 100 at a time)
  const [workflowFilter, setWorkflowFilter] = useState('all');
  const [workflowNames, setWorkflowNames] = useState<Array<{ id: string; name: string }>>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const effectiveWorkflowId = workflowId ?? (workflowFilter === 'all' ? undefined : workflowFilter);
  const [selected, setSelected] = useState<ExecutionDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const openId = useRef<string | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const rows = await workflowService.getExecutions({ workflowId: effectiveWorkflowId, status: statusFilter, timeFilter, limit: RUNS_PAGE });
      setExecutions(rows);
      setHasMore(rows.length === RUNS_PAGE);
      setError(null);
    } catch (e) {
      setError(getErrorMessage(e, 'The run history could not be loaded.'));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [effectiveWorkflowId, statusFilter, timeFilter]);

  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const rows = await workflowService.getExecutions({ workflowId: effectiveWorkflowId, status: statusFilter, timeFilter, limit: RUNS_PAGE, offset: executions.length });
      setExecutions((prev) => { const known = new Set(prev.map((e) => e.id)); return [...prev, ...rows.filter((e) => !known.has(e.id))]; });
      setHasMore(rows.length === RUNS_PAGE);
    } catch (e) {
      toast({ title: "Couldn't load more runs", description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (workflowId) return;
    workflowService.getWorkflows().then((rows) => setWorkflowNames(rows.map((w) => ({ id: String(w.id), name: w.name })))).catch(() => setWorkflowNames([]));
  }, [workflowId]);

  useEffect(() => { load(); }, [load]);

  // keep running / waiting executions fresh without a manual refresh
  const hasLive = executions.some((e) => e.status === 'running' || e.status === 'waiting');
  useEffect(() => {
    if (!hasLive) return undefined;
    const t = setInterval(() => { load(true); }, 15_000);
    return () => clearInterval(t);
  }, [hasLive, load]);

  const openDetail = async (id: string) => {
    openId.current = id;
    setSelected(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const detail = await workflowService.getExecutionDetail(id);
      if (openId.current === id) setSelected(detail);
    } catch (e) {
      if (openId.current === id) setDetailError(getErrorMessage(e, 'The run could not be loaded.'));
    } finally {
      if (openId.current === id) setDetailLoading(false);
    }
  };

  const closeDetail = () => { openId.current = null; setSelected(null); setDetailError(null); setDetailLoading(false); };

  const cancel = async (execution: Pick<ExecutionSummary, 'id' | 'workflowName' | 'status'>) => {
    const ok = await confirmAction({
      title: 'Cancel this run?',
      description: execution.status === 'waiting'
        ? `"${execution.workflowName}" is waiting. If you cancel it, the steps after the wait will not run and pending approvals are closed.`
        : `"${execution.workflowName}" is running. It stops before its next step; steps that already ran are not undone.`,
      confirmLabel: 'Cancel run',
      cancelLabel: 'Keep running',
      destructive: true
    });
    if (!ok) return;
    setCancelling(execution.id);
    try {
      await workflowService.cancelWorkflowExecution(execution.id);
      toast({ title: 'Run cancelled' });
      await load(true);
      if (openId.current === execution.id) await openDetail(execution.id);
    } catch (e) {
      toast({ title: "Couldn't cancel the run", description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
      await load(true);
    } finally {
      setCancelling(null);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <CardTitle>Run history</CardTitle>
              <CardDescription>Every run of your workflows, including runs that are waiting for a delay, a set time or an approval.</CardDescription>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              {!workflowId && workflowNames.length > 1 && (
                <div className="space-y-1.5">
                  <Label htmlFor="eh-workflow">Workflow</Label>
                  <Select value={workflowFilter} onValueChange={setWorkflowFilter}>
                    <SelectTrigger id="eh-workflow" className="h-11 w-48"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All workflows</SelectItem>
                      {workflowNames.map((w) => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="eh-status">Status</Label>
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger id="eh-status" className="h-11 w-40"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All statuses</SelectItem>
                    <SelectItem value="waiting">Waiting</SelectItem>
                    <SelectItem value="running">Running</SelectItem>
                    <SelectItem value="completed">Completed</SelectItem>
                    <SelectItem value="failed">Failed</SelectItem>
                    <SelectItem value="cancelled">Cancelled</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="eh-time">Period</Label>
                <Select value={timeFilter} onValueChange={setTimeFilter}>
                  <SelectTrigger id="eh-time" className="h-11 w-40"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1h">Last hour</SelectItem>
                    <SelectItem value="24h">Last 24 hours</SelectItem>
                    <SelectItem value="7d">Last 7 days</SelectItem>
                    <SelectItem value="30d">Last 30 days</SelectItem>
                    <SelectItem value="all">All time</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button variant="outline" className="h-11" onClick={() => load()} disabled={loading}>
                <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                Refresh
              </Button>
            </div>
          </div>
        </CardHeader>
      </Card>

      {error && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Couldn&apos;t load the run history</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">
            {error}
            <Button variant="outline" size="sm" className="h-11" onClick={() => load()}>Try again</Button>
          </AlertDescription>
        </Alert>
      )}

      {loading && executions.length === 0 && !error && (
        <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground" role="status">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> Loading runs...
        </div>
      )}

      {!loading && !error && executions.length === 0 && (
        <Card>
          <CardContent className="py-12 text-center">
            <Clock className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden="true" />
            <h3 className="text-lg font-medium">{statusFilter !== 'all' || timeFilter !== 'all' || effectiveWorkflowId ? 'No runs match your filters' : 'No runs yet'}</h3>
            <p className="text-muted-foreground">{statusFilter !== 'all' || timeFilter !== 'all' || effectiveWorkflowId ? 'Try a longer period or another status.' : 'Runs show up here as soon as a workflow starts.'}</p>
            {(statusFilter !== 'all' || timeFilter !== 'all' || (!workflowId && workflowFilter !== 'all')) && (
              <Button variant="outline" className="mt-3 h-11" onClick={() => { setStatusFilter('all'); setTimeFilter('all'); setWorkflowFilter('all'); }}>Clear filters</Button>
            )}
          </CardContent>
        </Card>
      )}

      <ul className="space-y-3">
        {executions.map((e) => (
          <li key={e.id}>
            <Card>
              <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{e.workflowName}</span>
                    <StatusBadge status={e.status} />
                    {e.ticketId && <Badge variant="outline">{e.ticketId}</Badge>}
                    {e.pendingApprovals > 0 && <Badge className="bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">{e.pendingApprovals} approval{e.pendingApprovals === 1 ? '' : 's'} pending</Badge>}
                  </div>
                  <p className="text-sm text-muted-foreground">
                    Started {formatWhen(e.startedAt)}{e.duration !== null && e.status !== 'waiting' ? ` \u00B7 ${formatDuration(e.duration)}` : ''} {'\u00B7'} {e.triggeredBy}
                  </p>
                  {e.status === 'waiting' && <p className="text-sm text-amber-700 dark:text-amber-300">Continues {formatUntil(e.resumeAt)}{e.resumeAt ? ` (${formatWhen(e.resumeAt)})` : ''}</p>}
                  {e.errorMessage && e.status !== 'completed' && <p className="break-words text-sm text-destructive">{e.errorMessage}</p>}
                </div>
                <div className="flex items-center gap-2">
                  <Button variant="outline" className="h-11" onClick={() => openDetail(e.id)}>
                    <Eye className="mr-2 h-4 w-4" aria-hidden="true" /> Details
                  </Button>
                  {e.canCancel && (
                    <Button variant="outline" className="h-11 text-destructive hover:text-destructive" onClick={() => cancel(e)} disabled={cancelling === e.id}>
                      {cancelling === e.id ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Ban className="mr-2 h-4 w-4" aria-hidden="true" />}
                      Cancel run
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>

      {executions.length > 0 && (
        <div className="flex flex-col items-center gap-2 text-center">
          <p className="text-sm text-muted-foreground" aria-live="polite">{executions.length} run{executions.length === 1 ? '' : 's'} shown{hasMore ? ', more are available' : ''}</p>
          {hasMore && <Button variant="outline" className="h-11" onClick={loadMore} disabled={loadingMore}>{loadingMore ? 'Loading...' : 'Load more runs'}</Button>}
        </div>
      )}

      <Dialog open={detailLoading || selected !== null || detailError !== null} onOpenChange={(open) => { if (!open) closeDetail(); }}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{selected ? selected.workflowName : 'Run details'}</DialogTitle>
            <DialogDescription>{selected ? `Started ${formatWhen(selected.startedAt)}` : 'Per-step results of this run'}</DialogDescription>
          </DialogHeader>

          {detailLoading && <div className="flex items-center gap-2 py-8 text-muted-foreground" role="status"><Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> Loading...</div>}
          {detailError && (
            <Alert variant="destructive"><AlertCircle className="h-4 w-4" /><AlertTitle>Couldn&apos;t load this run</AlertTitle><AlertDescription>{detailError}</AlertDescription></Alert>
          )}

          {selected && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-3">
                <StatusBadge status={selected.status} />
                {selected.ticketId && <Badge variant="outline">{selected.ticketId}</Badge>}
                {selected.duration !== null && selected.status !== 'waiting' && <span className="text-sm text-muted-foreground">{formatDuration(selected.duration)}</span>}
                {selected.canCancel && (
                  <Button variant="outline" className="ml-auto h-11 text-destructive hover:text-destructive" onClick={() => cancel(selected)} disabled={cancelling === selected.id}>
                    <Ban className="mr-2 h-4 w-4" aria-hidden="true" /> Cancel run
                  </Button>
                )}
              </div>

              {selected.errorMessage && selected.status !== 'completed' && (
                <Alert variant="destructive"><XCircle className="h-4 w-4" /><AlertTitle>{selected.status === 'cancelled' ? 'Cancelled' : 'This run failed'}</AlertTitle><AlertDescription>{selected.errorMessage}</AlertDescription></Alert>
              )}

              {selected.waits.some((w) => w.status === 'waiting' || w.status === 'claimed') && (
                <section aria-labelledby="eh-waits">
                  <h3 id="eh-waits" className="mb-2 text-sm font-semibold">Waiting</h3>
                  <ul className="space-y-2">
                    {selected.waits.filter((w) => w.status === 'waiting' || w.status === 'claimed').map((w) => (
                      <li key={w.id} className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/30">
                        <span className="font-medium">{w.nodeName}</span>: {WAIT_LABELS[w.type] || 'Waiting'}, continues {formatUntil(w.resumeAt)}{w.resumeAt ? ` (${formatWhen(w.resumeAt)})` : ''}
                        {w.lastError && <p className="mt-1 text-destructive">Last attempt failed: {w.lastError}</p>}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {selected.approvals.length > 0 && (
                <section aria-labelledby="eh-approvals">
                  <h3 id="eh-approvals" className="mb-2 text-sm font-semibold">Approvals</h3>
                  <ul className="space-y-2">
                    {selected.approvals.map((a) => (
                      <li key={a.id} className="rounded-md border p-3 text-sm">
                        <span className="font-medium">{a.title}</span>{' '}
                        <Badge variant="outline" className="capitalize">{a.status}</Badge>
                        {a.decidedByName && <span className="text-muted-foreground"> by {a.decidedByName}</span>}
                        {a.decisionComment && <p className="mt-1 text-muted-foreground">&quot;{a.decisionComment}&quot;</p>}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section aria-labelledby="eh-steps">
                <h3 id="eh-steps" className="mb-2 text-sm font-semibold">Steps</h3>
                {selected.executionSteps.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No step has finished yet.</p>
                ) : (
                  <ol className="space-y-2">
                    {selected.executionSteps.map((step, i) => (<StepItem key={step.id} step={step} index={i} />))}
                  </ol>
                )}
              </section>
            </div>
          )}
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </div>
  );
};

export default WorkflowExecutionHistory;
