import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Cloud, Loader2, Pencil, Play, Plug, Plus, RefreshCw, Square, Trash2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { cmdbService } from '@/services/CMDBService';

type ProviderType = 'aws' | 'azure' | 'gcp';

interface CloudProvider {
  id: string;
  name: string;
  provider_type: ProviderType;
  enabled: boolean;
  configured: boolean;
  status: string;
  last_discovery: string | null;
  assets_found: number;
  credentials_summary?: Record<string, string | boolean | null>;
}

interface DiscoveryJob {
  id: string;
  provider_id: string;
  provider_name: string | null;
  provider_type: ProviderType | null;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  started_at: string;
  completed_at: string | null;
  assets_discovered: number;
  assets_created: number;
  assets_updated: number;
  errors: number;
  progress: number;
  error_log?: Array<{ error: string }> | null;
}

interface FieldDef {
  key: string;
  label: string;
  placeholder?: string;
  secret?: boolean;
  multiline?: boolean;
  help?: string;
}

const PROVIDERS: Record<ProviderType, { label: string; fields: FieldDef[]; hint: string }> = {
  azure: {
    label: 'Azure',
    hint: 'Create a service principal with the Reader role on the subscription, then paste its details here.',
    fields: [
      { key: 'subscription_id', label: 'Subscription ID', placeholder: '00000000-0000-0000-0000-000000000000' },
      { key: 'tenant_id', label: 'Directory (tenant) ID', placeholder: '00000000-0000-0000-0000-000000000000' },
      { key: 'client_id', label: 'Application (client) ID', placeholder: '00000000-0000-0000-0000-000000000000' },
      { key: 'client_secret', label: 'Client secret', secret: true },
    ],
  },
  aws: {
    label: 'AWS',
    hint: 'Use an IAM user with read-only access to EC2, RDS and S3 (the ReadOnlyAccess policy works).',
    fields: [
      { key: 'access_key', label: 'Access key ID', placeholder: 'AKIA…' },
      { key: 'secret_key', label: 'Secret access key', secret: true },
      { key: 'region', label: 'Region', placeholder: 'us-east-1' },
    ],
  },
  gcp: {
    label: 'Google Cloud',
    hint: 'Use a service account with the Compute Viewer role and paste its JSON key.',
    fields: [
      { key: 'project_id', label: 'Project ID', placeholder: 'my-project-123' },
      { key: 'service_account_key', label: 'Service account key (JSON)', secret: true, multiline: true },
    ],
  },
};

const errorMessage = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

const formatWhen = (value?: string | null) =>
  value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never';

const duration = (job: DiscoveryJob) => {
  if (!job.completed_at) return '—';
  const seconds = Math.max(0, Math.round((new Date(job.completed_at).getTime() - new Date(job.started_at).getTime()) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

function providerSummaryLine(provider: CloudProvider): string {
  const c = provider.credentials_summary || {};
  if (provider.provider_type === 'aws') return [c.region && `Region ${c.region}`, c.access_key_id && `Key ${c.access_key_id}`].filter(Boolean).join(' · ');
  if (provider.provider_type === 'azure') return c.subscription_id ? `Subscription ${c.subscription_id}` : '';
  return [c.project_id && `Project ${c.project_id}`, c.client_email].filter(Boolean).join(' · ');
}

function statusBadge(provider: CloudProvider, running: boolean) {
  if (running) return <Badge variant="secondary">Syncing</Badge>;
  if (!provider.configured) return <Badge variant="outline">Needs credentials</Badge>;
  if (!provider.enabled) return <Badge variant="outline">Paused</Badge>;
  if (provider.status === 'error') return <Badge variant="destructive">Last sync failed</Badge>;
  return <Badge>Connected</Badge>;
}

/** Cloud sync: connect Azure, AWS or Google Cloud, test the connection, import resources into the CMDB. */
export const CloudDiscovery: React.FC = () => {
  const { toast } = useToast();
  const [providers, setProviders] = useState<CloudProvider[]>([]);
  const [jobs, setJobs] = useState<DiscoveryJob[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<CloudProvider | null>(null);
  const [type, setType] = useState<ProviderType>('azure');
  const [name, setName] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [formError, setFormError] = useState('');

  const [busyId, setBusyId] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<CloudProvider | null>(null);
  const pollTimer = useRef<number | null>(null);

  const load = useCallback(async (quiet = false) => {
    try {
      const [providerRes, jobRes] = await Promise.all([
        cmdbService.getCloudProviders(),
        cmdbService.getDiscoveryJobs(),
      ]);
      setProviders(providerRes?.providers || providerRes?.data?.providers || []);
      setJobs(jobRes?.jobs || jobRes?.data?.jobs || []);
      setState('ready');
    } catch (error) {
      if (!quiet) {
        setLoadError(errorMessage(error, 'Could not load cloud connections'));
        setState('error');
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runningJobs = useMemo(() => jobs.filter((j) => j.status === 'running'), [jobs]);
  const runningProviderIds = useMemo(() => new Set(runningJobs.map((j) => j.provider_id)), [runningJobs]);

  // Poll while something is syncing
  useEffect(() => {
    if (runningJobs.length === 0) return undefined;
    pollTimer.current = window.setInterval(() => void load(true), 3000);
    return () => {
      if (pollTimer.current) window.clearInterval(pollTimer.current);
    };
  }, [runningJobs.length, load]);

  const connected = providers.filter((p) => p.configured);
  const lastRun = jobs[0];
  const importedTotal = providers.reduce((sum, p) => sum + (p.assets_found || 0), 0);

  const openCreate = (preset: ProviderType = 'azure') => {
    setEditing(null);
    setType(preset);
    setName(`${PROVIDERS[preset].label} production`);
    setFields(preset === 'aws' ? { region: 'us-east-1' } : {});
    setTestResult(null);
    setFormError('');
    setDialogOpen(true);
  };

  const openEdit = (provider: CloudProvider) => {
    setEditing(provider);
    setType(provider.provider_type);
    setName(provider.name);
    // Identifiers are prefilled; secrets are never sent back, so those inputs start empty and keep their stored value
    const c = provider.credentials_summary || {};
    const prefill: Record<string, string> = {};
    if (provider.provider_type === 'azure') {
      prefill.subscription_id = String(c.subscription_id || '');
      prefill.tenant_id = String(c.tenant_id || '');
      prefill.client_id = String(c.client_id || '');
    } else if (provider.provider_type === 'aws') {
      prefill.region = String(c.region || '');
    } else {
      prefill.project_id = String(c.project_id || '');
    }
    setFields(prefill);
    setTestResult(null);
    setFormError('');
    setDialogOpen(true);
  };

  const credentialPayload = () => {
    const out: Record<string, string> = {};
    for (const f of PROVIDERS[type].fields) {
      const value = (fields[f.key] || '').trim();
      if (value) out[f.key] = value;
    }
    return out;
  };

  const missingRequired = () => {
    if (editing) return [];
    return PROVIDERS[type].fields.filter((f) => !(fields[f.key] || '').trim()).map((f) => f.label);
  };

  const handleTest = async () => {
    const missing = missingRequired();
    if (missing.length) {
      setFormError(`Fill in ${missing.join(', ').toLowerCase()} first.`);
      return;
    }
    setFormError('');
    setTesting(true);
    setTestResult(null);
    try {
      const result = await cmdbService.testCloudConnection(
        editing ? { provider_id: editing.id, credentials: credentialPayload() } : { type, credentials: credentialPayload() }
      );
      setTestResult(result);
    } catch (error) {
      setTestResult({ ok: false, message: errorMessage(error, 'Could not run the connection test') });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    const missing = missingRequired();
    if (!name.trim()) {
      setFormError('Give this connection a name.');
      return;
    }
    if (missing.length) {
      setFormError(`Fill in ${missing.join(', ').toLowerCase()}.`);
      return;
    }
    setFormError('');
    setSaving(true);
    try {
      if (editing) {
        await cmdbService.updateCloudProvider(editing.id, { enabled: editing.enabled, name: name.trim(), credentials: credentialPayload() });
      } else {
        await cmdbService.createCloudProvider({ name: name.trim(), type, enabled: true, credentials: credentialPayload() });
      }
      toast({ title: editing ? 'Connection updated' : 'Connection saved', description: 'Run a sync to import resources into your assets.' });
      setDialogOpen(false);
      await load(true);
    } catch (error) {
      setFormError(errorMessage(error, 'Could not save the connection'));
    } finally {
      setSaving(false);
    }
  };

  const startSync = async (provider: CloudProvider) => {
    setBusyId(provider.id);
    try {
      await cmdbService.startCloudDiscovery(provider.id);
      toast({ title: `Syncing ${provider.name}`, description: 'Resources appear in Configuration items as they are imported.' });
      await load(true);
    } catch (error) {
      toast({ title: 'Could not start the sync', description: errorMessage(error, 'Try again in a moment.'), variant: 'destructive' });
    } finally {
      setBusyId(null);
    }
  };

  const syncAll = async () => {
    const ready = providers.filter((p) => p.configured && p.enabled && !runningProviderIds.has(p.id));
    for (const p of ready) await startSync(p);
  };

  const stopSync = async () => {
    try {
      await cmdbService.stopDiscovery();
      toast({ title: 'Sync stopped' });
      await load(true);
    } catch (error) {
      toast({ title: 'Could not stop the sync', description: errorMessage(error, 'Try again in a moment.'), variant: 'destructive' });
    }
  };

  const toggleEnabled = async (provider: CloudProvider, enabled: boolean) => {
    setBusyId(provider.id);
    try {
      await cmdbService.updateCloudProvider(provider.id, { enabled });
      await load(true);
    } catch (error) {
      toast({ title: 'Could not update the connection', description: errorMessage(error, 'Try again in a moment.'), variant: 'destructive' });
    } finally {
      setBusyId(null);
    }
  };

  const testStored = async (provider: CloudProvider) => {
    setBusyId(provider.id);
    try {
      const result = await cmdbService.testCloudConnection({ provider_id: provider.id });
      toast({ title: result.ok ? 'Connection works' : 'Connection failed', description: result.message, variant: result.ok ? 'default' : 'destructive' });
    } catch (error) {
      toast({ title: 'Could not run the test', description: errorMessage(error, 'Try again in a moment.'), variant: 'destructive' });
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await cmdbService.deleteCloudProvider(toDelete.id);
      toast({ title: 'Connection removed', description: 'Assets already imported stay in your inventory.' });
      setToDelete(null);
      await load(true);
    } catch (error) {
      toast({ title: 'Could not remove the connection', description: errorMessage(error, 'Try again in a moment.'), variant: 'destructive' });
    }
  };

  if (state === 'loading') {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading cloud connections">
        <div className="grid gap-4 sm:grid-cols-3">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-24" />)}
        </div>
        <Skeleton className="h-40" />
      </div>
    );
  }

  if (state === 'error') {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" />
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          <span>{loadError}</span>
          <Button variant="outline" className="min-h-[44px]" onClick={() => { setState('loading'); void load(); }}>Try again</Button>
        </AlertDescription>
      </Alert>
    );
  }

  const anyRunning = runningJobs.length > 0;
  const topProgress = anyRunning ? Math.max(...runningJobs.map((j) => j.progress || 0)) : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">Cloud sync</h2>
          <p className="text-sm text-muted-foreground">
            Connect your cloud accounts to import virtual machines, databases and storage into your assets. Credentials are stored encrypted.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {anyRunning ? (
            <Button variant="outline" className="min-h-[44px] gap-2" onClick={stopSync}>
              <Square className="h-4 w-4" aria-hidden="true" /> Stop sync
            </Button>
          ) : (
            <Button variant="outline" className="min-h-[44px] gap-2" onClick={syncAll} disabled={connected.filter((p) => p.enabled).length === 0}>
              <Play className="h-4 w-4" aria-hidden="true" /> Sync all
            </Button>
          )}
          <Button className="min-h-[44px] gap-2" onClick={() => openCreate()}>
            <Plus className="h-4 w-4" aria-hidden="true" /> Add connection
          </Button>
        </div>
      </div>

      {anyRunning && (
        <Card>
          <CardContent className="space-y-2 py-4">
            <div className="flex items-center justify-between text-sm">
              <span className="flex items-center gap-2 font-medium"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Syncing {runningJobs.map((j) => j.provider_name).filter(Boolean).join(', ')}</span>
              <span className="text-muted-foreground">{topProgress}%</span>
            </div>
            <Progress value={topProgress} aria-label="Sync progress" />
          </CardContent>
        </Card>
      )}

      {providers.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
            <div className="rounded-full bg-muted p-4"><Cloud className="h-8 w-8 text-muted-foreground" aria-hidden="true" /></div>
            <div className="space-y-1">
              <h3 className="text-lg font-semibold">No cloud accounts connected</h3>
              <p className="mx-auto max-w-md text-sm text-muted-foreground">
                Connect Azure, AWS or Google Cloud with read-only credentials. We test the connection first, then import your resources so tickets can reference them.
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              <Button className="min-h-[44px] gap-2" onClick={() => openCreate('azure')}><Plug className="h-4 w-4" aria-hidden="true" /> Connect Azure</Button>
              <Button variant="outline" className="min-h-[44px] gap-2" onClick={() => openCreate('aws')}><Plug className="h-4 w-4" aria-hidden="true" /> Connect AWS</Button>
              <Button variant="outline" className="min-h-[44px] gap-2" onClick={() => openCreate('gcp')}><Plug className="h-4 w-4" aria-hidden="true" /> Connect Google Cloud</Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Card>
              <CardHeader className="pb-2"><CardDescription>Connections</CardDescription></CardHeader>
              <CardContent>
                <div className="text-2xl font-semibold">{connected.length}</div>
                <p className="text-xs text-muted-foreground">of {providers.length} added</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2"><CardDescription>Resources found</CardDescription></CardHeader>
              <CardContent>
                <div className="text-2xl font-semibold">{importedTotal.toLocaleString()}</div>
                <p className="text-xs text-muted-foreground">from the latest syncs</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2"><CardDescription>Last sync</CardDescription></CardHeader>
              <CardContent>
                <div className="text-lg font-semibold leading-8">{lastRun ? formatWhen(lastRun.completed_at || lastRun.started_at) : 'Never'}</div>
                <p className="text-xs text-muted-foreground">{lastRun ? (lastRun.status === 'failed' ? 'Failed' : lastRun.status === 'completed' ? 'Completed' : lastRun.status) : 'Run a sync to import resources'}</p>
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {providers.map((provider) => {
              const running = runningProviderIds.has(provider.id);
              const busy = busyId === provider.id;
              const meta = PROVIDERS[provider.provider_type];
              return (
                <Card key={provider.id}>
                  <CardHeader className="pb-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <CardTitle className="truncate text-base">{provider.name}</CardTitle>
                        <CardDescription className="truncate">{meta?.label || provider.provider_type}{providerSummaryLine(provider) ? ` · ${providerSummaryLine(provider)}` : ''}</CardDescription>
                      </div>
                      {statusBadge(provider, running)}
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <dl className="grid grid-cols-2 gap-3 text-sm">
                      <div><dt className="text-muted-foreground">Last sync</dt><dd className="font-medium">{formatWhen(provider.last_discovery)}</dd></div>
                      <div><dt className="text-muted-foreground">Resources</dt><dd className="font-medium">{(provider.assets_found || 0).toLocaleString()}</dd></div>
                    </dl>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button className="min-h-[44px] gap-2" onClick={() => startSync(provider)} disabled={!provider.configured || !provider.enabled || running || busy}>
                        {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />} Sync now
                      </Button>
                      <Button variant="outline" className="min-h-[44px]" onClick={() => testStored(provider)} disabled={!provider.configured || busy}>Test connection</Button>
                      <Button variant="ghost" size="icon" className="h-11 w-11" onClick={() => openEdit(provider)} aria-label={`Edit ${provider.name}`}><Pencil className="h-4 w-4" aria-hidden="true" /></Button>
                      <Button variant="ghost" size="icon" className="h-11 w-11" onClick={() => setToDelete(provider)} aria-label={`Remove ${provider.name}`}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                      <div className="ml-auto flex min-h-[44px] items-center gap-2">
                        <Label htmlFor={`enabled-${provider.id}`} className="text-sm text-muted-foreground">Enabled</Label>
                        <Switch id={`enabled-${provider.id}`} checked={provider.enabled} onCheckedChange={(v) => toggleEnabled(provider, v)} disabled={busy || !provider.configured} />
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Sync history</CardTitle>
          <CardDescription>The most recent sync runs and what they imported.</CardDescription>
        </CardHeader>
        <CardContent>
          {jobs.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No syncs yet. Add a connection and choose Sync now.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Connection</TableHead>
                    <TableHead>Started</TableHead>
                    <TableHead>Result</TableHead>
                    <TableHead className="text-right">Found</TableHead>
                    <TableHead className="text-right">New</TableHead>
                    <TableHead className="text-right">Updated</TableHead>
                    <TableHead className="text-right">Duration</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {jobs.map((job) => (
                    <TableRow key={job.id}>
                      <TableCell className="font-medium">{job.provider_name || 'Removed connection'}</TableCell>
                      <TableCell>{formatWhen(job.started_at)}</TableCell>
                      <TableCell>
                        {job.status === 'completed' && <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Completed{job.errors > 0 ? ` (${job.errors} skipped)` : ''}</span>}
                        {job.status === 'running' && <span className="inline-flex items-center gap-1 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Running {job.progress}%</span>}
                        {job.status === 'cancelled' && <span className="text-muted-foreground">Stopped</span>}
                        {job.status === 'failed' && (
                          <span className="inline-flex max-w-xs items-start gap-1 text-destructive"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> <span className="break-words">{job.error_log?.[job.error_log.length - 1]?.error || 'Failed'}</span></span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">{job.assets_discovered}</TableCell>
                      <TableCell className="text-right">{job.assets_created}</TableCell>
                      <TableCell className="text-right">{job.assets_updated}</TableCell>
                      <TableCell className="text-right">{duration(job)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={(open) => !saving && setDialogOpen(open)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? `Edit ${editing.name}` : 'Add a cloud connection'}</DialogTitle>
            <DialogDescription>{PROVIDERS[type].hint}</DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {!editing && (
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Cloud provider">
                {(Object.keys(PROVIDERS) as ProviderType[]).map((key) => (
                  <Button
                    key={key}
                    type="button"
                    role="radio"
                    aria-checked={type === key}
                    variant={type === key ? 'default' : 'outline'}
                    className="min-h-[44px]"
                    onClick={() => { setType(key); setName(`${PROVIDERS[key].label} production`); setFields(key === 'aws' ? { region: 'us-east-1' } : {}); setTestResult(null); setFormError(''); }}
                  >
                    {PROVIDERS[key].label}
                  </Button>
                ))}
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="cloud-name">Name</Label>
              <Input id="cloud-name" className="min-h-[44px]" value={name} onChange={(e) => setName(e.target.value)} />
            </div>

            {PROVIDERS[type].fields.map((f) => (
              <div key={f.key} className="space-y-2">
                <Label htmlFor={`cloud-${f.key}`}>{f.label}</Label>
                {f.multiline ? (
                  <Textarea id={`cloud-${f.key}`} rows={5} className="font-mono text-xs" placeholder={editing ? 'Leave empty to keep the stored key' : '{ "type": "service_account", … }'} value={fields[f.key] || ''} onChange={(e) => setFields({ ...fields, [f.key]: e.target.value })} autoComplete="off" spellCheck={false} />
                ) : (
                  <Input
                    id={`cloud-${f.key}`}
                    className="min-h-[44px]"
                    type={f.secret ? 'password' : 'text'}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={f.secret && editing ? 'Leave empty to keep the stored value' : f.placeholder}
                    value={fields[f.key] || ''}
                    onChange={(e) => setFields({ ...fields, [f.key]: e.target.value })}
                  />
                )}
              </div>
            ))}

            {testResult && (
              <Alert variant={testResult.ok ? 'default' : 'destructive'} role="status">
                {testResult.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
                <AlertDescription>{testResult.message}</AlertDescription>
              </Alert>
            )}
            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
          </div>

          <DialogFooter className="gap-2 sm:gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={handleTest} disabled={testing || saving}>
              {testing && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />} Test connection
            </Button>
            <Button type="button" className="min-h-[44px]" onClick={handleSave} disabled={saving || testing}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />} {editing ? 'Save changes' : 'Save connection'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!toDelete} onOpenChange={(open) => !open && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {toDelete?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The stored credentials are deleted and syncing stops. Assets that were already imported stay in your inventory.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-[44px]">Cancel</AlertDialogCancel>
            <AlertDialogAction className="min-h-[44px]" onClick={confirmDelete}>Remove connection</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default CloudDiscovery;
