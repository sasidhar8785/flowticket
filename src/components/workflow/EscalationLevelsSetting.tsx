import React, { useContext, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import AuthContext from '@/contexts/AuthContext';
import { isTenantAdmin } from '@/lib/permissions';
import { useToast } from '@/hooks/use-toast';
import { workflowInboundService, type EscalationLevelKey, type EscalationLevelMap } from '@/services/workflowInboundService';
import { getErrorMessage } from '@/lib/form-errors';

const LEVELS: Array<{ key: EscalationLevelKey; label: string; hint: string }> = [
  { key: 'L1', label: 'L1 - Team lead', hint: 'Default: the manager of the assignee team' },
  { key: 'L2', label: 'L2 - Manager', hint: 'Default: a user titled Manager, else the team manager' },
  { key: 'L3', label: 'L3 - Director', hint: 'Default: a user titled Director, else a workspace admin' },
  { key: 'L4', label: 'L4 - Executive', hint: 'Default: a user titled Executive or Chief, else a workspace admin' }
];
const TOKEN_RE = /^(team_manager|role:(agent|tenant_admin|global_admin)|[^\s@]+@[^\s@]+\.[^\s@]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const split = (v: string) => v.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);

/** Who "Escalate ticket" means by level L1 to L4. Empty rows use the defaults. Only workspace admins can change it. */
export const EscalationLevelsSetting: React.FC = () => {
  const auth = useContext(AuthContext);
  const canChange = isTenantAdmin(auth?.user?.role);
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [values, setValues] = useState<Record<EscalationLevelKey, string>>({ L1: '', L2: '', L3: '', L4: '' });

  const apply = (map: EscalationLevelMap) => setValues({ L1: (map.L1 || []).join(', '), L2: (map.L2 || []).join(', '), L3: (map.L3 || []).join(', '), L4: (map.L4 || []).join(', ') });
  const load = () => {
    setLoading(true); setFailed(false);
    workflowInboundService.getWorkflowSettings().then((s) => apply(s.escalationLevels)).catch(() => setFailed(true)).finally(() => setLoading(false));
  };
  useEffect(load, []);

  const errors: Partial<Record<EscalationLevelKey, string>> = {};
  for (const l of LEVELS) {
    const items = split(values[l.key]);
    if (items.length > 5) errors[l.key] = 'At most 5 entries';
    else if (items.some((t) => !TOKEN_RE.test(t))) errors[l.key] = 'Use user emails, "team_manager" or "role:tenant_admin"';
  }
  const invalid = Object.keys(errors).length > 0;

  const save = async () => {
    setSaving(true);
    try {
      const body: EscalationLevelMap = {};
      for (const l of LEVELS) { const items = split(values[l.key]); if (items.length) body[l.key] = items; }
      const saved = await workflowInboundService.updateWorkflowSettings({ escalationLevels: body });
      apply(saved.escalationLevels);
      toast({ title: 'Escalation levels saved' });
    } catch (e) {
      toast({ title: "Couldn't save the escalation levels", description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <Skeleton className="h-40 w-full" aria-label="Loading" />;
  if (failed) return <Alert variant="destructive"><AlertDescription className="flex items-center justify-between gap-3">Couldn&apos;t load the escalation levels. <Button variant="outline" className="h-11" onClick={load}>Retry</Button></AlertDescription></Alert>;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Decides who a ticket goes to when a workflow escalates it to a level and names no person or team. The first entry that is an active member other than the current assignee wins. Leave a level empty to use the default.
      </p>
      {LEVELS.map((l) => (
        <div key={l.key} className="space-y-1">
          <Label htmlFor={`esc-${l.key}`}>{l.label}</Label>
          <Input id={`esc-${l.key}`} className="h-11" value={values[l.key]} disabled={!canChange || saving} placeholder="user@example.com, team_manager, role:tenant_admin" aria-invalid={Boolean(errors[l.key])}
            onChange={(e) => setValues({ ...values, [l.key]: e.target.value })} />
          {errors[l.key] ? <p className="text-sm text-destructive">{errors[l.key]}</p> : <p className="text-sm text-muted-foreground">{l.hint}</p>}
        </div>
      ))}
      {canChange ? <Button className="h-11" onClick={save} disabled={saving || invalid}>{saving ? 'Saving...' : 'Save escalation levels'}</Button>
        : <p className="text-sm text-muted-foreground">Only workspace admins can change this.</p>}
    </div>
  );
};

export default EscalationLevelsSetting;
