import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { integrationsService, prepareFields, type Integration, type QuickAction } from '@/services/integrationsService';
import { ActionFields, withDefaults } from './ActionFields';

const QuickAction = ({ integration, action, canRun }: { integration: Integration; action: QuickAction; canRun: boolean }) => {
  const [values, setValues] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const resolved = withDefaults(action.fields, values);
  const missing = action.fields.some((f) => f.required && !resolved[f.name]?.trim());

  const run = async () => {
    setRunning(true);
    setResult(null);
    try {
      await integrationsService.execute(integration.id, action.name, prepareFields(action.fields, resolved));
      setResult({ ok: true, message: action.sendsMessage ? 'Sent. Check the destination.' : 'Done.' });
    } catch (error) {
      setResult({ ok: false, message: error instanceof Error ? error.message : 'The action failed' });
    } finally {
      setRunning(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{action.label}</CardTitle>
        {action.sendsMessage && <CardDescription>Sends a real message to the connected service.</CardDescription>}
      </CardHeader>
      <CardContent className="space-y-4">
        {action.fields.length > 0 && (
          <ActionFields idPrefix={`${integration.id}-${action.name}`} fields={action.fields} values={resolved} onChange={(n, v) => setValues((p) => ({ ...p, [n]: v }))} disabled={!canRun} />
        )}
        <Button type="button" className="min-h-11" onClick={run} disabled={!canRun || running || missing}>
          {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
          {running ? 'Running' : 'Run'}
        </Button>
        <div role="status" aria-live="polite" className="min-h-5">
          {result && (
            <p className={cn('flex items-start gap-2 text-sm', result.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive')}>
              {result.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
              <span>{result.message}</span>
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
};

export const QuickActionsPanel = ({ integration, canRun }: { integration: Integration; canRun: boolean }) => {
  if (integration.status !== 'connected') {
    return <p className="text-sm text-muted-foreground">Connect {integration.name} to run actions.</p>;
  }
  if (integration.quickActions.length === 0) {
    return <p className="text-sm text-muted-foreground">{integration.name} has no manual actions. It is used by notifications, ticket actions and workflows.</p>;
  }
  return (
    <div className="space-y-4">
      {integration.quickActions.map((action) => (
        <QuickAction key={action.name} integration={integration} action={action} canRun={canRun} />
      ))}
    </div>
  );
};
