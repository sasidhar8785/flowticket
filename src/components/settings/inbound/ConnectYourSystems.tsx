import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { AlertCircle, ArrowRight, Bot, CheckCircle2, ChevronDown, CircleDashed, ClipboardList, KeyRound, Mail, MessageSquare, MessagesSquare, Webhook, Workflow, type LucideIcon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { inboundBaseUrl, inboundChannelsService, type IntakeMethod, type IntakeOverview, type MethodId } from '@/services/inboundChannelsService';
import CodeExamples from './CodeExamples';
import { apiAttachmentExamples, apiCreateExamples, methodExamples } from './intakeExamples';

/**
 * Settings > Integrations > Connect your systems: every way another system (or a person without an account) can raise a
 * ticket, with its status for this tenant, a plain explanation, a copyable example and a link to where it is set up.
 * Status comes from the server (GET /api/inbound-channels/overview): "Ready" only when it can create tickets right now.
 */

const ICONS: Record<MethodId, LucideIcon> = {
  api: KeyRound, webhook: Webhook, form: ClipboardList, email: Mail, slack: MessageSquare, teams: MessagesSquare, mcp: Bot, workflow: Workflow,
};

/** Who it is for, in the words of the person who has to choose. */
const USE_WHEN: Record<MethodId, string> = {
  api: 'You can write a little code, or a tool you use can call an API.',
  webhook: 'A monitoring or DevOps tool should open a ticket by itself when something breaks.',
  form: 'Customers or colleagues without an account should be able to ask for help on your website or intranet.',
  email: 'People already write to a support address.',
  slack: 'Your team lives in Slack.',
  teams: 'Your team lives in Microsoft Teams and you want no Azure setup.',
  mcp: 'People ask an AI assistant such as Claude or ChatGPT to log a ticket for them.',
  workflow: 'You want an automation to run first (enrich, route, approve) before a ticket is created.',
};

const STATUS = {
  ready: { label: 'Ready', icon: CheckCircle2, className: 'text-emerald-700 dark:text-emerald-400' },
  partial: { label: 'Needs attention', icon: AlertCircle, className: 'text-amber-700 dark:text-amber-400' },
  off: { label: 'Not set up', icon: CircleDashed, className: 'text-muted-foreground' },
} as const;

const actionLabel = (status: IntakeMethod['status']) => (status === 'ready' ? 'Manage' : status === 'partial' ? 'Finish setup' : 'Set up');

export interface ConnectNavigation {
  /** Open another tab of the Integrations page, optionally scrolling to a section of the Inbound tab. */
  openTab: (tab: 'inbound' | 'mcp' | 'connections', section?: string) => void;
}

const MethodCard = ({ method, examples, base, nav }: { method: IntakeMethod; examples: ReturnType<typeof methodExamples>[MethodId]; base: string; nav: ConnectNavigation }) => {
  const [open, setOpen] = useState(false);
  const Icon = ICONS[method.id];
  const status = STATUS[method.status];
  const StatusIcon = status.icon;
  const id = `method-${method.id}`;

  const action =
    method.id === 'api' ? (
      <Button asChild className="min-h-11"><Link to="/settings/api-keys">{actionLabel(method.status)}<ArrowRight className="h-4 w-4" aria-hidden="true" /></Link></Button>
    ) : method.id === 'workflow' ? (
      <Button asChild className="min-h-11"><Link to="/workflows">{method.status === 'ready' ? 'Open workflows' : 'Set up'}<ArrowRight className="h-4 w-4" aria-hidden="true" /></Link></Button>
    ) : (
      <Button className="min-h-11" onClick={() => nav.openTab(method.id === 'mcp' ? 'mcp' : 'inbound', method.id === 'mcp' ? undefined : method.id)}>
        {actionLabel(method.status)}<ArrowRight className="h-4 w-4" aria-hidden="true" />
      </Button>
    );

  return (
    <li className="flex flex-col rounded-xl border bg-card p-5" aria-labelledby={`${id}-title`} data-testid={id} data-status={method.status}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Icon className="h-5 w-5" aria-hidden="true" />
          </span>
          <h3 id={`${id}-title`} className="text-base font-semibold leading-tight">{method.title}</h3>
        </div>
        <Badge variant="outline" className={cn('shrink-0 gap-1.5 whitespace-nowrap', status.className)}>
          <StatusIcon className="h-3.5 w-3.5" aria-hidden="true" />
          {status.label}
        </Badge>
      </div>
      <p className="mt-3 text-sm text-muted-foreground">{method.summary}</p>
      <p className="mt-2 text-sm"><span className="font-medium">Good when: </span><span className="text-muted-foreground">{USE_WHEN[method.id]}</span></p>
      <p className={cn('mt-2 text-sm', method.status === 'partial' ? 'font-medium text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}>{method.detail}</p>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {action}
        <Button type="button" variant="ghost" className="min-h-11 gap-1.5" aria-expanded={open} aria-controls={`${id}-example`} onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide example' : 'Show example'}
          <ChevronDown className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} aria-hidden="true" />
        </Button>
      </div>
      {open && (
        <div id={`${id}-example`} className="mt-3 min-w-0">
          <CodeExamples examples={examples} name={`${method.title} example`} />
          {method.id === 'api' && <p className="mt-2 text-xs text-muted-foreground">Create the key under API keys; give it the &quot;Create and update tickets&quot; ability. Base address: {base}</p>}
        </div>
      )}
    </li>
  );
};

const ConnectYourSystems = ({ nav }: { nav: ConnectNavigation }) => {
  const [overview, setOverview] = useState<IntakeOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setOverview(await inboundChannelsService.connectOverview());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The overview could not be loaded');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const base = useMemo(() => inboundBaseUrl(overview?.publicBaseUrl ?? null), [overview?.publicBaseUrl]);
  const examples = useMemo(() => methodExamples(base), [base]);

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading">
        <Skeleton className="h-12 w-2/3" />
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-56 w-full" />)}
        </div>
      </div>
    );
  }

  if (error || !overview) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" aria-hidden="true" />
        <AlertTitle>The overview could not be loaded</AlertTitle>
        <AlertDescription className="space-y-3">
          <p>{error}</p>
          <Button variant="outline" className="min-h-11" onClick={load}>Try again</Button>
        </AlertDescription>
      </Alert>
    );
  }

  const ready = overview.methods.filter((m) => m.status === 'ready').length;

  return (
    <div className="space-y-10">
      <section className="space-y-2" aria-labelledby="connect-heading">
        <h2 id="connect-heading" className="text-xl font-semibold tracking-tight">Every way to raise a ticket</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Other systems and people can create tickets here in {overview.methods.length === 8 ? 'eight' : overview.methods.length} ways. Pick the ones that fit; each one is set up by you, only for your organization, and nothing is open until you turn it on.
        </p>
        <p className="text-sm" role="status">
          <span className="font-medium">{ready} of {overview.methods.length}</span>{' '}
          <span className="text-muted-foreground">ways are ready to receive tickets.</span>
        </p>
        {overview.encryption !== 'configured' && (
          <Alert>
            <AlertCircle className="h-4 w-4" aria-hidden="true" />
            <AlertTitle>Secrets cannot be stored on this server yet</AlertTitle>
            <AlertDescription>Webhooks, forms, e-mail and Slack need INTEGRATION_ENCRYPTION_KEY to be set by whoever runs this server. The REST API, AI assistants and workflows work without it.</AlertDescription>
          </Alert>
        )}
      </section>

      <ul className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3" aria-label="Ways to raise tickets">
        {overview.methods.map((m) => (
          <MethodCard key={m.id} method={m} examples={examples[m.id]} base={base} nav={nav} />
        ))}
      </ul>

      <section className="space-y-3" aria-labelledby="quickstart-heading">
        <div>
          <h2 id="quickstart-heading" className="text-xl font-semibold tracking-tight">Quick start: create a ticket from code</h2>
          <p className="max-w-3xl text-sm text-muted-foreground">
            This is the shortest route. <Link to="/settings/api-keys" className="text-primary underline-offset-4 hover:underline">Create an API key</Link> with the
            &quot;Create and update tickets&quot; ability, then send the request below. Repeating a request with the same <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">Idempotency-Key</code> returns the same ticket instead of a duplicate.
          </p>
        </div>
        <CodeExamples examples={apiCreateExamples(base)} name="Create a ticket" />
        <p className="text-sm text-muted-foreground">
          Every key has a limit on how many requests it may make per minute (600 unless you change it under API keys); above it the answer is <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">429</code> with a <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">Retry-After</code> header. You can also read a ticket (<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">GET /api/tickets/TICK-123</code>), change it (<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">PATCH /api/tickets/TICK-123</code> with only the fields to change) and add a comment (<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem]">POST /api/tickets/TICK-123/comments</code>).
        </p>
      </section>

      <section className="space-y-3" aria-labelledby="attach-heading">
        <div>
          <h2 id="attach-heading" className="text-xl font-semibold tracking-tight">Attach a file to a ticket</h2>
          <p className="max-w-3xl text-sm text-muted-foreground">
            A key with the &quot;Create and update tickets&quot; ability can add screenshots, logs and documents to a ticket it can change. The same rules as everywhere in FlowTicket apply: allowed file types, a size and count limit, and a safety check of the real content. To read the list or download a file, a key needs the &quot;Read tickets&quot; ability. A key made for one customer can only use its own tickets.
          </p>
        </div>
        <CodeExamples examples={apiAttachmentExamples(base)} name="Attach a file" />
      </section>

      <section className="rounded-xl border bg-muted/30 p-5">
        <h2 className="text-base font-semibold">Looking for the other direction?</h2>
        <p className="mt-1 text-sm text-muted-foreground">Sending ticket updates out to Slack, Teams, Jira, ServiceNow or PagerDuty is set up under Connections.</p>
        <Button variant="outline" className="mt-3 min-h-11" onClick={() => nav.openTab('connections')}>Open Connections</Button>
      </section>
    </div>
  );
};

export default ConnectYourSystems;
