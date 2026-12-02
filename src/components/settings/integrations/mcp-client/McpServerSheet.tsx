import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Trash2 } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/hooks/use-toast';
import {
  mcpClientService, type McpActivityRow, type McpAuthType, type McpServer, type McpTool, type McpTransport,
} from '@/services/mcpClientService';
import { invalidateAvailableMcpTools } from './useAvailableMcpTools';
import { McpStatus, when } from './McpStatus';
import { McpToolsPanel } from './McpToolsPanel';

const TRANSPORTS: { value: McpTransport; label: string; hint: string }[] = [
  { value: 'auto', label: 'Automatic', hint: 'Tries Streamable HTTP first, then the older SSE transport.' },
  { value: 'http', label: 'Streamable HTTP', hint: 'The current MCP transport.' },
  { value: 'sse', label: 'SSE (older servers)', hint: 'The legacy HTTP + Server-Sent Events transport.' },
];
const AUTH_TYPES: { value: McpAuthType; label: string }[] = [
  { value: 'none', label: 'No authentication' },
  { value: 'bearer', label: 'Bearer token' },
  { value: 'header', label: 'Custom header' },
];

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

const Activity = ({ serverId, refreshKey }: { serverId: string; refreshKey: number }) => {
  const [rows, setRows] = useState<McpActivityRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    mcpClientService.activity(serverId).then((r) => !cancelled && setRows(r)).catch(() => !cancelled && setFailed(true));
    return () => { cancelled = true; };
  }, [serverId, refreshKey]);
  if (failed) return <p className="text-sm text-muted-foreground">Recent calls could not be loaded.</p>;
  if (!rows) return <Skeleton className="h-24 w-full" />;
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">Nothing yet. Connection tests and tool calls from workflows and tickets show up here. Arguments and results are never stored in this log.</p>;
  return (
    <ul className="divide-y rounded-xl border" aria-label="Recent calls">
      {rows.map((r, i) => (
        <li key={`${r.created_at}-${i}`} className="space-y-0.5 p-3 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="min-w-0 break-words">
              <span className={r.status === 'success' ? 'font-medium text-emerald-700 dark:text-emerald-400' : 'font-medium text-destructive'}>
                {r.status === 'success' ? 'Succeeded' : 'Failed'}
              </span>
              <span className="text-muted-foreground"> · {r.operation === 'list_tools' ? 'Connection test' : r.tool_name} · from {r.source}</span>
            </span>
            <time className="text-xs text-muted-foreground" dateTime={r.created_at}>{when(r.created_at)}{r.duration_ms != null ? ` · ${r.duration_ms} ms` : ''}</time>
          </div>
          {r.error_message && <p className="break-words text-xs text-muted-foreground">{r.error_message}</p>}
        </li>
      ))}
    </ul>
  );
};

/** Add or edit one MCP server: connection, tools (enable switches) and recent calls. */
export const McpServerSheet = ({
  open, server, onClose, onChanged,
}: {
  open: boolean;
  /** null = add a new server */
  server: McpServer | null;
  onClose: () => void;
  onChanged: (selectId?: string) => Promise<void> | void;
}) => {
  const [current, setCurrent] = useState<McpServer | null>(server);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [transport, setTransport] = useState<McpTransport>('auto');
  const [authType, setAuthType] = useState<McpAuthType>('none');
  const [headerName, setHeaderName] = useState('');
  const [secret, setSecret] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testNote, setTestNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [tools, setTools] = useState<McpTool[]>([]);
  const [toolsLoading, setToolsLoading] = useState(false);
  const [activityKey, setActivityKey] = useState(0);
  const [tab, setTab] = useState('connection');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    setCurrent(server);
    setName(server?.name ?? '');
    setUrl(server?.url ?? '');
    setTransport(server?.transport ?? 'auto');
    setAuthType(server?.authType ?? 'none');
    setHeaderName(server?.authHeaderName ?? '');
    setSecret('');
    setEnabled(server?.enabled ?? true);
    setError(null);
    setTestNote(null);
    setTab('connection');
    setTools([]);
  }, [server, open]);

  const loadTools = useCallback(async (id: string) => {
    setToolsLoading(true);
    try {
      setTools(await mcpClientService.tools(id));
    } catch {
      setTools([]);
    } finally {
      setToolsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open && current) loadTools(current.id);
  }, [open, current?.id, loadTools]); // eslint-disable-line react-hooks/exhaustive-deps

  const runTest = async (target: McpServer | null = current) => {
    if (!target) return;
    setTesting(true);
    setTestNote(null);
    try {
      const result = await mcpClientService.test(target.id);
      setCurrent(result.server);
      setTools(result.tools);
      setTestNote({ ok: true, text: `Connected over ${result.transport === 'sse' ? 'SSE' : 'Streamable HTTP'}. ${result.tools.length} tool${result.tools.length === 1 ? '' : 's'} found${result.server.serverInfo?.name ? ` on ${result.server.serverInfo.name}` : ''}.` });
      invalidateAvailableMcpTools();
      toast({ title: `${target.name} is connected`, description: `${result.tools.length} tool${result.tools.length === 1 ? '' : 's'} found. Switch on the ones your team may use.` });
      if (result.tools.length > 0) setTab('tools');
    } catch (e) {
      setTestNote({ ok: false, text: errorText(e, 'The connection test failed') });
    } finally {
      setTesting(false);
      setActivityKey((n) => n + 1);
      await onChanged();
    }
  };

  const save = async () => {
    setError(null);
    if (!name.trim()) return setError('Enter a name.');
    if (!url.trim()) return setError('Enter the server URL.');
    if (authType === 'header' && !headerName.trim()) return setError('Enter the header name.');
    if (authType !== 'none' && !secret.trim() && !(current?.secretSet && current.authType !== 'none')) {
      return setError(authType === 'bearer' ? 'Enter the bearer token.' : 'Enter the header value.');
    }
    setSaving(true);
    try {
      const input = {
        name: name.trim(), url: url.trim(), transport, authType, enabled,
        ...(authType === 'header' ? { authHeaderName: headerName.trim() } : {}),
        ...(authType !== 'none' && secret.trim() ? { secret: secret.trim() } : {}),
      };
      const saved = current ? await mcpClientService.update(current.id, input) : await mcpClientService.create(input);
      setSecret('');
      setCurrent(saved);
      invalidateAvailableMcpTools();
      toast({ title: current ? 'Server saved' : 'Server added', description: current ? undefined : 'Testing the connection next.' });
      await onChanged(saved.id);
      if (!current || saved.lastStatus === null) await runTest(saved);
    } catch (e) {
      setError(errorText(e, "The server couldn't be saved."));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!current) return;
    setRemoving(true);
    try {
      await mcpClientService.remove(current.id);
      invalidateAvailableMcpTools();
      toast({ title: `${current.name} removed` });
      setConfirmRemove(false);
      await onChanged();
      onClose();
    } catch (e) {
      toast({ title: "Couldn't remove the server", description: errorText(e, 'Please try again.'), variant: 'destructive' });
    } finally {
      setRemoving(false);
    }
  };

  const hint = TRANSPORTS.find((t) => t.value === transport)?.hint;
  const secretSaved = Boolean(current?.secretSet && current.authType === authType && authType !== 'none');

  return (
    <>
      <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader className="space-y-2 pr-6 text-left">
            <SheetTitle className="text-xl">{current ? current.name : 'Add MCP server'}</SheetTitle>
            {current && <McpStatus server={current} />}
            <SheetDescription>
              {current
                ? 'Connection, the tools you allow, and recent calls.'
                : 'Connect a remote MCP server. FlowTicket only connects to servers over the network; local command (stdio) servers are not supported.'}
            </SheetDescription>
          </SheetHeader>

          <Tabs value={tab} onValueChange={setTab} className="mt-6">
            <TabsList className="grid h-auto w-full grid-cols-3">
              <TabsTrigger value="connection" className="min-h-11">Connection</TabsTrigger>
              <TabsTrigger value="tools" className="min-h-11" disabled={!current}>Tools</TabsTrigger>
              <TabsTrigger value="activity" className="min-h-11" disabled={!current}>Calls</TabsTrigger>
            </TabsList>

            <TabsContent value="connection" className="mt-5 space-y-5">
              <div className="space-y-2">
                <Label htmlFor="mcp-name">Name</Label>
                <Input id="mcp-name" className="h-11" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="Order lookup" autoComplete="off" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="mcp-url">Server URL</Label>
                <Input id="mcp-url" className="h-11" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" autoComplete="off" spellCheck={false} />
                <p className="text-sm text-muted-foreground">Private and local addresses are refused unless the server administrator allows them.</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="mcp-transport">Transport</Label>
                <Select value={transport} onValueChange={(v) => setTransport(v as McpTransport)}>
                  <SelectTrigger id="mcp-transport" className="h-11"><SelectValue /></SelectTrigger>
                  <SelectContent>{TRANSPORTS.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
                </Select>
                {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="mcp-auth">Authentication</Label>
                <Select value={authType} onValueChange={(v) => setAuthType(v as McpAuthType)}>
                  <SelectTrigger id="mcp-auth" className="h-11"><SelectValue /></SelectTrigger>
                  <SelectContent>{AUTH_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              {authType === 'header' && (
                <div className="space-y-2">
                  <Label htmlFor="mcp-header">Header name</Label>
                  <Input id="mcp-header" className="h-11" value={headerName} onChange={(e) => setHeaderName(e.target.value)} placeholder="X-Api-Key" autoComplete="off" spellCheck={false} />
                </div>
              )}
              {authType !== 'none' && (
                <div className="space-y-2">
                  <Label htmlFor="mcp-secret">{authType === 'bearer' ? 'Bearer token' : 'Header value'}</Label>
                  <Input
                    id="mcp-secret" className="h-11" type="password" value={secret} onChange={(e) => setSecret(e.target.value)}
                    placeholder={secretSaved ? 'Saved. Leave empty to keep it.' : 'Paste the secret'} autoComplete="new-password" spellCheck={false}
                  />
                  <p className="text-sm text-muted-foreground">Stored encrypted. It is never shown again, not even to administrators.</p>
                </div>
              )}
              <div className="flex min-h-11 items-center justify-between gap-4 rounded-xl border p-3">
                <div>
                  <Label htmlFor="mcp-enabled" className="cursor-pointer">Server enabled</Label>
                  <p className="text-sm text-muted-foreground">Turn off to stop all workflows and tickets from using it.</p>
                </div>
                <Switch id="mcp-enabled" checked={enabled} onCheckedChange={setEnabled} />
              </div>

              <div role="alert" className="min-h-5">
                {error && (
                  <p className="flex items-start gap-2 text-sm text-destructive">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{error}</span>
                  </p>
                )}
              </div>
              {testNote && (
                <Alert variant={testNote.ok ? 'default' : 'destructive'}>
                  {testNote.ok ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : <AlertCircle className="h-4 w-4" aria-hidden="true" />}
                  <AlertTitle>{testNote.ok ? 'Connection works' : 'Connection failed'}</AlertTitle>
                  <AlertDescription>{testNote.text}</AlertDescription>
                </Alert>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button className="min-h-11" onClick={save} disabled={saving || testing}>
                  {(saving || testing) && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                  {current ? 'Save changes' : 'Add and test connection'}
                </Button>
                {current && (
                  <Button variant="outline" className="min-h-11" onClick={() => runTest()} disabled={saving || testing}>
                    {testing && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                    Test connection
                  </Button>
                )}
                {current && (
                  <Button variant="ghost" className="min-h-11 text-destructive hover:text-destructive sm:ml-auto" onClick={() => setConfirmRemove(true)} disabled={saving || testing}>
                    <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
                    Remove
                  </Button>
                )}
              </div>
              {current?.lastStatus === 'error' && current.lastError && !testNote && (
                <p className="text-sm text-destructive">Last check failed: {current.lastError}</p>
              )}
            </TabsContent>

            <TabsContent value="tools" className="mt-5">
              {current && (toolsLoading ? <Skeleton className="h-32 w-full" aria-busy="true" /> : (
                <McpToolsPanel
                  server={current}
                  tools={tools}
                  onTools={(t, s) => { setTools(t); if (s) { setCurrent(s); void onChanged(); } }}
                  onTest={() => runTest()}
                  testing={testing}
                />
              ))}
              {testNote && !testNote.ok && <p className="mt-3 text-sm text-destructive">{testNote.text}</p>}
            </TabsContent>

            <TabsContent value="activity" className="mt-5">
              {current && <Activity serverId={current.id} refreshKey={activityKey} />}
            </TabsContent>
          </Tabs>
        </SheetContent>
      </Sheet>

      <AlertDialog open={confirmRemove} onOpenChange={(o) => !removing && setConfirmRemove(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {current?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Workflows that call its tools will fail until you pick another server. The saved token is deleted. The log of past calls is kept.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11" disabled={removing}>Cancel</AlertDialogCancel>
            <AlertDialogAction className="min-h-11 bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={(e) => { e.preventDefault(); remove(); }} disabled={removing}>
              {removing ? 'Removing' : 'Remove server'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
