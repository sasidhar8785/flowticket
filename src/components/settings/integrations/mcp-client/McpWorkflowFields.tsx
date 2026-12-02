import React, { useEffect, useMemo } from 'react';
import { Link } from 'react-router';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ToolArgumentsForm } from './ToolArgumentsForm';
import { useAvailableMcpTools } from './useAvailableMcpTools';
import { argFields, cleanValues, pruneValues, suggestTemplates, validateValues } from './schemaForm';
import type { ActionConfigValues } from '@/components/workflow/actionCatalog';

/**
 * The three settings of the "Call MCP tool" workflow action that depend on what the tenant connected:
 * the server, the tool of that server and the tool's arguments (a form generated from the tool's input schema).
 * Selecting only ever changes one key; stale tool and argument values are cleaned up afterwards (an effect), because some
 * builders replace the whole config on every change.
 */

const NoServers = () => (
  <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
    No MCP server is available. An administrator can connect one and enable its tools in{' '}
    <Link to="/settings/integrations?tab=mcp-client" className="text-primary underline-offset-4 hover:underline">Integrations, MCP servers</Link>.
  </p>
);

type Kind = 'mcp_server' | 'mcp_tool' | 'mcp_arguments';

export const McpWorkflowField = ({
  kind, fieldKey, label, required, help, values, error, onChange, idPrefix,
}: {
  kind: Kind;
  fieldKey: string;
  label: string;
  required: boolean;
  help?: string;
  values: ActionConfigValues;
  error?: string;
  onChange: (key: string, value: any) => void;
  idPrefix: string;
}) => {
  const { servers, loading, error: loadError } = useAvailableMcpTools();
  const serverId = String(values.serverId ?? '');
  const toolName = String(values.toolName ?? '');
  const server = servers?.find((s) => s.serverId === serverId);
  const tool = server?.tools.find((t) => t.name === toolName);
  const fields = useMemo(() => argFields(tool?.inputSchema), [tool]);
  const id = `${idPrefix}-${fieldKey}`;

  // A tool that is gone (server switched, tool disabled) must not stay selected.
  useEffect(() => {
    if (!servers) return;
    if (kind === 'mcp_tool' && toolName && server && !tool) onChange('toolName', '');
  }, [servers, kind, toolName, server, tool, onChange]);

  // Arguments of another tool are dropped; a freshly chosen tool starts with ticket placeholders for obvious fields.
  const argsKey = JSON.stringify(Object.keys((values.arguments as object) || {}));
  useEffect(() => {
    if (kind !== 'mcp_arguments' || !tool) return;
    const current = (values.arguments as Record<string, unknown>) || {};
    const pruned = pruneValues(fields, current);
    if (Object.keys(pruned).length !== Object.keys(current).length) onChange('arguments', pruned);
    else if (values.arguments === undefined && fields.length > 0) {
      const suggested = suggestTemplates(fields.filter((f) => f.required));
      if (Object.keys(suggested).length > 0) onChange('arguments', suggested);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, tool, fields, argsKey]);

  if (loading) return <Skeleton className="h-11 w-full" aria-label="Loading MCP servers" />;
  if (loadError) return <p role="alert" className="text-sm text-destructive">{loadError}</p>;
  if (!servers || servers.length === 0) return kind === 'mcp_server' ? <div className="space-y-1.5"><Label>{label}</Label><NoServers /></div> : null;

  if (kind === 'mcp_server') {
    // a saved server that is no longer offered stays visible so the problem is not hidden
    return (
      <div className="space-y-1.5">
        <Label htmlFor={id}>{label}{required && <span className="text-destructive" aria-hidden="true"> *</span>}</Label>
        <Select value={serverId || undefined} onValueChange={(v) => onChange('serverId', v)}>
          <SelectTrigger id={id} className="h-11" aria-invalid={Boolean(error)}>
            <SelectValue placeholder="Choose an MCP server" />
          </SelectTrigger>
          <SelectContent>
            {servers.map((s) => <SelectItem key={s.serverId} value={s.serverId}>{s.serverName}</SelectItem>)}
            {serverId && !server && <SelectItem value={serverId}>Unavailable server (removed or turned off)</SelectItem>}
          </SelectContent>
        </Select>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : help ? <p className="text-sm text-muted-foreground">{help}</p> : null}
      </div>
    );
  }

  if (kind === 'mcp_tool') {
    if (!server) return null;
    return (
      <div className="space-y-1.5">
        <Label htmlFor={id}>{label}{required && <span className="text-destructive" aria-hidden="true"> *</span>}</Label>
        <Select value={toolName || undefined} onValueChange={(v) => onChange('toolName', v)}>
          <SelectTrigger id={id} className="h-11" aria-invalid={Boolean(error)}>
            <SelectValue placeholder="Choose a tool" />
          </SelectTrigger>
          <SelectContent>
            {server.tools.map((t) => <SelectItem key={t.name} value={t.name}>{t.title || t.name}</SelectItem>)}
          </SelectContent>
        </Select>
        {tool?.description && <p className="text-sm text-muted-foreground">{tool.description}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
    );
  }

  // arguments
  if (!tool) return null;
  const current = (values.arguments as Record<string, unknown>) || {};
  const errors = validateValues(fields, current);
  return (
    <fieldset className="space-y-3 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">{label}</legend>
      <p className="text-sm text-muted-foreground">Use "Insert ticket field" to fill a value from the ticket when the workflow runs.</p>
      <ToolArgumentsForm
        idPrefix={id}
        fields={fields}
        values={current}
        errors={errors}
        templates
        onChange={(name, value) => onChange('arguments', cleanValues(fields, { ...current, [name]: value }))}
      />
    </fieldset>
  );
};
