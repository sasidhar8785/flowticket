import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { CheckCircle2, Eye, EyeOff, Info, KeyRound, Loader2, Sparkles, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { LIMITS, url as urlFormatError, focusFirstInvalidSoon } from '@/lib/validation';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { toast } from '@/components/common/appToast';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { SettingsError, SettingsLayout, SettingsLoading } from '@/components/settings/SettingsLayout';
import { cn } from '@/lib/utils';
import {
  aiSettingsApi, errorText,
  type AiProviderId, type AiSettings as AiSettingsData, type AiSource, type AiTestResult, type AiUsage,
} from '@/services/tenantSettingsService';

const SOURCE_TEXT: Record<AiSource, string> = {
  tenant: 'Your key is used for every AI feature in your organization: reply drafts, summaries, categories and workflow actions.',
  shared: 'Your organization uses the AI key the server provides. Add your own key to choose the model and keep the usage on your own account.',
  rules: 'No AI model is connected. Suggestions come from built-in rules and your ticket data, and everything keeps working.',
};

const FEATURE_LABELS: Record<string, string> = {
  smart_reply: 'Reply drafts',
  summary: 'Ticket summaries',
  classify: 'Categories and priority',
  next_steps: 'Next steps',
  test: 'Connection tests',
};

const number = (n: number) => n.toLocaleString('en-US');

interface FormState {
  provider: AiProviderId | '';
  model: string;
  baseUrl: string;
  apiKey: string;
  maxRequestsPerHour: string;
  monthlyTokenCap: string;
}

const fromSettings = (s: AiSettingsData): FormState => ({
  provider: s.provider ?? '',
  model: s.model ?? '',
  baseUrl: s.baseUrl ?? '',
  apiKey: '',
  maxRequestsPerHour: String(s.maxRequestsPerHour),
  monthlyTokenCap: s.monthlyTokenCap != null ? String(s.monthlyTokenCap) : '',
});

const Meter: React.FC<{ label: string; used: number; limit: number | null; unit: string }> = ({ label, used, limit, unit }) => {
  const pct = limit && limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground">{limit == null ? `${number(used)} ${unit}, no cap` : `${number(used)} of ${number(limit)} ${unit}`}</span>
      </div>
      <Progress value={pct} aria-label={label} className="h-2" />
    </div>
  );
};

const Stat: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="rounded-lg border bg-card p-4">
    <p className="text-sm text-muted-foreground">{label}</p>
    <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
  </div>
);

const UsagePanel: React.FC<{ refreshKey: number }> = ({ refreshKey }) => {
  const [days, setDays] = useState<7 | 30>(7);
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setUsage(await aiSettingsApi.usage(days));
    } catch (e) {
      setError(errorText(e, "Usage couldn't be loaded."));
    }
  }, [days]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const chartData = useMemo(() => (usage?.daily ?? []).map((d) => ({ ...d, label: d.date.slice(5) })), [usage]);
  const total = usage?.totals;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="text-lg">Usage</CardTitle>
            <CardDescription>Requests and tokens as reported by the provider. Prompts and answers are never stored.</CardDescription>
          </div>
          <div role="group" aria-label="Time range" className="inline-flex rounded-lg border p-1">
            {([7, 30] as const).map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={days === d}
                onClick={() => setDays(d)}
                className={cn(
                  'min-h-[44px] rounded-md px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  days === d ? 'bg-primary text-primary-foreground' : 'hover:bg-accent'
                )}
              >
                Last {d} days
              </button>
            ))}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {error ? (
          <SettingsError message={error} onRetry={load} />
        ) : !usage || !total ? (
          <SettingsLoading label="Loading usage…" />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat label="Requests" value={number(total.requests)} />
              <Stat label="Input tokens" value={number(total.inputTokens)} />
              <Stat label="Output tokens" value={number(total.outputTokens)} />
              <Stat label="Failed requests" value={number(total.errors)} />
            </div>

            <div>
              <h3 className="mb-2 text-sm font-medium">Requests per day</h3>
              <div role="img" aria-label={`Bar chart of AI requests per day over the last ${days} days: ${number(total.requests)} in total`} className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                    <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                    <XAxis dataKey="label" tickLine={false} axisLine={false} interval={days === 30 ? 4 : 0} tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 12 }} />
                    <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={36} tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 12 }} />
                    <Tooltip
                      cursor={{ fill: 'hsl(var(--accent))' }}
                      contentStyle={{ background: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))', borderRadius: 8, color: 'hsl(var(--popover-foreground))' }}
                      formatter={(value: number, _name, item) => [`${number(value)} requests, ${number((item.payload as { tokens: number }).tokens)} tokens`, (item.payload as { date: string }).date]}
                      labelFormatter={() => ''}
                    />
                    <Bar dataKey="requests" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div>
              <h3 className="mb-2 text-sm font-medium">By feature</h3>
              {usage.features.length === 0 ? (
                <p className="text-sm text-muted-foreground">No AI requests in this period yet.</p>
              ) : (
                <div className="overflow-x-auto rounded-lg border">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/50 text-left text-muted-foreground">
                      <tr>
                        <th scope="col" className="p-3 font-medium">Feature</th>
                        <th scope="col" className="p-3 text-right font-medium">Requests</th>
                        <th scope="col" className="p-3 text-right font-medium">Input tokens</th>
                        <th scope="col" className="p-3 text-right font-medium">Output tokens</th>
                        <th scope="col" className="p-3 text-right font-medium">Failed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {usage.features.map((f) => (
                        <tr key={f.feature}>
                          <th scope="row" className="p-3 text-left font-medium">{FEATURE_LABELS[f.feature] ?? f.feature}</th>
                          <td className="p-3 text-right tabular-nums">{number(f.requests)}</td>
                          <td className="p-3 text-right tabular-nums">{number(f.inputTokens)}</td>
                          <td className="p-3 text-right tabular-nums">{number(f.outputTokens)}</td>
                          <td className="p-3 text-right tabular-nums">{number(f.errors)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <Meter label="This hour" used={usage.limits.hourly.used} limit={usage.limits.hourly.limit} unit="requests" />
              <Meter label="This month" used={usage.limits.monthly.tokens} limit={usage.limits.monthly.cap} unit="tokens" />
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
};

/**
 * Settings > AI assistant (tenant administrators): the provider, model and API key the organization's AI features use,
 * which key is active right now, the limits and the usage. The key is sent to the server once and never comes back; the page
 * only learns that one is saved.
 */
const AiSettings: React.FC = () => {
  const [data, setData] = useState<AiSettingsData | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [saved, setSaved] = useState<FormState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<AiTestResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const [showKey, setShowKey] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [usageKey, setUsageKey] = useState(0);

  const apply = useCallback((s: AiSettingsData) => {
    setData(s);
    setForm(fromSettings(s));
    setSaved(fromSettings(s));
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      apply(await aiSettingsApi.get());
    } catch (e) {
      setError(errorText(e, "The AI settings couldn't be loaded."));
    }
  }, [apply]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = useMemo(() => !!form && !!saved && JSON.stringify(form) !== JSON.stringify(saved), [form, saved]);
  const { showPrompt, confirmNavigation, cancelNavigation } = useUnsavedChangesWarning({ when: dirty });

  const provider = data?.providers.find((p) => p.id === form?.provider) ?? null;
  const set = (patch: Partial<FormState>) => {
    setForm((f) => (f ? { ...f, ...patch } : f));
    setProblems((p) => {
      const next = { ...p };
      for (const key of Object.keys(patch)) delete next[key];
      return next;
    });
  };

  const chooseProvider = (id: AiProviderId) => {
    const info = data?.providers.find((p) => p.id === id);
    set({ provider: id, model: info?.defaultModel ?? '', baseUrl: id === 'openai_compatible' ? form?.baseUrl ?? '' : '', apiKey: '' });
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form || !data) return;
    setFormError(null);
    setTest(null);
    const found: Record<string, string> = {};
    if (form.provider) {
      if (!form.model.trim()) found.model = 'Enter the model name, for example the one your provider lists.';
      if (provider?.needsBaseUrl) {
        if (!form.baseUrl.trim()) found.baseUrl = 'Enter the address of your model server, starting with https://.';
        else if (urlFormatError(form.baseUrl)) found.baseUrl = 'Enter a full web address, starting with https:// (or http:// for a server on your own network).';
      }
      if (provider?.needsKey && !form.apiKey && !(data.keySet && form.provider === data.provider)) found.apiKey = 'Paste the API key from your provider.';
    }
    const hourly = Number(form.maxRequestsPerHour);
    if (form.maxRequestsPerHour.trim() === '') found.maxRequestsPerHour = 'Enter a number. Use 0 to switch AI off.';
    else if (!Number.isInteger(hourly) || hourly < 0 || hourly > 1_000_000) found.maxRequestsPerHour = 'Use a whole number from 0 to 1,000,000.';
    const cap = form.monthlyTokenCap.trim() === '' ? null : Number(form.monthlyTokenCap);
    if (cap !== null && (!Number.isInteger(cap) || cap < 1 || cap > 1_000_000_000_000)) found.monthlyTokenCap = 'Use a whole number above 0, or leave it empty for no cap.';
    setProblems(found);
    if (Object.keys(found).length > 0) {
      focusFirstInvalidSoon(formRef.current);
      return;
    }

    setSaving(true);
    try {
      const next = await aiSettingsApi.save({
        provider: form.provider || null,
        ...(form.provider ? { model: form.model.trim(), ...(form.provider === 'openai_compatible' ? { baseUrl: form.baseUrl.trim() } : {}) } : {}),
        ...(form.apiKey ? { apiKey: form.apiKey } : {}),
        maxRequestsPerHour: hourly,
        monthlyTokenCap: cap,
      });
      apply(next);
      setShowKey(false);
      setUsageKey((k) => k + 1);
      toast.success('AI settings saved');
    } catch (err) {
      setFormError(errorText(err, "The settings couldn't be saved."));
    } finally {
      setSaving(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      setTest(await aiSettingsApi.test());
      setUsageKey((k) => k + 1);
    } catch (err) {
      setTest({ ok: false, source: 'rules', label: '', error: errorText(err, "The connection test couldn't run.") });
    } finally {
      setTesting(false);
    }
  };

  const removeKey = async () => {
    setConfirmRemove(false);
    try {
      apply(await aiSettingsApi.removeKey());
      setTest(null);
      toast.success('Key removed');
    } catch (err) {
      toast.error("Couldn't remove the key", errorText(err, 'Try again in a moment.'));
    }
  };

  return (
    <SettingsLayout title="AI assistant" description="Choose the AI model behind reply drafts, ticket summaries and workflow actions, and see what it costs in requests and tokens." width="wide">
      {error ? (
        <SettingsError message={error} onRetry={load} />
      ) : !data || !form ? (
        <SettingsLoading label="Loading AI settings…" />
      ) : (
        <>
          <Card>
            <CardContent className="flex flex-wrap items-start justify-between gap-4 p-6">
              <div className="flex min-w-0 items-start gap-3">
                <Sparkles className="mt-0.5 h-6 w-6 shrink-0 text-primary" aria-hidden={true} />
                <div className="min-w-0">
                  <p className="text-sm text-muted-foreground">Active now</p>
                  <p className="text-lg font-semibold" data-testid="ai-active-label">{data.active.label}</p>
                  <p className="mt-1 max-w-prose text-sm text-muted-foreground">{SOURCE_TEXT[data.active.source]}</p>
                  {data.active.source !== 'rules' && data.active.model && (
                    <p className="mt-1 text-sm text-muted-foreground">Model: {data.active.model}</p>
                  )}
                  {data.active.source === 'rules' && data.active.reason === 'shared_key_disabled' && (
                    <p className="mt-1 text-sm text-muted-foreground">The server does not share its own key, so add yours below to switch AI on.</p>
                  )}
                </div>
              </div>
              <Badge variant={data.active.source === 'rules' ? 'secondary' : 'default'} className="shrink-0">
                {data.active.source === 'tenant' ? 'Your key' : data.active.source === 'shared' ? 'Shared key' : 'Rules only'}
              </Badge>
            </CardContent>
          </Card>

          <form ref={formRef} onSubmit={save} className="space-y-6" noValidate>
            <Card>
              <CardHeader>
                <CardTitle className="text-lg">Provider and key</CardTitle>
                <CardDescription>
                  Your key is stored encrypted and is never shown again. Anything you send to the model is billed to your own account with the provider.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                {!data.encryptionAvailable && (
                  <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden={true} />
                    Keys can't be stored yet: the person who runs the server needs to set INTEGRATION_ENCRYPTION_KEY first.
                  </p>
                )}
                <div className="grid gap-5 md:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="ai-provider">Provider</Label>
                    <Select value={form.provider || 'none'} onValueChange={(v) => (v === 'none' ? set({ provider: '', model: '', baseUrl: '', apiKey: '' }) : chooseProvider(v as AiProviderId))}>
                      <SelectTrigger id="ai-provider" className="h-11"><SelectValue placeholder="Choose a provider" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">None (use the server default)</SelectItem>
                        {data.providers.map((p) => <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>

                  {provider && (
                    <FormField label="Model" id="ai-model" required error={problems.model}>
                      {(f) => (
                        <>
                          <Input {...f} className="h-11" list="ai-model-options" maxLength={LIMITS.short} value={form.model} onChange={(e) => set({ model: e.target.value })} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder={provider.defaultModel || 'The name your server expects'} />
                          <datalist id="ai-model-options">{provider.models.map((m) => <option key={m} value={m} />)}</datalist>
                        </>
                      )}
                    </FormField>
                  )}
                </div>

                {provider?.needsBaseUrl && (
                  <FormField
                    label="Server address"
                    id="ai-base-url"
                    required
                    error={problems.baseUrl}
                    hint={<>The base address of a server that speaks the OpenAI chat format, such as vLLM, Ollama or LiteLLM.{data.privateHostsAllowed ? '' : ' Private and local addresses are blocked unless the person who runs the server allows them.'}</>}
                  >
                    {(f) => <Input {...f} className="h-11" type="url" inputMode="url" autoCapitalize="none" maxLength={LIMITS.url} value={form.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} placeholder="https://models.example.com/v1" autoComplete="off" spellCheck={false} />}
                  </FormField>
                )}

                {provider && (
                  <div className="space-y-2">
                    <Label htmlFor="ai-key">API key{provider.needsKey ? '' : ' (optional)'}{provider.needsKey && <span aria-hidden="true" className="ml-0.5 text-destructive">*</span>}</Label>
                    <div className="flex gap-2">
                      <Input id="ai-key" className="h-11" maxLength={1024} aria-invalid={!!problems.apiKey} aria-describedby={problems.apiKey ? 'ai-key-error' : undefined} aria-required={provider.needsKey || undefined} type={showKey ? 'text' : 'password'} value={form.apiKey} onChange={(e) => set({ apiKey: e.target.value })} autoComplete="off" spellCheck={false}
                        placeholder={data.keySet && form.provider === data.provider ? 'A key is saved. Enter a new one to replace it.' : 'Paste your key'} />
                      <Button type="button" variant="outline" className="h-11 w-11 shrink-0 p-0" onClick={() => setShowKey((v) => !v)} aria-label={showKey ? 'Hide key' : 'Show key'} aria-pressed={showKey}>
                        {showKey ? <EyeOff className="h-4 w-4" aria-hidden={true} /> : <Eye className="h-4 w-4" aria-hidden={true} />}
                      </Button>
                    </div>
                    {problems.apiKey && <p id="ai-key-error" className="text-sm text-destructive">{problems.apiKey}</p>}
                    <p className="flex items-center gap-2 text-sm text-muted-foreground">
                      <KeyRound className="h-4 w-4" aria-hidden={true} />
                      {data.keySet ? `Key saved${data.keyUpdatedAt ? ` on ${new Date(data.keyUpdatedAt).toLocaleDateString()}` : ''}. Changing the provider or address needs the key again.` : 'No key saved yet.'}
                    </p>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" className="min-h-[44px]" disabled={testing || dirty || data.active.source === 'rules'} onClick={runTest}>
                    {testing && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />}
                    Test connection
                  </Button>
                  {data.keySet && (
                    <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setConfirmRemove(true)}>
                      Remove key
                    </Button>
                  )}
                  {dirty && <span className="text-sm text-muted-foreground">Save your changes before testing.</span>}
                </div>
                {test && (
                  <p role={test.ok ? 'status' : 'alert'} className={cn('flex items-start gap-2 text-sm', test.ok ? 'text-green-700 dark:text-green-400' : 'text-destructive')}>
                    {test.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden={true} /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden={true} />}
                    {test.ok
                      ? `Connected to ${test.provider ?? 'the provider'}${test.model ? ` (${test.model})` : ''} in ${test.latencyMs ?? 0} ms.`
                      : test.error || 'The connection test failed.'}
                  </p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-lg">Limits</CardTitle>
                <CardDescription>When a limit is reached, the built-in rule-based assistant answers instead. Tickets are never blocked by AI.</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-5 md:grid-cols-2">
                <FormField label="Requests per hour" id="ai-hourly" required error={problems.maxRequestsPerHour} hint="For the whole organization. Set 0 to switch AI off.">
                  {(f) => <Input {...f} className="h-11" type="number" min={0} max={1000000} inputMode="numeric" value={form.maxRequestsPerHour} onChange={(e) => set({ maxRequestsPerHour: e.target.value })} />}
                </FormField>
                <FormField label="Monthly token cap (optional)" id="ai-monthly" error={problems.monthlyTokenCap} hint="Input and output tokens together, per calendar month (UTC).">
                  {(f) => <Input {...f} className="h-11" type="number" min={1} inputMode="numeric" value={form.monthlyTokenCap} onChange={(e) => set({ monthlyTokenCap: e.target.value })} placeholder="No cap" />}
                </FormField>
              </CardContent>
            </Card>

            <FormAlert message={formError} />
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" className="min-h-[44px]" disabled={saving || !dirty}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />}
                Save changes
              </Button>
              {!dirty && <span className="flex items-center gap-2 text-sm text-muted-foreground"><Info className="h-4 w-4" aria-hidden={true} />Nothing to save.</span>}
            </div>
          </form>

          <UsagePanel refreshKey={usageKey} />
        </>
      )}

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove your key?</AlertDialogTitle>
            <AlertDialogDescription>
              Your organization goes back to the shared server key if there is one, otherwise to the built-in rule-based assistant. You can add a key again any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-[44px]">Keep key</AlertDialogCancel>
            <AlertDialogAction className="min-h-[44px]" onClick={removeKey}>Remove key</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <UnsavedChangesDialog open={showPrompt} onConfirm={confirmNavigation} onCancel={cancelNavigation} />
    </SettingsLayout>
  );
};

export default AiSettings;
