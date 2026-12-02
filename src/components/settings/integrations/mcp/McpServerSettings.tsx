import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Plus, RefreshCw } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import CopyField from '@/components/settings/inbound/CopyField';
import { SecretRevealDialog } from '@/components/settings/SecretRevealDialog';
import { useAuth } from '@/contexts/AuthContext';
import { HelpLink } from '@/components/help/HelpLink';
import { McpAssistantKeys } from './McpAssistantKeys';
import { McpConnections } from './McpConnections';
import { McpConnectorSetup } from './McpConnectorSetup';
import { McpCreateKeyDialog } from './McpCreateKeyDialog';
import { McpSnippets } from './McpSnippets';
import { listAssistantKeys, mcpServerUrl, probeServer, revokeKey, scopeLabel, type AssistantKey, type ServerState } from './mcpServerApi';
import { getOAuthInfo, type OAuthInfo } from './mcpOAuthApi';

const ADMIN_ROLES = ['admin', 'tenant_admin', 'global_admin'];

/** What an assistant can do, and which access it needs. Mirrors the tools of the MCP server (docs/guides/MCP_SERVER.md). */
const CAPABILITIES: { title: string; text: string; needs: string }[] = [
  { title: 'Search and read tickets', text: 'Find tickets by words, status, priority or assignee and read one with its latest comments.', needs: 'tickets:read' },
  { title: 'Create, reply and update', text: 'Open tickets, reply publicly, add internal notes (staff), change status, priority, category or assignee.', needs: 'tickets:write' },
  { title: 'Use the knowledge base', text: 'Search published articles and read them in full to answer questions.', needs: 'kb:read' },
  { title: 'Run workflows', text: 'List workflows and start the ones that use the "API call" trigger.', needs: 'workflows:run' },
  { title: 'Report on support', text: 'Ticket volume, response and resolution times, SLA compliance and satisfaction.', needs: 'metrics:read' },
  { title: 'Find people', text: 'Look up colleagues by name or e-mail, for example to assign a ticket.', needs: 'users:read' },
];

const ServerStatus = ({ state, onRecheck }: { state: ServerState; onRecheck: () => void }) => (
  <div className="flex flex-wrap items-center gap-3">
    {state === 'checking' && (
      <span role="status" className="inline-flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Checking the server…
      </span>
    )}
    {state === 'running' && (
      <span role="status" className="inline-flex items-center gap-2 text-sm font-medium text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Server is running
      </span>
    )}
    {state === 'unreachable' && (
      <span role="alert" className="inline-flex items-center gap-2 text-sm font-medium text-destructive">
        <AlertCircle className="h-4 w-4" aria-hidden="true" /> The server did not answer. Ask your administrator to check that the MCP service is running.
      </span>
    )}
    <Button type="button" variant="ghost" className="min-h-11 gap-2" onClick={onRecheck} disabled={state === 'checking'}>
      <RefreshCw className="h-4 w-4" aria-hidden="true" /> Check again
    </Button>
  </div>
);

/**
 * "AI assistants (MCP)": FlowTicket as an MCP server. Shows the Server URL and status, how to connect claude.ai and ChatGPT
 * (they sign in with OAuth, no key), the assistants that did, creates keys for tools that send a header (read-only by default,
 * optionally acting as a customer), lists them with last-used time, and gives copy-paste setup for Claude Code, Claude Desktop,
 * Cursor and VS Code. Keys live in the existing API keys store.
 */
const McpServerSettings = () => {
  const { user } = useAuth();
  const isAdmin = ADMIN_ROLES.includes(user?.role || '');
  const { confirm, confirmDialog } = useConfirm();
  const [info, setInfo] = useState<OAuthInfo | null>(null);
  // The exact address to paste: what the server itself publishes (its configured public address), else this site's own.
  const url = info?.serverUrl || mcpServerUrl();

  const [server, setServer] = useState<ServerState>('checking');
  const [keys, setKeys] = useState<AssistantKey[]>([]);
  const [loading, setLoading] = useState(isAdmin);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);

  const check = useCallback(async () => {
    setServer('checking');
    setServer(await probeServer());
  }, []);

  const load = useCallback(async () => {
    if (!isAdmin) return;
    try {
      setLoadError(null);
      setKeys(await listAssistantKeys());
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Couldn't load the keys.");
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => { check(); }, [check]);
  useEffect(() => {
    let ignore = false;
    getOAuthInfo().then((i) => { if (!ignore && i) setInfo(i); }).catch(() => { /* keep this site's own address */ });
    return () => { ignore = true; };
  }, []);
  useEffect(() => { load(); }, [load]);

  const revoke = async (key: AssistantKey) => {
    const ok = await confirm({
      title: `Revoke "${key.name}"?`,
      description: 'The assistant loses access immediately. This cannot be undone; you can always create a new key.',
      confirmLabel: 'Revoke key',
      destructive: true,
    });
    if (!ok) return;
    try {
      await revokeKey(key.id);
      toast.success('Key revoked');
      await load();
    } catch (err) {
      toast.error("Couldn't revoke the key", err instanceof Error ? err.message : 'Try again.');
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>AI assistants (MCP)</CardTitle>
          <CardDescription>
            Let Claude, ChatGPT, Cursor, VS Code and other AI assistants work with your helpdesk: search and read tickets, reply, update, search the knowledge base, run workflows and report on support.
            An assistant acts as the person who signed in (or whose key it is), inside your organization only, and can never do more than that person can.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <CopyField id="mcp-server-url" label="Server URL" value={url} hint="Paste this into the claude.ai or ChatGPT connector dialog and sign in with FlowTicket, no key needed. Tools that send a header use a key: Authorization: Bearer ft_…" />
          <ServerStatus state={server} onRecheck={check} />
          <HelpLink doc="guides/MCP_SERVER" className="-ml-1">Read the guide</HelpLink>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Connect from claude.ai or ChatGPT</CardTitle>
          <CardDescription>Web connectors sign in with OAuth: people use their own FlowTicket account, so there is no key to paste or leak.</CardDescription>
        </CardHeader>
        <CardContent>
          <McpConnectorSetup info={info} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Signed in with OAuth</CardTitle>
          <CardDescription>
            {isAdmin
              ? 'Assistants that people in your organization connected with their FlowTicket account. Disconnecting one takes effect on its next request.'
              : 'Assistants you connected with your FlowTicket account. Disconnecting one takes effect on its next request.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <McpConnections mode={isAdmin ? 'organization' : 'mine'} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <CardTitle>Connected with an API key</CardTitle>
              <CardDescription>For tools that send a header (Claude Code, Cursor, VS Code, scripts). One key per assistant, so you can see what each one does and revoke it on its own.</CardDescription>
            </div>
            {isAdmin && (
              <Button className="min-h-11" onClick={() => setCreating(true)}>
                <Plus className="mr-2 h-4 w-4" aria-hidden="true" /> Connect an assistant
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {!isAdmin ? (
            <p className="text-sm text-muted-foreground">Only administrators can create or revoke assistant keys. Ask yours for a key, then use the setup below.</p>
          ) : loading ? (
            <div className="grid gap-3 lg:grid-cols-2" aria-busy="true" aria-label="Loading assistant keys">
              <Skeleton className="h-40 rounded-xl" />
              <Skeleton className="h-40 rounded-xl" />
            </div>
          ) : loadError ? (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" aria-hidden="true" />
              <AlertTitle>Keys could not be loaded</AlertTitle>
              <AlertDescription className="space-y-3">
                <p>{loadError}</p>
                <Button variant="outline" className="min-h-11" onClick={() => { setLoading(true); load(); }}>Try again</Button>
              </AlertDescription>
            </Alert>
          ) : (
            <McpAssistantKeys keys={keys} canManage={isAdmin} onRevoke={revoke} />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Set up your assistant</CardTitle>
          <CardDescription>For tools that send an Authorization header: pick your app and paste the setup. New keys are filled in for you right after you create them. (claude.ai and ChatGPT use the connector steps above instead.)</CardDescription>
        </CardHeader>
        <CardContent>
          <McpSnippets url={url} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>What assistants can do</CardTitle>
          <CardDescription>Each key or sign-in only gets the abilities you allow. People with a customer role only ever see their own tickets and published articles.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {CAPABILITIES.map((c) => (
              <li key={c.title} className="rounded-xl border bg-card p-4">
                <p className="font-medium">{c.title}</p>
                <p className="mt-1 text-sm text-muted-foreground">{c.text}</p>
                <p className="mt-2 text-xs text-muted-foreground">Needs: {scopeLabel(c.needs)}</p>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <McpCreateKeyDialog open={creating} onClose={() => setCreating(false)} onCreated={(key) => { setCreating(false); setNewKey(key); load(); }} />
      <SecretRevealDialog
        open={newKey !== null}
        title="Your assistant's key"
        description="Paste it into your assistant's setup. The snippets below already contain it."
        secret={newKey ?? ''}
        onClose={() => setNewKey(null)}
      >
        {newKey && <McpSnippets url={url} apiKey={newKey} idPrefix="mcp-new" />}
      </SecretRevealDialog>
      {confirmDialog}
    </div>
  );
};

export default McpServerSettings;
