import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, ExternalLink, Link2, Loader2, Play, Plug } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toast } from '@/hooks/use-toast';
import { ActionFields, withDefaults } from '@/components/settings/integrations/ActionFields';
import { IntegrationIcon } from '@/components/settings/integrations/IntegrationIcon';
import { integrationsService, prepareFields, type TicketActionProvider, type TicketLink } from '@/services/integrationsService';
import { McpRunToolDialog } from '@/components/settings/integrations/mcp-client/McpRunToolDialog';
import { useAvailableMcpTools } from '@/components/settings/integrations/mcp-client/useAvailableMcpTools';
import { getErrorMessage } from '@/lib/form-errors';

const CHANGED_EVENT = 'ticket-integration-action';

type PickedAction = { provider: TicketActionProvider; action: TicketActionProvider['actions'][number] };

/**
 * "Integrations" menu of the ticket page: run an action of a connected integration on this ticket
 * (create a Jira issue, post to Slack, page on-call ...) or run an enabled MCP tool ("Run tool"). Lists only connected
 * integrations; renders nothing when none is connected, no MCP tool is enabled, or the server cannot list them.
 */
export const TicketIntegrationsMenu = ({ ticketId, ticket }: { ticketId: string; ticket?: Record<string, unknown> }) => {
  const mcp = useAvailableMcpTools();
  const mcpServers = mcp.servers ?? [];
  const [runToolOpen, setRunToolOpen] = useState(false);
  const [providers, setProviders] = useState<TicketActionProvider[]>([]);
  const [picked, setPicked] = useState<PickedAction | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    integrationsService
      .ticketActions()
      .then((rows) => !cancelled && setProviders(rows))
      .catch(() => !cancelled && setProviders([]));
    return () => {
      cancelled = true;
    };
  }, []);

  if (providers.length === 0 && mcpServers.length === 0) return null;

  const open = (p: PickedAction) => {
    setPicked(p);
    setValues({});
    setError(null);
  };

  const resolved = picked ? withDefaults(picked.action.fields, values) : {};
  const missing = picked ? picked.action.fields.some((f) => f.required && !resolved[f.name]?.trim()) : false;

  const run = async () => {
    if (!picked) return;
    setRunning(true);
    setError(null);
    try {
      const result = await integrationsService.runTicketAction(picked.provider.id, ticketId, picked.action.name, prepareFields(picked.action.fields, resolved));
      toast({ title: result.message || `${picked.action.label} done`, description: result.link?.key ? `${picked.provider.name} ${result.link.key}` : undefined });
      window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: { ticketId } }));
      setPicked(null);
    } catch (e) {
      setError(getErrorMessage(e, 'The action failed'));
    } finally {
      setRunning(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" className="h-11">
            <Plug className="mr-2 h-4 w-4" aria-hidden="true" />
            Integrations
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          {providers.map((provider, index) => (
            <React.Fragment key={provider.id}>
              {index > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel className="flex items-center gap-2 text-xs uppercase tracking-wide text-muted-foreground">{provider.name}</DropdownMenuLabel>
              {provider.actions.map((action) => (
                <DropdownMenuItem key={`${provider.id}-${action.name}`} className="min-h-11" onSelect={() => open({ provider, action })}>
                  {action.label}
                </DropdownMenuItem>
              ))}
            </React.Fragment>
          ))}
          {mcpServers.length > 0 && (
            <>
              {providers.length > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel className="flex items-center gap-2 text-xs uppercase tracking-wide text-muted-foreground">MCP tools</DropdownMenuLabel>
              <DropdownMenuItem className="min-h-11" onSelect={() => setRunToolOpen(true)}>
                <Play className="mr-2 h-4 w-4" aria-hidden="true" />
                Run tool
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <McpRunToolDialog open={runToolOpen} onClose={() => setRunToolOpen(false)} ticketId={ticketId} ticket={ticket} servers={mcpServers} />

      <Dialog open={Boolean(picked)} onOpenChange={(o) => !o && !running && setPicked(null)}>
        <DialogContent className="sm:max-w-md">
          {picked && (
            <>
              <DialogHeader>
                <div className="flex items-center gap-3">
                  <IntegrationIcon icon={picked.provider.icon} />
                  <div>
                    <DialogTitle>{picked.action.label}</DialogTitle>
                    <DialogDescription>{picked.action.description || `Runs in ${picked.provider.name}.`}</DialogDescription>
                  </div>
                </div>
              </DialogHeader>
              {picked.action.fields.length > 0 && (
                <ActionFields idPrefix={`ticket-${picked.provider.id}-${picked.action.name}`} fields={picked.action.fields} values={resolved} onChange={(n, v) => setValues((p) => ({ ...p, [n]: v }))} disabled={running} />
              )}
              <div role="alert" className="min-h-5">
                {error && (
                  <p className="flex items-start gap-2 text-sm text-destructive">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{error}</span>
                  </p>
                )}
              </div>
              <DialogFooter className="gap-2 sm:gap-2">
                <Button variant="outline" className="min-h-11" onClick={() => setPicked(null)} disabled={running}>Cancel</Button>
                <Button className="min-h-11" onClick={run} disabled={running || missing}>
                  {running && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  {running ? 'Working' : 'Run'}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
};

/** External objects (issues, incidents, pages ...) created from this ticket. Renders nothing when there are none. */
export const TicketIntegrationLinks = ({ ticketId }: { ticketId: string }) => {
  const [links, setLinks] = useState<TicketLink[]>([]);

  const load = useCallback(() => {
    integrationsService.ticketLinks(ticketId).then(setLinks).catch(() => setLinks([]));
  }, [ticketId]);

  useEffect(() => {
    load();
    const onChanged = (e: Event) => (e as CustomEvent).detail?.ticketId === ticketId && load();
    window.addEventListener(CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(CHANGED_EVENT, onChanged);
  }, [load, ticketId]);

  if (links.length === 0) return null;

  return (
    <Card className="border-border">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <Link2 className="h-4 w-4" aria-hidden="true" />
          Linked in other tools
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {links.map((link, i) => (
            <li key={`${link.provider}-${link.key}-${i}`} className="flex min-h-11 items-center justify-between gap-3 py-2 text-sm">
              <span className="min-w-0">
                <span className="font-medium">{link.providerName}</span>
                <span className="text-muted-foreground"> {link.label || link.action}{link.key ? ` ${link.key}` : ''}</span>
              </span>
              {link.url && (
                <a href={link.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 shrink-0 items-center gap-1 text-primary underline-offset-4 hover:underline">
                  Open <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
};
