import React, { useCallback, useContext, useEffect, useState } from 'react';
import { Check, Copy, KeyRound, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import AuthContext from '@/contexts/AuthContext';
import { isTenantAdmin } from '@/lib/permissions';
import { useToast } from '@/hooks/use-toast';
import {
  WORKFLOW_RUN_SCOPE, absoluteWebhookUrl, apiTriggerCurlExample, apiTriggerPath, isSavedWorkflowId, webhookCurlExample,
  workflowInboundService, type WebhookInfo
} from '@/services/workflowInboundService';
import { getErrorMessage } from '@/lib/form-errors';

const origin = () => (typeof window !== 'undefined' ? window.location.origin : '');

const Notice: React.FC<{ tone?: 'info' | 'error'; children: React.ReactNode }> = ({ tone = 'info', children }) => (
  <div
    role={tone === 'error' ? 'alert' : 'status'}
    className={`rounded-md border p-3 text-sm ${tone === 'error' ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'bg-muted/50 text-muted-foreground'}`}
  >
    {children}
  </div>
);

/** Copies text; shows the check mark for two seconds. Clipboard access can be refused, so say so. */
const CopyButton: React.FC<{ text: string; label: string }> = ({ text, label }) => {
  const [copied, setCopied] = useState(false);
  const { toast } = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ title: "Couldn't copy", description: 'Select the text and copy it by hand.', variant: 'destructive' });
    }
  };
  return (
    <Button type="button" variant="outline" className="h-11 shrink-0" onClick={copy} aria-label={label}>
      {copied ? <Check className="mr-2 h-4 w-4" /> : <Copy className="mr-2 h-4 w-4" />}
      {copied ? 'Copied' : 'Copy'}
    </Button>
  );
};

const CodeBlock: React.FC<{ text: string; label: string }> = ({ text, label }) => (
  <div className="space-y-2">
    <pre className="max-h-48 overflow-auto rounded-md bg-muted p-3 font-mono text-xs leading-relaxed" tabIndex={0} aria-label={label}>{text}</pre>
    <CopyButton text={text} label={`Copy ${label.toLowerCase()}`} />
  </div>
);

interface PanelProps {
  workflowId?: string;
  id: string;
}

/** Incoming webhook: the signed URL of this workflow, its secret (shown once) and a ready-made signed request. */
export const WebhookTriggerPanel: React.FC<PanelProps> = ({ workflowId, id }) => {
  const auth = useContext(AuthContext);
  const canManage = isTenantAdmin(auth?.user?.role);
  const { toast } = useToast();
  const saved = isSavedWorkflowId(workflowId);
  const [info, setInfo] = useState<WebhookInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [rotating, setRotating] = useState(false);

  const load = useCallback(async () => {
    if (!saved) return;
    setLoading(true);
    setError(null);
    try {
      setInfo(await workflowInboundService.getWebhookInfo(workflowId as string));
    } catch (e) {
      setError(getErrorMessage(e, 'The webhook address could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }, [saved, workflowId]);

  useEffect(() => { setSecret(null); setConfirming(false); void load(); }, [load]);

  const rotate = async () => {
    setRotating(true);
    try {
      const r = await workflowInboundService.rotateWebhookSecret(workflowId as string);
      setSecret(r.secret);
      setConfirming(false);
      await load();
    } catch (e) {
      toast({ title: "Couldn't create the secret", description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
    } finally {
      setRotating(false);
    }
  };

  if (!saved) {
    return <Notice>Save the workflow first. Its signed webhook address is created together with the workflow, and you can then copy it here.</Notice>;
  }
  if (loading && !info) return <div className="space-y-2" aria-busy="true"><Skeleton className="h-11 w-full" /><Skeleton className="h-16 w-full" /></div>;
  if (error && !info) {
    return (
      <div className="space-y-2">
        <Notice tone="error">{error}</Notice>
        <Button variant="outline" className="h-11" onClick={() => void load()}><RefreshCw className="mr-2 h-4 w-4" />Try again</Button>
      </div>
    );
  }
  if (!info) return null;

  const url = absoluteWebhookUrl(info.url, origin());
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-webhook-url`}>Webhook address</Label>
        <div className="flex gap-2">
          <Input id={`${id}-webhook-url`} className="h-11 font-mono text-sm" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
          <CopyButton text={url} label="Copy webhook address" />
        </div>
        <p className="text-sm text-muted-foreground">
          Send a POST with a JSON body. The body is available to later steps as {'{{payload.…}}'}; add &quot;ticketId&quot; to run the workflow for that ticket.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {info.enabled ? <Badge variant="secondary">Accepting deliveries</Badge> : <Badge variant="outline">Not accepting deliveries yet</Badge>}
        {info.hasSecret ? <Badge variant="outline">Secret {info.secretPreview || 'is set'}</Badge> : <Badge variant="destructive">No secret yet</Badge>}
        {info.lastDeliveryAt && <span className="text-sm text-muted-foreground">Last delivery {new Date(info.lastDeliveryAt).toLocaleString()}</span>}
      </div>
      {!info.enabled && (
        <Notice>Deliveries are accepted once this trigger is saved on the workflow and the workflow is active.</Notice>
      )}

      {secret && (
        <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950/40" role="status">
          <p className="text-sm font-medium">Copy the secret now. It is shown only once.</p>
          <div className="flex gap-2">
            <Input aria-label="Webhook secret" className="h-11 font-mono text-sm" readOnly value={secret} onFocus={(e) => e.currentTarget.select()} />
            <CopyButton text={secret} label="Copy webhook secret" />
          </div>
          <Button variant="ghost" className="h-11" onClick={() => setSecret(null)}>I have stored it</Button>
        </div>
      )}

      {canManage ? (
        confirming ? (
          <div className="space-y-2 rounded-md border p-3">
            <p className="text-sm">
              {info.hasSecret ? 'Systems that still use the old secret are rejected as soon as you rotate it.' : 'This creates the secret senders use to sign their requests.'}
            </p>
            <div className="flex gap-2">
              <Button variant="outline" className="h-11" onClick={() => setConfirming(false)} disabled={rotating}>Cancel</Button>
              <Button className="h-11" onClick={rotate} disabled={rotating}>{rotating ? 'Working...' : info.hasSecret ? 'Rotate secret' : 'Create secret'}</Button>
            </div>
          </div>
        ) : (
          <Button variant="outline" className="h-11" onClick={() => setConfirming(true)}>
            <KeyRound className="mr-2 h-4 w-4" />{info.hasSecret ? 'Rotate secret' : 'Create secret'}
          </Button>
        )
      ) : (
        <p className="text-sm text-muted-foreground">Only workspace admins can create or rotate the secret.</p>
      )}

      <div className="space-y-1.5">
        <Label>Signed request example</Label>
        <p className="text-sm text-muted-foreground">
          The signature is the HMAC-SHA256 of &quot;timestamp.body&quot; with the secret. Requests older than five minutes are rejected.
        </p>
        <CodeBlock text={webhookCurlExample(url)} label="Signed webhook request example" />
      </div>
    </div>
  );
};

/** API call trigger: endpoint, scope and an example. API keys are created in Settings, API keys. */
export const ApiTriggerPanel: React.FC<PanelProps> = ({ workflowId, id }) => {
  const saved = isSavedWorkflowId(workflowId);
  if (!saved) {
    return <Notice>Save the workflow first. Its endpoint contains the workflow id, which exists once the workflow is saved.</Notice>;
  }
  const url = absoluteWebhookUrl(apiTriggerPath(workflowId as string), origin());
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-api-url`}>Endpoint</Label>
        <div className="flex gap-2">
          <Input id={`${id}-api-url`} className="h-11 font-mono text-sm" readOnly value={`POST ${url}`} onFocus={(e) => e.currentTarget.select()} />
          <CopyButton text={url} label="Copy endpoint address" />
        </div>
        <p className="text-sm text-muted-foreground">
          Send &quot;ticketId&quot; to run the workflow for a ticket and &quot;payload&quot; for extra data (available as {'{{payload.…}}'}).
          The workflow must be active.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm">Needs an API key with the scope</span>
        <Badge variant="secondary" className="font-mono">{WORKFLOW_RUN_SCOPE}</Badge>
      </div>
      <p className="text-sm text-muted-foreground">Create keys in Settings, API keys. People who are signed in as staff can also call the endpoint with their login.</p>
      <CodeBlock text={apiTriggerCurlExample(url)} label="API call example" />
    </div>
  );
};
