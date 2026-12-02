import React, { useCallback, useContext, useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import AuthContext from '@/contexts/AuthContext';
import { isTenantAdmin } from '@/lib/permissions';
import { useToast } from '@/hooks/use-toast';
import { workflowInboundService } from '@/services/workflowInboundService';
import { getErrorMessage } from '@/lib/form-errors';

/** null while loading, undefined after a failed load. With `active` false nothing is requested (enabled stays null). */
export function useCustomScriptsEnabled(active = true) {
  const [enabled, setEnabled] = useState<boolean | null | undefined>(null);
  const reload = useCallback(() => {
    setEnabled(null);
    workflowInboundService.getWorkflowSettings().then((s) => setEnabled(s.customScriptsEnabled)).catch(() => setEnabled(undefined));
  }, []);
  useEffect(() => { if (active) reload(); }, [active, reload]);
  return { enabled, setEnabled, reload };
}

/**
 * Workspace switch for the "Run custom script" action, with the risk spelled out. Place it in the workflow settings.
 * Only workspace admins can change it; everyone else sees the current state.
 */
export const CustomScriptsSetting: React.FC = () => {
  const auth = useContext(AuthContext);
  const canChange = isTenantAdmin(auth?.user?.role);
  const { toast } = useToast();
  const { enabled, setEnabled, reload } = useCustomScriptsEnabled();
  const [saving, setSaving] = useState(false);

  const change = async (next: boolean) => {
    setSaving(true);
    try {
      const saved = await workflowInboundService.updateWorkflowSettings({ customScriptsEnabled: next });
      setEnabled(saved.customScriptsEnabled);
      toast({ title: saved.customScriptsEnabled ? 'Custom scripts are on' : 'Custom scripts are off' });
    } catch (e) {
      toast({ title: "Couldn't change the setting", description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-labelledby="custom-scripts-heading" className="space-y-3 rounded-lg border bg-card p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h3 id="custom-scripts-heading" className="text-base font-semibold">Custom scripts</h3>
          <p className="text-sm text-muted-foreground">
            Lets workflows run short JavaScript snippets (the &quot;Run custom script&quot; action). Off by default.
          </p>
        </div>
        {enabled === null ? (
          <Skeleton className="h-6 w-11 rounded-full" aria-label="Loading" />
        ) : enabled === undefined ? (
          <Button variant="outline" className="h-11" onClick={reload}>Retry</Button>
        ) : (
          <div className="flex min-h-[44px] items-center gap-2">
            <Switch id="custom-scripts-switch" checked={enabled} disabled={!canChange || saving} onCheckedChange={change} aria-label="Allow custom scripts in workflows" />
            <Label htmlFor="custom-scripts-switch" className="text-sm">{enabled ? 'On' : 'Off'}</Label>
          </div>
        )}
      </div>
      {enabled === undefined && <p role="alert" className="text-sm text-destructive">The setting could not be loaded.</p>}
      {enabled !== null && enabled !== undefined && !canChange && <p className="text-sm text-muted-foreground">Only workspace admins can change this.</p>}
      <div className="flex gap-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p>
          Scripts run in a restricted sandbox with a time limit, no network, no file access and no access to the server process.
          They can still read the ticket data of the run and decide what the workflow does next, so enable them only if the people
          who can edit workflows are trusted. Everything a script returns is logged in the run history.
        </p>
      </div>
    </section>
  );
};

export default CustomScriptsSetting;
