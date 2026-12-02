import React, { useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { CheckCircle2, Circle, Lightbulb, PartyPopper, Settings } from 'lucide-react';
import { useCustomFieldsStatus } from './useCustomFieldsStatus';

const Status = ({ ok, children }) => (
  <li className={`flex items-center gap-2 text-sm ${ok ? 'text-green-700 dark:text-green-400' : 'text-muted-foreground'}`}>
    {ok ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : <Circle className="h-4 w-4" aria-hidden="true" />}{children}
  </li>
);

const STEP_TITLES = ['Welcome', 'System status', 'Creating workflows', 'Done'];

/** Four-step walk-through of custom field workflows, with the live status of the engine in step 2. */
const CustomFieldsWorkflowTutorial = ({ onComplete }) => {
  const [step, setStep] = useState(0);
  const { status, loading, error } = useCustomFieldsStatus();
  const cap = status?.capabilities || {};
  const health = status?.health || {};

  const content = [
    (
      <div key="welcome" className="space-y-4">
        <h3 className="flex items-center gap-2 text-xl font-semibold"><Lightbulb className="h-5 w-5" aria-hidden="true" />Custom field workflows</h3>
        <p className="text-muted-foreground">Use your own ticket fields in workflow conditions, with comparisons that understand the type of each field.</p>
        <ul className="space-y-1 text-sm">
          <li>Custom field conditions in workflows</li><li>Type-aware field evaluation</li><li>Enhanced audit trail</li><li>Works alongside your existing workflows</li>
        </ul>
      </div>
    ),
    (
      <div key="status" className="space-y-4">
        <h3 className="flex items-center gap-2 text-xl font-semibold"><Settings className="h-5 w-5" aria-hidden="true" />Current system status</h3>
        {loading ? <Skeleton className="h-32 w-full" /> : error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : (
          <div className="grid gap-6 sm:grid-cols-2">
            <ul className="space-y-1">
              <Status ok={status?.enhancedSystemEnabled}>Enhanced system {status?.enhancedSystemEnabled ? 'enabled' : 'disabled'}</Status>
              <Status ok={cap.customFields}>Custom fields</Status>
              <Status ok={cap.typeAwareEvaluation}>Type-aware evaluation</Status>
              <Status ok={cap.enhancedAuditTrail}>Enhanced audit trail</Status>
              <Status ok={cap.fallbackSupport}>Fallback support</Status>
            </ul>
            <ul className="space-y-1">
              <Status ok={health.overall}>Overall health: {health.overall ? 'healthy' : 'needs attention'}</Status>
              <Status ok={health.originalSystem?.healthy}>Original system</Status>
              <Status ok={health.enhancedSystem?.healthy}>Enhanced system</Status>
            </ul>
          </div>
        )}
      </div>
    ),
    (
      <div key="create" className="space-y-4">
        <h3 className="text-xl font-semibold">How to create a custom field workflow</h3>
        <ol className="list-decimal space-y-3 pl-5 text-sm">
          <li><strong>Turn on the enhanced system</strong> in this tab, under Enhanced workflow system.</li>
          <li><strong>Add a condition on a custom field.</strong> In the Unified builder choose Custom field as the field, then pick the field and a check that fits its type.</li>
          <li><strong>Test it.</strong> Use Test run with a sample ticket, then check which workflows use each field under Field usage.</li>
        </ol>
        <div className="grid gap-4 text-sm sm:grid-cols-2">
          <div><strong>Text fields</strong><ul className="mt-1 text-muted-foreground"><li>Contains, does not contain</li><li>Starts with, ends with</li><li>Is empty, is not empty</li></ul></div>
          <div><strong>Number fields</strong><ul className="mt-1 text-muted-foreground"><li>Greater than, less than</li><li>Equals, does not equal</li><li>At least, at most</li></ul></div>
        </div>
      </div>
    ),
    (
      <div key="done" className="space-y-4 py-6 text-center">
        <PartyPopper className="mx-auto h-10 w-10 text-primary" aria-hidden="true" />
        <h3 className="text-xl font-semibold">You are ready</h3>
        <p className="text-muted-foreground">Build a workflow that uses your custom fields.</p>
        <Button className="min-h-[44px]" onClick={onComplete}>Start building</Button>
      </div>
    )
  ];

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <ol className="flex flex-wrap gap-2" aria-label="Tutorial steps">
        {STEP_TITLES.map((title, i) => (
          <li key={title} aria-current={i === step ? 'step' : undefined} className={`rounded-full px-3 py-1 text-sm ${i === step ? 'bg-primary text-primary-foreground' : i < step ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'}`}>
            {i + 1}. {title}
          </li>
        ))}
      </ol>
      <Card><CardContent className="min-h-[16rem] pt-6">{content[step]}</CardContent></Card>
      <div className="flex justify-between">
        <Button variant="outline" className="min-h-[44px]" disabled={step === 0} onClick={() => setStep(step - 1)}>Previous</Button>
        {step < STEP_TITLES.length - 1 && <Button className="min-h-[44px]" onClick={() => setStep(step + 1)}>Next</Button>}
      </div>
    </div>
  );
};

export default CustomFieldsWorkflowTutorial;
