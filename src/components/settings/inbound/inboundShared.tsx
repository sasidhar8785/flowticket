import React, { useEffect, useState } from 'react';
import { CheckCircle2, CircleDashed, Loader2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import {
  inboundChannelsService,
  type InboundActivity, type InboundChannel, type InboundChannelSettings, type InboundCheck, type InboundOverview,
} from '@/services/inboundChannelsService';

/** Building blocks shared by the inbound channel cards (e-mail, webhooks, web forms, Slack). */

export const ADMIN_ROLES = ['admin', 'tenant_admin', 'global_admin'];

export const errorMessage = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

export type Confirm = { title: string; description: string; action: string; destructive?: boolean; run: () => Promise<void> } | null;

// ---------------------------------------------------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------------------------------------------------

export const ActiveBadge = ({ channel }: { channel: InboundChannel }) =>
  channel.isActive ? (
    <Badge variant="secondary" className="gap-1.5">
      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
      Receiving
    </Badge>
  ) : (
    <Badge variant="outline" className="gap-1.5">
      <CircleDashed className="h-3.5 w-3.5" aria-hidden="true" />
      Paused
    </Badge>
  );

export const Steps = ({ children }: { children: React.ReactNode }) => (
  <ol className="list-decimal space-y-2 pl-5 text-sm text-muted-foreground marker:font-medium marker:text-foreground">{children}</ol>
);

export const Mono = ({ children }: { children: React.ReactNode }) => <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem] text-foreground">{children}</code>;

export const CodeBlock = ({ children, label }: { children: string; label: string }) => (
  <pre tabIndex={0} aria-label={label} className="overflow-x-auto rounded-lg border bg-muted/50 p-4 font-mono text-[0.8125rem] leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
    {children}
  </pre>
);

export const CheckList = ({ checks }: { checks: InboundCheck[] }) => (
  <ul className="space-y-2" aria-label="Setup checks">
    {checks.map((check) => (
      <li key={check.name} className="flex items-start gap-2 text-sm">
        {check.ok ? (
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="Passed" />
        ) : (
          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-label="Needs attention" />
        )}
        <span>
          <span className="font-medium">{check.name}.</span> <span className="text-muted-foreground">{check.detail}</span>
        </span>
      </li>
    ))}
  </ul>
);

const STATUS_STYLE: Record<InboundActivity['status'], string> = {
  processed: 'text-emerald-700 dark:text-emerald-400',
  ignored: 'text-muted-foreground',
  rejected: 'text-amber-700 dark:text-amber-400',
  failed: 'text-destructive',
  processing: 'text-muted-foreground',
};

export const ActivityList = ({ channelId, refreshKey }: { channelId: string; refreshKey: number }) => {
  const [items, setItems] = useState<InboundActivity[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    inboundChannelsService
      .activity(channelId)
      .then((rows) => !cancelled && setItems(Array.isArray(rows) ? rows : []))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [channelId, refreshKey]);

  if (failed) return <p className="text-sm text-muted-foreground">Recent activity could not be loaded.</p>;
  if (!items) return <Skeleton className="h-16 w-full" />;
  if (items.length === 0) return <p className="text-sm text-muted-foreground">Nothing received yet. Use "Send test ticket" to try it.</p>;

  return (
    <ul className="divide-y rounded-lg border" aria-label="Recent activity">
      {items.map((item, i) => (
        <li key={`${item.at}-${i}`} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-2 text-sm">
          <span className="min-w-0 truncate">
            <span className={cn('font-medium capitalize', STATUS_STYLE[item.status])}>{item.status}</span>
            {item.sender && <span className="text-muted-foreground"> from {item.sender}</span>}
            {item.ticketId && <span className="text-muted-foreground"> · {item.ticketId}</span>}
            {item.reason && <span className="block text-xs text-muted-foreground">{item.reason}</span>}
          </span>
          <time className="text-xs text-muted-foreground" dateTime={item.at}>
            {new Date(item.at).toLocaleString()}
          </time>
        </li>
      ))}
    </ul>
  );
};

// ---------------------------------------------------------------------------------------------------------------------
// Shared channel settings form (defaults + e-mail rules)
// ---------------------------------------------------------------------------------------------------------------------

export const PRIORITY_DEFAULT = '__default';

export const splitList = (text: string) => text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);

export const ChannelSettingsForm = ({
  channel, disabled, onSave, saving, showEmailRules,
}: {
  channel: InboundChannel; disabled: boolean; saving: boolean; showEmailRules: boolean; onSave: (settings: InboundChannelSettings) => void;
}) => {
  const [category, setCategory] = useState(channel.config.defaultCategory || '');
  const [priority, setPriority] = useState(channel.config.defaultPriority || PRIORITY_DEFAULT);
  const [customAddress, setCustomAddress] = useState(channel.customAddress || '');
  const [allowed, setAllowed] = useState(channel.config.allowedSenderDomains.join(', '));
  const [blocked, setBlocked] = useState(channel.config.blockedSenders.join(', '));
  const [limit, setLimit] = useState(channel.config.maxPerSenderPerHour ? String(channel.config.maxPerSenderPerHour) : '');
  const id = (name: string) => `${channel.id}-${name}`;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      defaultCategory: category.trim() || null,
      defaultPriority: priority === PRIORITY_DEFAULT ? null : priority,
      ...(showEmailRules && {
        customAddress: customAddress.trim() || null,
        allowedSenderDomains: splitList(allowed),
        blockedSenders: splitList(blocked),
        maxPerSenderPerHour: limit.trim() ? Number(limit) : null,
      }),
    });
  };

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor={id('category')}>Category for new tickets</Label>
          <Input id={id('category')} value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Email" disabled={disabled} className="h-11" maxLength={100} />
        </div>
        <div className="space-y-2">
          <Label htmlFor={id('priority')}>Priority for new tickets</Label>
          <Select value={priority} onValueChange={setPriority} disabled={disabled}>
            <SelectTrigger id={id('priority')} className="h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={PRIORITY_DEFAULT}>Medium (default)</SelectItem>
              <SelectItem value="low">Low</SelectItem>
              <SelectItem value="high">High</SelectItem>
              <SelectItem value="critical">Critical</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {showEmailRules && (
        <>
          <div className="space-y-2">
            <Label htmlFor={id('custom')}>
              Your own support address <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input id={id('custom')} type="email" value={customAddress} onChange={(e) => setCustomAddress(e.target.value)} placeholder="support@yourcompany.com" disabled={disabled} className="h-11" />
            <p className="text-sm text-muted-foreground">
              If customers write to this address (forwarded to the provider), outgoing ticket e-mails use it as Reply-To instead of the generated address.
            </p>
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor={id('allowed')}>
                Only accept these sender domains <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input id={id('allowed')} value={allowed} onChange={(e) => setAllowed(e.target.value)} placeholder="acme.com, partner.org" disabled={disabled} className="h-11" />
            </div>
            <div className="space-y-2">
              <Label htmlFor={id('blocked')}>
                Block these senders <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input id={id('blocked')} value={blocked} onChange={(e) => setBlocked(e.target.value)} placeholder="spam@x.com, @junk.io" disabled={disabled} className="h-11" />
            </div>
          </div>
          <div className="space-y-2 sm:max-w-xs">
            <Label htmlFor={id('limit')}>Messages per sender per hour</Label>
            <Input id={id('limit')} type="number" min={1} max={1000} inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="30" disabled={disabled} className="h-11" />
          </div>
        </>
      )}

      <Button type="submit" className="min-h-11" disabled={disabled || saving}>
        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {saving ? 'Saving…' : 'Save settings'}
      </Button>
    </form>
  );
};

// ---------------------------------------------------------------------------------------------------------------------
// Shared actions bar (test / pause / rotate / remove)
// ---------------------------------------------------------------------------------------------------------------------

export interface ChannelCommon {
  overview: InboundOverview;
  isAdmin: boolean;
  reload: () => Promise<void>;
  askConfirm: (c: Confirm) => void;
}

export const useChannelActions = (channel: InboundChannel, { reload, askConfirm }: ChannelCommon) => {
  const [busy, setBusy] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ success: boolean; checks: InboundCheck[]; ticketId?: string | null } | null>(null);
  const [activityKey, setActivityKey] = useState(0);

  const guard = async (name: string, fn: () => Promise<void>, failTitle: string) => {
    setBusy(name);
    try {
      await fn();
    } catch (error) {
      toast({ title: failTitle, description: errorMessage(error, 'Please try again.'), variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  };

  const test = (createTicket: boolean) =>
    guard('test', async () => {
      const result = await inboundChannelsService.test(channel.id, createTicket);
      setTestResult({ success: result.success, checks: result.checks || [], ticketId: result.result?.ticketId });
      setActivityKey((k) => k + 1);
      await reload();
    }, 'Test failed');

  const setActive = (isActive: boolean) =>
    guard('active', async () => {
      await inboundChannelsService.update(channel.id, { isActive });
      toast({ title: isActive ? 'Receiving again' : 'Paused', description: isActive ? undefined : 'Incoming messages are rejected until you resume.' });
      await reload();
    }, 'Could not change the channel');

  const save = (settings: InboundChannelSettings) =>
    guard('save', async () => {
      await inboundChannelsService.update(channel.id, settings);
      toast({ title: 'Settings saved' });
      await reload();
    }, 'Could not save settings');

  const rotateUrl = () =>
    askConfirm({
      title: 'Create a new URL?',
      description: 'The current URL stops working immediately. Update it in your provider or sender right away, or messages will be lost.',
      action: 'Create new URL',
      run: async () => {
        await inboundChannelsService.rotate(channel.id, 'token');
        toast({ title: 'New URL created' });
        await reload();
      },
    });

  const remove = (what: string) =>
    askConfirm({
      title: `Remove ${what}?`,
      description: 'Messages sent to it are rejected from now on. Tickets that were already created stay.',
      action: 'Remove',
      destructive: true,
      run: async () => {
        await inboundChannelsService.remove(channel.id);
        toast({ title: `${what} removed` });
        await reload();
      },
    });

  return { busy, testResult, activityKey, test, setActive, save, rotateUrl, remove };
};

export const TestOutcome = ({ result }: { result: { success: boolean; checks: InboundCheck[]; ticketId?: string | null } | null }) => (
  <div role="status" aria-live="polite" className="space-y-3">
    {result && (
      <>
        {result.ticketId && (
          <p className="flex items-center gap-2 text-sm font-medium text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            Test ticket {result.ticketId} created.
          </p>
        )}
        <CheckList checks={result.checks} />
      </>
    )}
  </div>
);

