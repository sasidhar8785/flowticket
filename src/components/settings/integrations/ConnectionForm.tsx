import React, { useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, ExternalLink, Eye, EyeOff, Loader2 } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { toast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { integrationsService, type Integration, type TestResult } from '@/services/integrationsService';

const SecretInput = ({
  id, value, onChange, placeholder, disabled,
}: { id: string; value: string; onChange: (v: string) => void; placeholder?: string; disabled?: boolean }) => {
  const [visible, setVisible] = useState(false);
  return (
    <div className="flex gap-2">
      <Input
        id={id}
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        className="h-11"
      />
      <Button
        type="button"
        variant="outline"
        className="h-11 w-11 shrink-0 p-0"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? 'Hide value' : 'Show value'}
        aria-pressed={visible}
        disabled={disabled}
      >
        {visible ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
      </Button>
    </div>
  );
};

interface Props {
  integration: Integration;
  canEdit: boolean;
  onChanged: () => Promise<void> | void;
}

/** Credentials form: real "Test connection", save (encrypted on the server) and disconnect. */
export const ConnectionForm = ({ integration, canEdit, onChanged }: Props) => {
  const [values, setValues] = useState<Record<string, string>>({ ...integration.config });
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);

  const connected = integration.status === 'connected' || integration.status === 'error';
  const usable = canEdit && integration.status !== 'unavailable';

  // A saved secret counts as present: the server keeps it unless a new value is typed.
  const present = (name: string) => Boolean(values[name]?.trim()) || (connected && integration.secretFields.includes(name));
  const complete = useMemo(() => {
    const required = integration.fields.filter((f) => f.required).every((f) => present(f.name));
    const alternatives = integration.requiredOneOf;
    return required && (alternatives.length === 0 || alternatives.some((group) => group.every(present)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values, integration]);

  const touched = integration.fields.some((f) => (values[f.name] || '') !== (integration.config[f.name] || ''));
  const alternativesHint = integration.requiredOneOf.length
    ? integration.requiredOneOf.map((group) => group.map((n) => integration.fields.find((f) => f.name === n)?.label || n).join(' + ')).join('  or  ')
    : null;

  const setValue = (name: string, value: string) => {
    setValues((prev) => ({ ...prev, [name]: value }));
    setResult(null);
  };

  const typedCredentials = () =>
    Object.fromEntries(integration.fields.map((f) => [f.name, values[f.name] || '']).filter(([, v]) => String(v).trim() !== ''));

  const runTest = async () => {
    setTesting(true);
    setResult(null);
    try {
      const body = complete ? await integrationsService.test(integration.id, typedCredentials()) : await integrationsService.test(integration.id);
      setResult({ success: Boolean(body?.success), message: body?.message || body?.error || (body?.success ? 'Connection works' : 'Connection failed') });
    } catch (error) {
      setResult({ success: false, message: error instanceof Error ? error.message : 'Connection failed' });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await integrationsService.save(integration.id, typedCredentials());
      toast({ title: `${integration.name} connected`, description: 'Credentials were saved securely.' });
      setResult(null);
      setValues((prev) => Object.fromEntries(Object.entries(prev).filter(([name]) => !integration.fields.find((f) => f.name === name)?.secret)));
      await onChanged();
    } catch (error) {
      toast({ title: `Couldn't save ${integration.name}`, description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const disconnect = async () => {
    setDisconnecting(true);
    try {
      await integrationsService.disconnect(integration.id);
      toast({ title: `${integration.name} disconnected` });
      setConfirmDisconnect(false);
      setValues({});
      setResult(null);
      await onChanged();
    } catch (error) {
      toast({ title: `Couldn't disconnect ${integration.name}`, description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' });
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <div className="space-y-5">
      {integration.status === 'error' && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" aria-hidden="true" />
          <AlertTitle>Needs attention</AlertTitle>
          <AlertDescription>{integration.reason || 'Saved credentials could not be used. Enter them again to reconnect.'}</AlertDescription>
        </Alert>
      )}

      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (usable && complete && !saving && touched) save();
        }}
      >
        {alternativesHint && (
          <p className="rounded-lg bg-muted/60 px-3 py-2 text-sm text-muted-foreground">
            Required: <span className="font-medium text-foreground">{alternativesHint}</span>
          </p>
        )}

        {integration.fields.map((field) => {
          const inputId = `${integration.id}-${field.name}`;
          const saved = integration.secretFields.includes(field.name);
          return (
            <div key={field.name} className="space-y-2">
              <Label htmlFor={inputId}>
                {field.label}
                {!field.required && !integration.requiredOneOf.some((g) => g.includes(field.name)) && (
                  <span className="ml-1 font-normal text-muted-foreground">(optional)</span>
                )}
              </Label>
              {field.secret ? (
                <SecretInput
                  id={inputId}
                  value={values[field.name] || ''}
                  onChange={(v) => setValue(field.name, v)}
                  placeholder={saved ? 'Saved. Enter a new value to replace it' : field.placeholder}
                  disabled={!usable}
                />
              ) : (
                <Input
                  id={inputId}
                  value={values[field.name] || ''}
                  onChange={(e) => setValue(field.name, e.target.value)}
                  placeholder={field.placeholder}
                  disabled={!usable}
                  autoComplete="off"
                  spellCheck={false}
                  className="h-11"
                />
              )}
            </div>
          );
        })}

        {(integration.testNote || integration.testSendsMessage) && (
          <p className="text-sm text-muted-foreground">{integration.testNote || 'Testing this integration sends a real test message to the destination.'}</p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" className="min-h-11" onClick={runTest} disabled={!usable || testing || (!complete && !connected)}>
            {testing && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {testing ? 'Testing' : 'Test connection'}
          </Button>
          <Button type="submit" className="min-h-11" disabled={!usable || saving || !complete || !touched}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {saving ? 'Saving' : connected ? 'Save changes' : 'Connect'}
          </Button>
          {connected && canEdit && (
            <Button type="button" variant="ghost" className="min-h-11 text-destructive hover:text-destructive" onClick={() => setConfirmDisconnect(true)}>
              Disconnect
            </Button>
          )}
          {integration.docsUrl && (
            <a
              href={integration.docsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto inline-flex min-h-11 items-center gap-1 text-sm text-primary underline-offset-4 hover:underline"
            >
              Vendor docs <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
        </div>

        <div role="status" aria-live="polite" className="min-h-6">
          {result && (
            <p className={cn('flex items-start gap-2 text-sm', result.success ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive')}>
              {result.success ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
              <span>{result.message}</span>
            </p>
          )}
        </div>
      </form>

      <AlertDialog open={confirmDisconnect} onOpenChange={setConfirmDisconnect}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect {integration.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Saved credentials will be removed. Notifications, ticket actions and workflows that use {integration.name} stop working until you connect it again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="min-h-11 bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(e) => {
                e.preventDefault();
                disconnect();
              }}
              disabled={disconnecting}
            >
              {disconnecting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Disconnect
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};
