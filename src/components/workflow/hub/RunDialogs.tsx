import React, { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Loader2, Play } from 'lucide-react';
import { workflowService } from '@/services/WorkflowService';
import { WorkflowExecutionHistory } from '../WorkflowExecutionHistory';
import { getErrorMessage } from '@/lib/form-errors';

interface RunOnTicketDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workflowId: string | null;
  workflowName?: string;
  onStarted?: (executionId: string | undefined, status: string) => void;
}

const TICKET_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/** Runs a saved workflow for real, optionally against one ticket of this workspace. */
export const RunOnTicketDialog: React.FC<RunOnTicketDialogProps> = ({ open, onOpenChange, workflowId, workflowName, onStarted }) => {
  const [ticketId, setTicketId] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ status: string; executionId?: string } | null>(null);

  const trimmed = ticketId.trim();
  const invalid = trimmed !== '' && !TICKET_ID.test(trimmed);

  const run = async () => {
    if (!workflowId || invalid) return;
    setRunning(true);
    setError(null);
    setOutcome(null);
    try {
      const res = await workflowService.executeWorkflow(workflowId, { trigger: 'manual', ...(trimmed ? { ticket: { id: trimmed } } : {}) });
      setOutcome({ status: res.status, executionId: res.id });
      onStarted?.(res.id, res.status);
    } catch (e) {
      setError(getErrorMessage(e, 'The workflow could not be run.'));
    } finally {
      setRunning(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { setOutcome(null); setError(null); } onOpenChange(o); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Run {workflowName ? `"${workflowName}"` : 'workflow'}</DialogTitle>
          <DialogDescription>This runs the saved workflow now and changes real data. Use Test run first to see what would happen.</DialogDescription>
        </DialogHeader>
        {!workflowId ? (
          <Alert><AlertTitle>Save first</AlertTitle><AlertDescription>Save the workflow, then run it.</AlertDescription></Alert>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="run-ticket-id">Ticket id (optional)</Label>
              <Input id="run-ticket-id" className="h-11" value={ticketId} placeholder="For example TICK-1129, or leave empty" onChange={(e) => setTicketId(e.target.value)} aria-invalid={invalid} />
              {invalid
                ? <p role="alert" className="text-sm text-destructive">That is not a ticket id. Use the id shown on the ticket, such as TICK-1129.</p>
                : <p className="text-sm text-muted-foreground">Steps that change a ticket need one. Leave it empty for workflows that do not.</p>}
            </div>
            {error && <Alert variant="destructive"><AlertTitle>The run failed</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
            {outcome && (
              <Alert>
                <AlertTitle>{outcome.status === 'waiting' ? 'Started and waiting' : 'Finished'}</AlertTitle>
                <AlertDescription>{outcome.status === 'waiting' ? 'It continues after a delay, a set time or an approval.' : 'Every step completed.'} Open the run history for step details.</AlertDescription>
              </Alert>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" className="min-h-[44px]" onClick={() => onOpenChange(false)}>Close</Button>
          <Button className="min-h-[44px]" disabled={!workflowId || running || invalid} onClick={run}>
            {running ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Play className="mr-2 h-4 w-4" aria-hidden="true" />}
            {running ? 'Running' : 'Run now'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

interface RunsDialogProps { open: boolean; onOpenChange: (open: boolean) => void; workflowId: string | null; workflowName?: string }

/** Run history of one workflow (same list as the hub's Runs tab, filtered). */
export const WorkflowRunsDialog: React.FC<RunsDialogProps> = ({ open, onOpenChange, workflowId, workflowName }) => (
  <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Runs{workflowName ? ` of "${workflowName}"` : ''}</DialogTitle>
        <DialogDescription>Every run with the result of each step.</DialogDescription>
      </DialogHeader>
      {workflowId ? <WorkflowExecutionHistory workflowId={workflowId} /> : <p className="text-sm text-muted-foreground">Save the workflow to see its runs.</p>}
    </DialogContent>
  </Dialog>
);
