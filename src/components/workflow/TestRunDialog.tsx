import React, { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, CircleSlash, Loader2, PlayCircle, XCircle } from 'lucide-react';
import { workflowService, type TestRunResult, type TestRunStep } from '@/services/WorkflowService';
import { getErrorMessage } from '@/lib/form-errors';

interface TestRunDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Definition of the canvas as it is right now (saved or not) */
  definition: Record<string, any>;
  /** Problems found by the settings checks; the test still runs but they are shown first */
  settingsProblems?: string[];
}

const FIELD_LABELS: Record<string, string> = {
  status: 'Status', priority: 'Priority', assigned_to: 'Assignee', category: 'Category', due_date: 'Due date', tags: 'Tags', team_id: 'Team', sla_due_at: 'SLA due time'
};

const show = (v: any) => (v === null || v === undefined || v === '' ? 'none' : Array.isArray(v) ? (v.length ? v.join(', ') : 'none') : String(v));

const STEP_BADGE: Record<TestRunStep['status'], { label: string; className: string; icon: React.ReactNode }> = {
  would_run: { label: 'Would run', className: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300', icon: <CheckCircle2 className="h-4 w-4 text-green-600" aria-hidden="true" /> },
  skipped: { label: 'Skipped', className: 'bg-muted text-muted-foreground', icon: <CircleSlash className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> },
  failed: { label: 'Failed', className: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300', icon: <XCircle className="h-4 w-4 text-destructive" aria-hidden="true" /> }
};

const StepRow: React.FC<{ step: TestRunStep; index: number }> = ({ step, index }) => {
  const [expanded, setExpanded] = useState(false);
  const badge = STEP_BADGE[step.status];
  const hasData = step.data && Object.keys(step.data).length > 0;
  return (
    <li className="rounded-md border p-3">
      <div className="flex items-start gap-3">
        <span className="mt-0.5">{badge.icon}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{index + 1}. {step.label}</span>
            <Badge variant="outline" className="text-xs">{step.nodeType}</Badge>
            <Badge className={`text-xs ${badge.className}`}>{badge.label}</Badge>
          </div>
          {step.message && <p className="mt-1 break-words text-sm text-muted-foreground">{step.message}</p>}
          {hasData && (
            <>
              <button
                type="button"
                className="mt-1 inline-flex min-h-[44px] items-center gap-1 text-sm text-primary underline-offset-4 hover:underline"
                onClick={() => setExpanded((e) => !e)}
                aria-expanded={expanded}
              >
                {expanded ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                Details
              </button>
              {expanded && <pre className="max-h-48 overflow-auto rounded bg-muted p-2 text-xs">{JSON.stringify(step.data, null, 2)}</pre>}
            </>
          )}
        </div>
      </div>
    </li>
  );
};

/**
 * Test run: evaluates the canvas against a sample (or real) ticket on the workflow engine without any side
 * effect. Steps report what they would do; branches follow the simulated ticket.
 */
export const TestRunDialog: React.FC<TestRunDialogProps> = ({ open, onOpenChange, definition, settingsProblems = [] }) => {
  const [source, setSource] = useState<'sample' | 'ticket'>('sample');
  const [ticketId, setTicketId] = useState('');
  const [priority, setPriority] = useState('medium');
  const [status, setStatus] = useState('open');
  const [category, setCategory] = useState('General');
  const [title, setTitle] = useState('Sample ticket');
  const [tags, setTags] = useState('');
  const [approval, setApproval] = useState<'approved' | 'rejected'>('approved');
  const [payloadText, setPayloadText] = useState('{\n  "title": "Printer is down",\n  "severity": "critical"\n}');
  const triggerType = String((definition?.nodes || []).find((n: any) => n.type === 'trigger')?.data?.config?.triggerType || '');
  const usesPayload = triggerType === 'webhook' || triggerType === 'api_call';
  let payloadError: string | null = null;
  let payload: Record<string, any> | undefined;
  if (usesPayload) {
    try { const v = JSON.parse(payloadText || '{}'); if (v && typeof v === 'object' && !Array.isArray(v)) payload = v; else payloadError = 'The payload must be a JSON object'; } catch { payloadError = 'The payload is not valid JSON'; }
  }
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<TestRunResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) { setResult(null); setError(null); }
  }, [open]);

  const run = async () => {
    if (source === 'ticket' && !ticketId.trim()) { setError('Enter the id of a ticket to test with.'); return; }
    if (payloadError) { setError(payloadError); return; }
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const out = await workflowService.testWorkflow({ definition }, {
        approvalDecision: approval,
        ...(usesPayload && payload ? { samplePayload: payload } : {}),
        ...(source === 'ticket'
          ? { ticketId: ticketId.trim() }
          : { sampleTicket: { title, priority, status, category, tags: tags.split(',').map((t) => t.trim()).filter(Boolean) } })
      });
      setResult(out);
    } catch (e) {
      setError(getErrorMessage(e, 'The test run could not be completed.'));
    } finally {
      setRunning(false);
    }
  };

  const changes = result ? Object.entries(result.ticketChanges || {}) : [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Test run</DialogTitle>
          <DialogDescription>See what this workflow would do. Nothing is changed, sent or created.</DialogDescription>
        </DialogHeader>

        {settingsProblems.length > 0 && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle>Some steps are not set up yet</AlertTitle>
            <AlertDescription>
              <ul className="list-disc pl-5">
                {settingsProblems.slice(0, 6).map((p) => (<li key={p}>{p}</li>))}
              </ul>
              {settingsProblems.length > 6 && <p className="mt-1">and {settingsProblems.length - 6} more</p>}
            </AlertDescription>
          </Alert>
        )}

        <section aria-labelledby="test-run-input" className="space-y-4">
          <h3 id="test-run-input" className="text-sm font-semibold">Ticket to test with</h3>
          <RadioGroup value={source} onValueChange={(v) => setSource(v as 'sample' | 'ticket')} className="gap-2">
            <div className="flex min-h-[44px] items-center gap-3">
              <RadioGroupItem value="sample" id="tr-sample" />
              <Label htmlFor="tr-sample" className="cursor-pointer font-normal">A sample ticket</Label>
            </div>
            <div className="flex min-h-[44px] items-center gap-3">
              <RadioGroupItem value="ticket" id="tr-ticket" />
              <Label htmlFor="tr-ticket" className="cursor-pointer font-normal">A real ticket (it is only read, never changed)</Label>
            </div>
          </RadioGroup>

          {source === 'sample' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="tr-title">Title</Label>
                <Input id="tr-title" className="h-11" value={title} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tr-category">Category</Label>
                <Input id="tr-category" className="h-11" value={category} onChange={(e) => setCategory(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tr-priority">Priority</Label>
                <Select value={priority} onValueChange={setPriority}>
                  <SelectTrigger id="tr-priority" className="h-11"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {['low', 'medium', 'high', 'critical'].map((p) => (<SelectItem key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</SelectItem>))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tr-status">Status</Label>
                <Select value={status} onValueChange={setStatus}>
                  <SelectTrigger id="tr-status" className="h-11"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {[['open', 'Open'], ['in_progress', 'In progress'], ['waiting', 'Waiting'], ['resolved', 'Resolved'], ['closed', 'Closed']].map(([v, l]) => (<SelectItem key={v} value={v}>{l}</SelectItem>))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="tr-tags">Tags</Label>
                <Input id="tr-tags" className="h-11" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="vip, hardware" />
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="tr-ticket-id">Ticket id</Label>
              <Input id="tr-ticket-id" className="h-11" value={ticketId} onChange={(e) => setTicketId(e.target.value)} placeholder="TICK-001" />
            </div>
          )}

          {usesPayload && (
            <div className="space-y-1.5">
              <Label htmlFor="tr-payload">Request body the {triggerType === 'webhook' ? 'webhook' : 'API call'} delivers (JSON)</Label>
              <Textarea id="tr-payload" rows={5} className="font-mono text-sm" value={payloadText} onChange={(e) => setPayloadText(e.target.value)} aria-invalid={Boolean(payloadError)} />
              {payloadError ? <p role="alert" className="text-sm text-destructive">{payloadError}</p> : <p className="text-sm text-muted-foreground">Steps read it as {'{{payload.title}}'}.</p>}
            </div>
          )}

          <div className="space-y-2">
            <p className="text-sm font-medium">If a step asks for approval, assume it is</p>
            <RadioGroup value={approval} onValueChange={(v) => setApproval(v as 'approved' | 'rejected')} className="flex flex-wrap gap-6">
              <div className="flex min-h-[44px] items-center gap-3">
                <RadioGroupItem value="approved" id="tr-approved" />
                <Label htmlFor="tr-approved" className="cursor-pointer font-normal">Approved</Label>
              </div>
              <div className="flex min-h-[44px] items-center gap-3">
                <RadioGroupItem value="rejected" id="tr-rejected" />
                <Label htmlFor="tr-rejected" className="cursor-pointer font-normal">Rejected</Label>
              </div>
            </RadioGroup>
          </div>

          <Button className="h-11" onClick={run} disabled={running}>
            {running ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <PlayCircle className="mr-2 h-4 w-4" aria-hidden="true" />}
            {running ? 'Running the test...' : result ? 'Run the test again' : 'Run the test'}
          </Button>
        </section>

        {error && (
          <Alert variant="destructive" aria-live="polite">
            <XCircle className="h-4 w-4" />
            <AlertTitle>The test could not run</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {result && (
          <section aria-labelledby="test-run-results" aria-live="polite" className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="test-run-results" className="text-sm font-semibold">Result</h3>
              {result.success
                ? <Badge className="bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300">Would complete</Badge>
                : <Badge variant="destructive">Would fail</Badge>}
              <span className="text-sm text-muted-foreground">
                {result.steps.length} {result.steps.length === 1 ? 'step' : 'steps'} in {result.durationMs} ms
                {result.ticketSource === 'sample' ? ', sample ticket' : result.ticketSource === 'ticket' ? ', real ticket' : ''}
              </span>
            </div>

            {!result.success && result.error && (
              <Alert variant="destructive">
                <XCircle className="h-4 w-4" />
                <AlertTitle>{result.failedNodeLabel ? `"${result.failedNodeLabel}" would fail` : 'The workflow would fail'}</AlertTitle>
                <AlertDescription>{result.error}</AlertDescription>
              </Alert>
            )}

            {result.issues.length > 0 && (
              <Alert>
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle>Problems found</AlertTitle>
                <AlertDescription>
                  <ul className="list-disc pl-5">
                    {result.issues.map((i, n) => (<li key={`${i.nodeId}-${n}`}>{i.message}</li>))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}

            {result.steps.length > 0 && (
              <ol className="space-y-2" aria-label="Steps of the test run">
                {result.steps.map((step, index) => (<StepRow key={`${step.nodeId}-${index}`} step={step} index={index} />))}
              </ol>
            )}

            <div>
              <h4 className="mb-2 text-sm font-semibold">What would change on the ticket</h4>
              {changes.length === 0 ? (
                <p className="text-sm text-muted-foreground">No ticket fields would change.</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {changes.map(([field, c]) => (
                    <li key={field}><span className="font-medium">{FIELD_LABELS[field] || field}:</span> {show(c.from)} <span aria-hidden="true">&rarr;</span><span className="sr-only">to</span> {show(c.to)}</li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default TestRunDialog;
