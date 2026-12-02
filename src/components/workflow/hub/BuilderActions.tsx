import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { History, Play, TestTube } from 'lucide-react';
import { TestRunDialog } from '../TestRunDialog';
import { RunOnTicketDialog, WorkflowRunsDialog } from './RunDialogs';
import { isSavedId } from './persist';
import { validateDefinition } from './definitions';

interface BuilderActionsProps {
  /** The definition as drawn right now (saved or not). Called when a dialog opens. */
  getDefinition: () => Record<string, any>;
  workflowId?: string | null;
  workflowName?: string;
  className?: string;
  /** Show only some of the actions (a canvas that has its own test button). */
  only?: Array<'test' | 'run' | 'history'>;
}

/** Test run (dry run on the engine), run for real, and the run history: the same three actions for every builder. */
export const BuilderActions: React.FC<BuilderActionsProps> = ({ getDefinition, workflowId, workflowName, className, only }) => {
  const show = (k: 'test' | 'run' | 'history') => !only || only.includes(k);
  const [testOpen, setTestOpen] = useState(false);
  const [runOpen, setRunOpen] = useState(false);
  const [runsOpen, setRunsOpen] = useState(false);
  const [definition, setDefinition] = useState<Record<string, any>>({});
  const saved = isSavedId(workflowId) ? workflowId : null;

  return (
    <div className={className ?? 'flex flex-wrap items-center gap-2'} data-testid="builder-actions">
      {show('test') && <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => { setDefinition(getDefinition()); setTestOpen(true); }}>
        <TestTube className="mr-2 h-4 w-4" aria-hidden="true" />Test run
      </Button>}
      {show('run') && <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setRunOpen(true)} disabled={!saved} title={saved ? undefined : 'Save the workflow first'}>
        <Play className="mr-2 h-4 w-4" aria-hidden="true" />Run on a ticket
      </Button>}
      {show('history') && <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setRunsOpen(true)} disabled={!saved} title={saved ? undefined : 'Save the workflow first'}>
        <History className="mr-2 h-4 w-4" aria-hidden="true" />Run history
      </Button>}
      <TestRunDialog open={testOpen} onOpenChange={setTestOpen} definition={definition} settingsProblems={validateDefinition(definition as any)} />
      <RunOnTicketDialog open={runOpen} onOpenChange={setRunOpen} workflowId={saved} workflowName={workflowName} />
      <WorkflowRunsDialog open={runsOpen} onOpenChange={setRunsOpen} workflowId={saved} workflowName={workflowName} />
    </div>
  );
};
