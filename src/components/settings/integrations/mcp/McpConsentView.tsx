import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Loader2, ShieldCheck } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import type { ConsentDetails } from './mcpOAuthApi';

interface Props {
  details: ConsentDetails;
  busy: 'approve' | 'deny' | null;
  error: string | null;
  onApprove: (scopes: string[]) => void;
  onDeny: () => void;
}

/**
 * What a person sees when an assistant (claude.ai, ChatGPT, Claude Code ...) asks to connect: who is asking, where the
 * browser returns to, and exactly what it may do, one switch per ability. Allow is the one filled button; Deny sits beside it
 * (below on a phone). Everything is plain words: the server only lists abilities the person's role permits.
 */
export const McpConsentView = ({ details, busy, error, onApprove, onDeny }: Props) => {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(details.scopes.map((s) => s.id)));
  useEffect(() => setSelected(new Set(details.scopes.map((s) => s.id))), [details]);

  const { client, user, organization } = details;
  const isCustomer = user.role === 'viewer' || user.role === 'customer';
  const chosen = useMemo(() => details.scopes.filter((s) => selected.has(s.id)).map((s) => s.id), [details.scopes, selected]);
  const nothingChosen = chosen.length === 0;
  const working = busy !== null;

  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id); else next.delete(id);
      return next;
    });

  return (
    <Card className="w-full">
      <CardHeader className="space-y-3">
        <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
          <ShieldCheck className="h-4 w-4" aria-hidden="true" /> FlowTicket
        </div>
        <CardTitle id="consent-title" className="text-2xl leading-tight">
          Allow {client.name} to use FlowTicket?
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          {client.name} wants to connect to your account{organization ? <> in <span className="font-medium text-foreground">{organization}</span></> : null}. It will act as{' '}
          <span className="font-medium text-foreground">{user.name || user.email || 'you'}</span>
          {user.name && user.email ? <> ({user.email})</> : null} and can never do more than you can.
        </p>
      </CardHeader>

      <CardContent className="space-y-6">
        {details.blocked && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" aria-hidden="true" />
            <AlertTitle>This app is blocked</AlertTitle>
            <AlertDescription>An administrator blocked {client.name} for your organization, so it cannot be connected. Ask your administrator if you need it.</AlertDescription>
          </Alert>
        )}

        <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-2 rounded-xl border bg-muted/40 p-4 text-sm">
          <dt className="text-muted-foreground">App</dt>
          <dd className="break-words font-medium">{client.name}</dd>
          <dt className="text-muted-foreground">Returns to</dt>
          <dd className="break-all font-mono text-xs leading-6" data-testid="redirect-host">{client.redirectHost}</dd>
        </dl>

        {!details.blocked && (
          <section aria-labelledby="consent-abilities" className="space-y-2">
            <h2 id="consent-abilities" className="text-sm font-semibold">It will be able to</h2>
            <ul className="divide-y rounded-xl border">
              {details.scopes.map((scope) => {
                const id = `consent-scope-${scope.id.replace(/[^a-z]/gi, '-')}`;
                return (
                  <li key={scope.id}>
                    <label htmlFor={id} className="flex min-h-11 cursor-pointer items-start gap-4 p-4">
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{scope.label}</span>
                          {scope.writes && <Badge variant="outline" className="font-normal">Can make changes</Badge>}
                        </span>
                        <span className="mt-0.5 block text-sm text-muted-foreground">{scope.text}</span>
                      </span>
                      <Switch id={id} className="mt-0.5" checked={selected.has(scope.id)} onCheckedChange={(on) => toggle(scope.id, on)} disabled={working} aria-label={scope.label} />
                    </label>
                  </li>
                );
              })}
            </ul>
            {details.unavailable.length > 0 && (
              <p className="text-sm text-muted-foreground" data-testid="unavailable">
                Not available for your account: {details.unavailable.map((s) => s.label.toLowerCase()).join(', ')}.
                {isCustomer ? ' Customer accounts can only read their own tickets and the knowledge base.' : ''}
              </p>
            )}
          </section>
        )}

        <p className="text-sm text-muted-foreground">
          {client.name} registered itself with FlowTicket, so its name is not verified. Only continue if you just started this connection from that app.
          You can disconnect it at any time from your profile.
        </p>

        {error && (
          <Alert variant="destructive" role="alert">
            <AlertCircle className="h-4 w-4" aria-hidden="true" />
            <AlertTitle>Could not continue</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" className="min-h-11 sm:min-w-28" onClick={onDeny} disabled={working}>
            {busy === 'deny' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Deny
          </Button>
          {!details.blocked && (
            <Button type="button" className="min-h-11 sm:min-w-36" onClick={() => onApprove(chosen)} disabled={working || nothingChosen}>
              {busy === 'approve' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Allow access
            </Button>
          )}
        </div>
        {nothingChosen && !details.blocked && <p className="-mt-3 text-right text-sm text-muted-foreground">Turn on at least one ability to allow access, or choose Deny.</p>}
      </CardContent>
    </Card>
  );
};
