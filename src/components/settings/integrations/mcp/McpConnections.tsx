import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Bot, Loader2 } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { cn } from '@/lib/utils';
import { roleLabel, scopeLabel, timeAgo, visibleScopes } from './mcpServerApi';
import {
  allowOAuthClient, blockOAuthClient, listOAuthClients, listOAuthConnections, revokeOAuthConnection,
  type OAuthClient, type OAuthConnection,
} from './mcpOAuthApi';

const absolute = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
const RECENT_MS = 15 * 60 * 1000;

interface Props {
  /** 'organization': administrators see every connection and app of the organization. 'mine': only the signed-in person's own. */
  mode: 'organization' | 'mine';
}

/**
 * Assistants that signed in with OAuth (claude.ai, ChatGPT, other remote-MCP clients): which app, which person, what it may do,
 * when it last worked, with Revoke. Administrators also see the apps behind them and can revoke an app for the whole
 * organization (everything it holds ends now and nobody can approve it again until it is allowed again).
 */
export const McpConnections = ({ mode }: Props) => {
  const organization = mode === 'organization';
  const { confirm, confirmDialog } = useConfirm();
  const [connections, setConnections] = useState<OAuthConnection[] | null>(null);
  const [clients, setClients] = useState<OAuthClient[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const [list, apps] = await Promise.all([listOAuthConnections(organization), organization ? listOAuthClients() : Promise.resolve([])]);
      setConnections(list);
      setClients(apps);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load the connections.");
      setConnections((current) => current ?? []);
    }
  }, [organization]);

  useEffect(() => { load(); }, [load]);

  const revoke = async (c: OAuthConnection) => {
    const ok = await confirm({
      title: `Disconnect ${c.client.name}?`,
      description: organization && c.user.name
        ? `${c.client.name} loses access to FlowTicket as ${c.user.name} immediately. They can connect it again later.`
        : `${c.client.name} loses access to your FlowTicket account immediately. You can connect it again later.`,
      confirmLabel: 'Disconnect',
      destructive: true,
    });
    if (!ok) return;
    setBusy(c.id);
    try {
      await revokeOAuthConnection(c.id);
      toast.success('Assistant disconnected');
      await load();
    } catch (e) {
      toast.error("Couldn't disconnect it", e instanceof Error ? e.message : 'Try again.');
    } finally {
      setBusy(null);
    }
  };

  const block = async (app: OAuthClient) => {
    const ok = await confirm({
      title: `Block ${app.name} for everyone?`,
      description: `Every connection ${app.name} has in your organization ends now, and nobody here can connect it again until you allow it.`,
      confirmLabel: 'Block app',
      destructive: true,
    });
    if (!ok) return;
    setBusy(app.id);
    try {
      await blockOAuthClient(app.id);
      toast.success('App blocked');
      await load();
    } catch (e) {
      toast.error("Couldn't block the app", e instanceof Error ? e.message : 'Try again.');
    } finally {
      setBusy(null);
    }
  };

  const allow = async (app: OAuthClient) => {
    setBusy(app.id);
    try {
      await allowOAuthClient(app.id);
      toast.success('App allowed again');
      await load();
    } catch (e) {
      toast.error("Couldn't allow the app", e instanceof Error ? e.message : 'Try again.');
    } finally {
      setBusy(null);
    }
  };

  if (connections === null) {
    return (
      <div className="grid gap-3 lg:grid-cols-2" aria-busy="true" aria-label="Loading connections">
        <Skeleton className="h-40 rounded-xl" />
        <Skeleton className="h-40 rounded-xl" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" aria-hidden="true" />
          <AlertTitle>Connections could not be loaded</AlertTitle>
          <AlertDescription className="space-y-3">
            <p>{error}</p>
            <Button variant="outline" className="min-h-11" onClick={load}>Try again</Button>
          </AlertDescription>
        </Alert>
      )}

      {!error && connections.length === 0 && (
        <div className="rounded-xl border border-dashed py-10 text-center">
          <Bot className="mx-auto mb-3 h-9 w-9 text-muted-foreground" aria-hidden="true" />
          <p className="font-medium">No assistants signed in yet</p>
          <p className="mx-auto max-w-md px-4 text-sm text-muted-foreground">
            {organization
              ? 'Add FlowTicket as a custom connector in claude.ai or ChatGPT with the server URL above. People sign in with their FlowTicket account and their assistant shows up here.'
              : 'When you connect an assistant such as Claude or ChatGPT to FlowTicket, it shows up here and you can disconnect it at any time.'}
          </p>
        </div>
      )}

      {connections.length > 0 && (
        <ul className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3" aria-label="Assistants signed in with OAuth">
          {connections.map((c) => {
            const recent = c.lastUsedAt && Date.now() - Date.parse(c.lastUsedAt) <= RECENT_MS;
            return (
              <li key={c.id} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-semibold">{c.client.name}</p>
                    <p className="truncate font-mono text-xs text-muted-foreground">{c.client.redirectHosts.join(', ') || 'No address'}</p>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-2 text-sm font-medium">
                    <span className={cn('h-2.5 w-2.5 rounded-full', recent ? 'bg-emerald-500' : c.lastUsedAt ? 'bg-sky-500' : 'bg-muted-foreground')} aria-hidden="true" />
                    {recent ? 'Connected' : c.lastUsedAt ? 'Connected earlier' : 'Not used yet'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {visibleScopes(c.scopes).map((s) => (
                    <Badge key={s} variant="outline" className="font-normal">{scopeLabel(s)}</Badge>
                  ))}
                </div>
                <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-sm">
                  {organization && (
                    <>
                      <dt className="text-muted-foreground">Signed in as</dt>
                      <dd className="truncate">{c.user.name || c.user.email || 'Unknown'}{c.user.role ? ` (${roleLabel(c.user.role)})` : ''}</dd>
                    </>
                  )}
                  <dt className="text-muted-foreground">Last used</dt>
                  <dd title={absolute(c.lastUsedAt)}>{timeAgo(c.lastUsedAt)}</dd>
                  <dt className="text-muted-foreground">Connected on</dt>
                  <dd>{absolute(c.createdAt)}</dd>
                </dl>
                <Button
                  variant="outline"
                  className="mt-auto min-h-11 self-start text-destructive hover:text-destructive"
                  onClick={() => revoke(c)}
                  disabled={busy === c.id}
                  aria-label={`Disconnect ${c.client.name}${organization && c.user.name ? ` (${c.user.name})` : ''}`}
                >
                  {busy === c.id && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  Disconnect
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {organization && clients.length > 0 && (
        <section aria-labelledby="mcp-apps-heading" className="space-y-3">
          <div>
            <h3 id="mcp-apps-heading" className="font-semibold">Apps</h3>
            <p className="text-sm text-muted-foreground">Apps that people in your organization connected. Blocking an app disconnects everyone who used it and stops anyone from connecting it again.</p>
          </div>
          <ul className="divide-y rounded-xl border">
            {clients.map((app) => (
              <li key={app.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="min-w-0">
                  <p className="truncate font-medium">{app.name}{app.blocked && <Badge variant="destructive" className="ml-2 font-normal">Blocked</Badge>}</p>
                  <p className="text-sm text-muted-foreground">
                    <span className="font-mono text-xs">{app.redirectHosts.join(', ')}</span>
                    {' · '}{app.activeConnections} {app.activeConnections === 1 ? 'connection' : 'connections'}
                    {app.lastUsedAt ? ` · last used ${timeAgo(app.lastUsedAt).toLowerCase()}` : ''}
                  </p>
                </div>
                {app.blocked ? (
                  <Button variant="outline" className="min-h-11" onClick={() => allow(app)} disabled={busy === app.id} aria-label={`Allow ${app.name} again`}>Allow again</Button>
                ) : (
                  <Button variant="outline" className="min-h-11 text-destructive hover:text-destructive" onClick={() => block(app)} disabled={busy === app.id} aria-label={`Block ${app.name}`}>Block app</Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {confirmDialog}
    </div>
  );
};
