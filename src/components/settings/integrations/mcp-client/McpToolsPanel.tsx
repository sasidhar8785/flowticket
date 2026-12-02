import React, { useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/hooks/use-toast';
import { mcpClientService, type McpServer, type McpTool } from '@/services/mcpClientService';
import { invalidateAvailableMcpTools } from './useAvailableMcpTools';
import { argFields } from './schemaForm';
import { when } from './McpStatus';

/** Tools of one server with an enable switch each. Tools start disabled; only enabled tools can be used in workflows and on tickets. */
export const McpToolsPanel = ({
  server, tools, onTools, onTest, testing,
}: {
  server: McpServer;
  tools: McpTool[];
  onTools: (tools: McpTool[], server?: McpServer) => void;
  onTest: () => void;
  testing: boolean;
}) => {
  const [saving, setSaving] = useState(false);

  const save = async (next: McpTool[]) => {
    const previous = tools;
    onTools(next);
    setSaving(true);
    try {
      const result = await mcpClientService.setEnabledTools(server.id, next.filter((t) => t.enabled).map((t) => t.name));
      onTools(result.tools, result.server);
      invalidateAvailableMcpTools();
    } catch (error) {
      onTools(previous);
      toast({ title: "Couldn't save the enabled tools", description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const toggle = (name: string, enabled: boolean) => save(tools.map((t) => (t.name === name ? { ...t, enabled } : t)));
  const setAll = (enabled: boolean) => save(tools.map((t) => ({ ...t, enabled })));
  const enabledCount = tools.filter((t) => t.enabled).length;

  if (tools.length === 0) {
    return (
      <div className="space-y-4 rounded-xl border border-dashed p-6 text-center">
        <p className="text-sm text-muted-foreground">
          {server.toolsFetchedAt ? 'This server did not list any tools.' : 'No tools yet. Test the connection to list what this server offers.'}
        </p>
        <Button className="min-h-11" onClick={onTest} disabled={testing}>
          {testing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />}
          Test connection
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {enabledCount} of {tools.length} enabled{server.toolsFetchedAt ? ` · listed ${when(server.toolsFetchedAt)}` : ''}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" className="min-h-11" onClick={() => setAll(true)} disabled={saving || enabledCount === tools.length}>Enable all</Button>
          <Button variant="outline" className="min-h-11" onClick={() => setAll(false)} disabled={saving || enabledCount === 0}>Disable all</Button>
          <Button variant="outline" className="min-h-11" onClick={onTest} disabled={testing}>
            {testing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />}
            Refresh list
          </Button>
        </div>
      </div>
      <ul className="divide-y rounded-xl border" aria-label="Tools">
        {tools.map((tool) => {
          const fields = argFields(tool.inputSchema);
          const id = `mcp-tool-${server.id}-${tool.name}`;
          return (
            <li key={tool.name} className="flex items-start justify-between gap-4 p-4">
              <div className="min-w-0 space-y-1">
                <label htmlFor={id} className="block cursor-pointer break-words font-medium">{tool.title || tool.name}</label>
                {tool.title && <p className="font-mono text-xs text-muted-foreground">{tool.name}</p>}
                {tool.description && <p className="text-sm text-muted-foreground">{tool.description}</p>}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {tool.annotations?.readOnlyHint && <Badge variant="secondary">Read only</Badge>}
                  {tool.annotations?.destructiveHint && <Badge variant="destructive">May change or delete data</Badge>}
                  <span className="text-xs text-muted-foreground">
                    {fields.length === 0 ? 'No arguments' : `Arguments: ${fields.map((f) => `${f.name}${f.required ? '*' : ''}`).join(', ')}`}
                  </span>
                </div>
              </div>
              <div className="flex min-h-11 shrink-0 items-center">
                <Switch id={id} checked={tool.enabled} disabled={saving} onCheckedChange={(v) => toggle(tool.name, v)} aria-label={`Enable ${tool.title || tool.name}`} />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
};
