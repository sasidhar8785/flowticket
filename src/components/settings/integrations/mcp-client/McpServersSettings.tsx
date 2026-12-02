import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Loader2, Plus, Server, ShieldAlert } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { HelpLink } from '@/components/help/HelpLink';
import { mcpClientService, type McpServer } from '@/services/mcpClientService';
import { invalidateAvailableMcpTools } from './useAvailableMcpTools';
import { McpServerSheet } from './McpServerSheet';
import { McpStatus, when } from './McpStatus';

const ADMIN_ROLES = ['admin', 'tenant_admin', 'global_admin'];
const TRANSPORT_LABEL = { auto: 'Automatic', http: 'Streamable HTTP', sse: 'SSE' } as const;

/**
 * "MCP servers" in the Integrations hub: remote Model Context Protocol servers whose tools can be used in workflows
 * (Call MCP tool) and from a ticket (Run tool). Status always comes from the server: "Connected" only after a real
 * connection test. Credentials are write-only.
 */
export const McpServersSettings = () => {
  const { user } = useAuth();
  const isAdmin = ADMIN_ROLES.includes(user?.role || '');
  const [servers, setServers] = useState<McpServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<McpServer | 'new' | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLoadError(null);
      setServers(await mcpClientService.list());
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'MCP servers could not be loaded');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // After the sheet saved something: refresh the list; a server that was just added becomes the one the sheet shows.
  const changed = async (selectId?: string) => {
    let rows: McpServer[] | null = null;
    try {
      rows = await mcpClientService.list();
      setServers(rows);
    } catch { /* the list keeps its last state; the next load shows the error */ }
    if (selectId) setEditing((prev) => (prev === 'new' ? rows?.find((r) => r.id === selectId) ?? null : prev));
  };

  const toggle = async (server: McpServer, enabled: boolean) => {
    setServers((rows) => rows.map((s) => (s.id === server.id ? { ...s, enabled } : s)));
    try {
      await mcpClientService.update(server.id, { enabled });
      invalidateAvailableMcpTools();
    } catch (e) {
      setServers((rows) => rows.map((s) => (s.id === server.id ? { ...s, enabled: server.enabled } : s)));
      toast({ title: `Couldn't ${enabled ? 'turn on' : 'turn off'} ${server.name}`, description: e instanceof Error ? e.message : 'Please try again.', variant: 'destructive' });
    }
  };

  const test = async (server: McpServer) => {
    setTestingId(server.id);
    try {
      const result = await mcpClientService.test(server.id);
      toast({ title: `${server.name} is connected`, description: `${result.tools.length} tool${result.tools.length === 1 ? '' : 's'} found.` });
      invalidateAvailableMcpTools();
    } catch (e) {
      toast({ title: `${server.name} could not be reached`, description: e instanceof Error ? e.message : 'The connection test failed.', variant: 'destructive' });
    } finally {
      setTestingId(null);
      load();
    }
  };

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading MCP servers">
        <Skeleton className="h-20 w-full" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-40 w-full rounded-xl" />)}
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" aria-hidden="true" />
        <AlertTitle>MCP servers could not be loaded</AlertTitle>
        <AlertDescription className="space-y-3">
          <p>{loadError}</p>
          <Button variant="outline" className="min-h-11" onClick={() => { setLoading(true); load(); }}>Try again</Button>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-3xl space-y-2">
          <h2 className="text-xl font-semibold tracking-tight">MCP servers</h2>
          <p className="text-muted-foreground">
            Connect remote Model Context Protocol servers to use their tools in workflows (the "Call MCP tool" action) and on tickets (Integrations, Run tool). You choose which tools are allowed.
          </p>
          <HelpLink doc="guides/MCP_CLIENT" className="-ml-1">Read the guide</HelpLink>
        </div>
        {isAdmin && (
          <Button className="min-h-11" onClick={() => setEditing('new')}>
            <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
            Add server
          </Button>
        )}
      </div>

      <Alert>
        <ShieldAlert className="h-4 w-4" aria-hidden="true" />
        <AlertTitle>Remote servers only</AlertTitle>
        <AlertDescription>
          FlowTicket connects to MCP servers over the network (Streamable HTTP or SSE). Local command (stdio) servers are not supported, because running commands would give workspace administrators control of the FlowTicket server. Addresses on private or local networks are refused unless the server administrator allows them.
        </AlertDescription>
      </Alert>

      {servers.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
            <Server className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
            <div className="space-y-1">
              <p className="text-lg font-medium">No MCP servers yet</p>
              <p className="text-muted-foreground">{isAdmin ? 'Add a server to make its tools available to your team.' : 'An administrator can add MCP servers here.'}</p>
            </div>
            {isAdmin && <Button className="min-h-11" onClick={() => setEditing('new')}>Add server</Button>}
          </CardContent>
        </Card>
      ) : (
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4" aria-label="MCP servers">
          {servers.map((server) => (
            <li key={server.id}>
              <Card className="flex h-full flex-col">
                <CardContent className="flex flex-1 flex-col gap-4 p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="break-words font-semibold">{server.name}</h3>
                      <p className="truncate font-mono text-xs text-muted-foreground" title={server.url}>{server.url}</p>
                    </div>
                    {isAdmin && (
                      <Switch checked={server.enabled} onCheckedChange={(v) => toggle(server, v)} aria-label={`${server.enabled ? 'Turn off' : 'Turn on'} ${server.name}`} className="mt-1 shrink-0" />
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <McpStatus server={server} />
                    <Badge variant="outline">{TRANSPORT_LABEL[server.transport]}</Badge>
                    {server.authType !== 'none' && <Badge variant="outline">{server.authType === 'bearer' ? 'Token' : 'Header'} saved</Badge>}
                  </div>
                  <dl className="space-y-1 text-sm">
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Tools enabled</dt>
                      <dd className="font-medium tabular-nums">{server.enabledToolCount} of {server.toolCount}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Last call</dt>
                      <dd className="min-w-0 text-right">
                        {server.lastCall ? (
                          <span className={server.lastCall.status === 'success' ? '' : 'text-destructive'}>
                            {server.lastCall.tool} · {server.lastCall.status === 'success' ? 'succeeded' : 'failed'} · {when(server.lastCall.at)}
                          </span>
                        ) : <span className="text-muted-foreground">None yet</span>}
                      </dd>
                    </div>
                  </dl>
                  {server.lastStatus === 'error' && server.lastError && <p className="break-words text-sm text-destructive">{server.lastError}</p>}
                  <div className="mt-auto flex flex-wrap gap-2 pt-1">
                    <Button variant="outline" className="min-h-11 flex-1" onClick={() => setEditing(server)}>{isAdmin ? 'Manage' : 'View'}</Button>
                    {isAdmin && (
                      <Button variant="outline" className="min-h-11 flex-1" onClick={() => test(server)} disabled={testingId === server.id}>
                        {testingId === server.id && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                        Test connection
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}

      {isAdmin && (
        <McpServerSheet
          open={editing !== null}
          server={editing && editing !== 'new' ? editing : null}
          onClose={() => setEditing(null)}
          onChanged={changed}
        />
      )}
    </div>
  );
};

export default McpServersSettings;
