import React, { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Plug, Settings as SettingsIcon } from 'lucide-react';
import { workflowService } from '@/services/WorkflowService';
import { WorkflowSettingsDialog } from '../WorkflowSettingsDialog';
import { CustomScriptsSetting } from '../CustomScriptsSetting';
import { EscalationLevelsSetting } from '../EscalationLevelsSetting';
import { WebhookTriggerPanel, ApiTriggerPanel } from '../nodes/InboundTriggerPanel';
import { getErrorMessage } from '@/lib/form-errors';

interface Picked { id: string; name: string; triggerType: string }

/** Workflow settings: editor preferences, custom scripts, and the inbound address of webhook / API workflows. */
export const SettingsPanel: React.FC = () => {
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [options, setOptions] = useState<Picked[]>([]);
  const [selected, setSelected] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const all = await workflowService.getWorkflows();
        const full = await Promise.all(all.map(async (w) => {
          try { const d: any = await workflowService.getWorkflow(w.id!); return { id: w.id!, name: w.name, triggerType: String(d?.definition?.triggerType || '') }; }
          catch { return { id: w.id!, name: w.name, triggerType: '' }; }
        }));
        if (!cancelled) { setOptions(full.filter((w) => w.triggerType === 'webhook' || w.triggerType === 'api_call')); setError(null); }
      } catch (e) {
        if (!cancelled) setError(getErrorMessage(e, 'Could not load workflows.'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const picked = options.find((o) => o.id === selected);

  return (
    <div className="space-y-6" data-testid="hub-settings">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Builder preferences</CardTitle>
          <CardDescription>Auto-save, grid and run time limit of the drag-and-drop canvases. Stored in this browser.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="outline" className="min-h-[44px]" onClick={() => setPrefsOpen(true)}><SettingsIcon className="mr-2 h-4 w-4" aria-hidden="true" />Open preferences</Button>
          <WorkflowSettingsDialog open={prefsOpen} onOpenChange={setPrefsOpen} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Custom scripts</CardTitle>
          <CardDescription>Whether workflows of this workspace may run the Run custom script action.</CardDescription>
        </CardHeader>
        <CardContent><CustomScriptsSetting /></CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Escalation levels</CardTitle>
          <CardDescription>Who the Escalate ticket action means by L1 team lead, L2 manager, L3 director and L4 executive.</CardDescription>
        </CardHeader>
        <CardContent><EscalationLevelsSetting /></CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Inbound triggers</CardTitle>
          <CardDescription>Webhook workflows have a signed address. API workflows are started with an API key that has the workflows:run scope.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading && <Skeleton className="h-10 w-full" />}
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          {!loading && !error && options.length === 0 && <p className="text-sm text-muted-foreground">No workflow starts from a webhook or an API call yet. Choose that trigger in a builder, save, and its address appears here.</p>}
          {options.length > 0 && (
            <div className="max-w-md space-y-1.5">
              <Label htmlFor="inbound-workflow">Workflow</Label>
              <Select value={selected} onValueChange={setSelected}>
                <SelectTrigger id="inbound-workflow" className="h-11"><SelectValue placeholder="Choose a workflow" /></SelectTrigger>
                <SelectContent>{options.map((o) => <SelectItem key={o.id} value={o.id}>{o.name} ({o.triggerType === 'webhook' ? 'webhook' : 'API call'})</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {picked?.triggerType === 'webhook' && <WebhookTriggerPanel workflowId={picked.id} id={`settings-${picked.id}`} />}
          {picked?.triggerType === 'api_call' && <ApiTriggerPanel workflowId={picked.id} id={`settings-${picked.id}`} />}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg"><Plug className="h-5 w-5" aria-hidden="true" />Related settings</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button asChild variant="outline" className="min-h-[44px]"><Link to="/settings/api-keys">API keys</Link></Button>
          <Button asChild variant="outline" className="min-h-[44px]"><Link to="/settings/webhooks">Webhooks</Link></Button>
          <Button asChild variant="outline" className="min-h-[44px]"><Link to="/settings/integrations">Integrations</Link></Button>
          <Button asChild variant="outline" className="min-h-[44px]"><Link to="/settings/custom-fields">Custom fields</Link></Button>
        </CardContent>
      </Card>
    </div>
  );
};
