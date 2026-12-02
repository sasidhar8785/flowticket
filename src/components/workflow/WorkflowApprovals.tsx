import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { workflowService, type WorkflowApproval } from '@/services/WorkflowService';
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { getErrorMessage } from '@/lib/form-errors';

const STATUS_STYLE: Record<WorkflowApproval['status'], string> = {
  pending: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  approved: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
  rejected: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  expired: 'bg-muted text-muted-foreground',
  cancelled: 'bg-muted text-muted-foreground'
};

interface WorkflowApprovalsProps {
  /** Called with the number of pending approvals the user can decide (for the tab badge) */
  onPendingCount?: (count: number) => void;
}

/** Approvals requested by "Request approval" workflow steps: the paused run continues when someone decides. */
export const WorkflowApprovals: React.FC<WorkflowApprovalsProps> = ({ onPendingCount }) => {
  const { toast } = useToast();
  const [items, setItems] = useState<WorkflowApproval[]>([]);
  const [filter, setFilter] = useState<'pending' | 'all'>('pending');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [decision, setDecision] = useState<{ approval: WorkflowApproval; value: 'approved' | 'rejected' } | null>(null);
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const rows = await workflowService.getApprovals(filter);
      setItems(rows);
      setError(null);
      if (filter === 'pending') onPendingCount?.(rows.filter((r) => r.canDecide).length);
    } catch (e) {
      setError(getErrorMessage(e, 'Approvals could not be loaded.'));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [filter, onPendingCount]);

  useEffect(() => { load(); }, [load]);

  const openDecision = (approval: WorkflowApproval, value: 'approved' | 'rejected') => { setDecision({ approval, value }); setComment(''); };

  const submit = async () => {
    if (!decision) return;
    setSaving(true);
    try {
      await workflowService.decideApproval(decision.approval.id, decision.value, comment);
      toast({ title: decision.value === 'approved' ? 'Approved' : 'Rejected', description: 'The workflow continues now.' });
      setDecision(null);
      await load(true);
    } catch (e) {
      toast({ title: "Couldn't save your decision", description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
      await load(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <CardTitle>Approvals</CardTitle>
              <CardDescription>Workflow steps that wait for a decision. You see the requests you are an approver for (admins see all).</CardDescription>
            </div>
            <div className="flex items-end gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="ap-filter">Show</Label>
                <Select value={filter} onValueChange={(v) => setFilter(v as 'pending' | 'all')}>
                  <SelectTrigger id="ap-filter" className="h-11 w-44"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pending">Waiting for a decision</SelectItem>
                    <SelectItem value="all">All requests</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button variant="outline" className="h-11" onClick={() => load()} disabled={loading}>
                <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" /> Refresh
              </Button>
            </div>
          </div>
        </CardHeader>
      </Card>

      {error && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Couldn&apos;t load approvals</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">{error}<Button variant="outline" size="sm" className="h-11" onClick={() => load()}>Try again</Button></AlertDescription>
        </Alert>
      )}

      {loading && items.length === 0 && !error && (
        <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground" role="status"><Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> Loading approvals...</div>
      )}

      {!loading && !error && items.length === 0 && (
        <Card>
          <CardContent className="py-12 text-center">
            <ShieldCheck className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden="true" />
            <h3 className="text-lg font-medium">{filter === 'pending' ? 'Nothing is waiting for you' : 'No approval requests yet'}</h3>
            <p className="text-muted-foreground">Add a &quot;Request approval&quot; step to a workflow and requests will appear here.</p>
          </CardContent>
        </Card>
      )}

      <ul className="space-y-3">
        {items.map((a) => (
          <li key={a.id}>
            <Card>
              <CardContent className="flex flex-wrap items-start justify-between gap-4 py-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{a.title}</span>
                    <Badge className={`capitalize ${STATUS_STYLE[a.status]}`}>{a.status === 'pending' ? 'Waiting' : a.status}</Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {a.workflowName ? `${a.workflowName} · ` : ''}Requested {new Date(a.createdAt).toLocaleString()}
                    {a.expiresAt && a.status === 'pending' ? ` · decide by ${new Date(a.expiresAt).toLocaleString()}` : ''}
                  </p>
                  {a.ticketId && (
                    <p className="text-sm">Ticket <Link className="font-medium text-primary underline-offset-4 hover:underline" to={`/tickets/${a.ticketId}`}>{a.ticketId}</Link>{a.ticketTitle ? `: ${a.ticketTitle}` : ''}</p>
                  )}
                  {a.message && <p className="whitespace-pre-wrap break-words text-sm">{a.message}</p>}
                  {a.status !== 'pending' && (a.decidedByName || a.decisionComment) && (
                    <p className="text-sm text-muted-foreground">{a.decidedByName ? `Decided by ${a.decidedByName}` : 'Closed'}{a.decisionComment ? `: "${a.decisionComment}"` : ''}</p>
                  )}
                </div>
                {a.status === 'pending' && a.canDecide && (
                  <div className="flex gap-2">
                    <Button className="h-11" onClick={() => openDecision(a, 'approved')}><CheckCircle2 className="mr-2 h-4 w-4" aria-hidden="true" />Approve</Button>
                    <Button variant="outline" className="h-11 text-destructive hover:text-destructive" onClick={() => openDecision(a, 'rejected')}><XCircle className="mr-2 h-4 w-4" aria-hidden="true" />Reject</Button>
                  </div>
                )}
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>

      <Dialog open={decision !== null} onOpenChange={(open) => { if (!open && !saving) setDecision(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{decision?.value === 'approved' ? 'Approve this request?' : 'Reject this request?'}</DialogTitle>
            <DialogDescription>
              {decision?.value === 'approved'
                ? 'The workflow continues with the steps after this approval.'
                : 'Depending on how the workflow was set up, the steps after this approval are skipped or the run fails. This can\'t be undone.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="ap-comment">Comment (optional)</Label>
            <Textarea id="ap-comment" value={comment} maxLength={1000} onChange={(e) => setComment(e.target.value)} placeholder="Add a note for the ticket history" rows={3} />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" className="h-11" onClick={() => setDecision(null)} disabled={saving}>Cancel</Button>
            <Button
              className={`h-11 ${decision?.value === 'rejected' ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90' : ''}`}
              onClick={submit}
              disabled={saving}
            >
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {decision?.value === 'approved' ? 'Approve' : 'Reject'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default WorkflowApprovals;
