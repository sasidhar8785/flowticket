import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, StickyNote } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import TicketService from '@/services/ticketService';
import { mcpClientService, type McpCallResult, type McpServerTools } from '@/services/mcpClientService';
import { ToolArgumentsForm } from './ToolArgumentsForm';
import { argFields, cleanValues, prefillFromTicket, validateValues, type TicketLike } from './schemaForm';

export const TICKET_COMMENTS_CHANGED_EVENT = 'ticket-comments-changed';

/**
 * "Run tool" on a ticket (staff only): pick an enabled MCP tool, check the arguments (prefilled from the ticket), run it,
 * read the result and, if it is useful, add it to the ticket as an internal note. Customers never see this dialog, and the
 * server refuses the call for them anyway.
 */
export const McpRunToolDialog = ({
  open, onClose, ticketId, ticket, servers,
}: {
  open: boolean;
  onClose: () => void;
  ticketId: string;
  ticket?: TicketLike;
  servers: McpServerTools[];
}) => {
  const [serverId, setServerId] = useState('');
  const [toolName, setToolName] = useState('');
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [showErrors, setShowErrors] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<McpCallResult | null>(null);
  const [posting, setPosting] = useState(false);
  const [posted, setPosted] = useState(false);

  const server = servers.find((s) => s.serverId === serverId);
  const tool = server?.tools.find((t) => t.name === toolName);
  const fields = useMemo(() => argFields(tool?.inputSchema), [tool]);

  // start with the only server / tool when there is just one choice
  useEffect(() => {
    if (!open) return;
    const first = servers[0];
    setServerId(servers.length === 1 ? first.serverId : '');
    setToolName(servers.length === 1 && first.tools.length === 1 ? first.tools[0].name : '');
    setResult(null); setError(null); setPosted(false); setShowErrors(false);
  }, [open, servers]);

  useEffect(() => {
    setValues(prefillFromTicket(fields, ticket));
    setResult(null); setError(null); setPosted(false); setShowErrors(false);
  }, [fields, ticket]);

  const errors = validateValues(fields, values);

  const run = async () => {
    if (!server || !tool) return;
    setShowErrors(true);
    if (Object.keys(errors).length > 0) return;
    setRunning(true);
    setError(null);
    setResult(null);
    setPosted(false);
    try {
      setResult(await mcpClientService.call(server.serverId, tool.name, cleanValues(fields, values), ticketId));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The tool call failed');
    } finally {
      setRunning(false);
    }
  };

  const postNote = async () => {
    if (!result || !tool) return;
    setPosting(true);
    try {
      await TicketService.addComment(ticketId, `MCP tool "${tool.title || tool.name}" (${result.server}):\n\n${result.text || '(no output)'}`.slice(0, 10000), { isInternal: true });
      setPosted(true);
      window.dispatchEvent(new CustomEvent(TICKET_COMMENTS_CHANGED_EVENT, { detail: { ticketId } }));
      toast({ title: 'Internal note added' });
    } catch (e) {
      toast({ title: "Couldn't add the note", description: e instanceof Error ? e.message : 'Try again.', variant: 'destructive' });
    } finally {
      setPosting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !running && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Run tool</DialogTitle>
          <DialogDescription>Run a tool on a connected MCP server with details from this ticket. Only tools an administrator enabled are listed.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="run-tool-server">Server</Label>
            <Select value={serverId || undefined} onValueChange={(v) => { setServerId(v); setToolName(''); }} disabled={running}>
              <SelectTrigger id="run-tool-server" className="h-11"><SelectValue placeholder="Choose a server" /></SelectTrigger>
              <SelectContent>{servers.map((s) => <SelectItem key={s.serverId} value={s.serverId}>{s.serverName}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {server && (
            <div className="space-y-1.5">
              <Label htmlFor="run-tool-tool">Tool</Label>
              <Select value={toolName || undefined} onValueChange={setToolName} disabled={running}>
                <SelectTrigger id="run-tool-tool" className="h-11"><SelectValue placeholder="Choose a tool" /></SelectTrigger>
                <SelectContent>{server.tools.map((t) => <SelectItem key={t.name} value={t.name}>{t.title || t.name}</SelectItem>)}</SelectContent>
              </Select>
              {tool?.description && <p className="text-sm text-muted-foreground">{tool.description}</p>}
              {tool?.annotations?.destructiveHint && <p className="text-sm text-amber-700 dark:text-amber-400">This tool may change or delete data on the server.</p>}
            </div>
          )}
          {tool && (
            <ToolArgumentsForm idPrefix={`run-${tool.name}`} fields={fields} values={values} errors={showErrors ? errors : {}} disabled={running}
              onChange={(name, value) => { setValues((p) => ({ ...p, [name]: value })); setResult(null); setPosted(false); }} />
          )}

          <div role="alert" className="min-h-5">
            {error && (
              <p className="flex items-start gap-2 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{error}</span>
              </p>
            )}
          </div>

          {result && (
            <section aria-label="Result" className="space-y-2">
              <p className={`flex items-center gap-2 text-sm font-medium ${result.isError ? 'text-destructive' : 'text-emerald-700 dark:text-emerald-400'}`}>
                {result.isError ? <AlertCircle className="h-4 w-4" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
                {result.isError ? 'The tool reported an error' : 'Done'} <span className="font-normal text-muted-foreground">· {result.durationMs} ms</span>
              </p>
              <pre tabIndex={0} aria-label="Tool result" className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/50 p-3 font-mono text-[0.8125rem] leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {result.text || '(no output)'}
              </pre>
            </section>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" className="min-h-11" onClick={onClose} disabled={running}>Close</Button>
          {result && !result.isError && (
            <Button variant="outline" className="min-h-11" onClick={postNote} disabled={posting || posted}>
              {posting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <StickyNote className="mr-2 h-4 w-4" aria-hidden="true" />}
              {posted ? 'Note added' : 'Add as internal note'}
            </Button>
          )}
          <Button className="min-h-11" onClick={run} disabled={running || !tool}>
            {running && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            {running ? 'Running' : result ? 'Run again' : 'Run tool'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default McpRunToolDialog;
