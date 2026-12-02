import { apiClient } from '@/lib/api-client';

/**
 * MCP client (integration-engine, through the gateway at /api/integrations/mcp-servers): remote Model Context Protocol
 * servers a tenant administrator connected, and the tools they offer. Credentials are write-only: the server only says
 * whether one is set. Local command (stdio) servers are not supported.
 */

export type McpTransport = 'auto' | 'http' | 'sse';
export type McpAuthType = 'none' | 'bearer' | 'header';

export interface JsonSchema {
  type?: string | string[];
  title?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: unknown[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  format?: string;
  items?: JsonSchema;
}

export interface McpTool {
  name: string;
  title: string | null;
  description: string;
  inputSchema: JsonSchema;
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean } | null;
  enabled: boolean;
}

export interface McpServer {
  id: string;
  name: string;
  url: string;
  transport: McpTransport;
  authType: McpAuthType;
  authHeaderName: string | null;
  secretSet: boolean;
  enabled: boolean;
  toolCount: number;
  enabledToolCount: number;
  toolsFetchedAt: string | null;
  serverInfo: { name: string; version: string } | null;
  lastStatus: 'connected' | 'error' | null;
  lastError: string | null;
  lastCheckedAt: string | null;
  lastCall: { at: string; tool: string; status: 'success' | 'failure'; durationMs: number | null } | null;
  createdAt: string;
  updatedAt: string;
}

export interface McpServerInput {
  name: string;
  url: string;
  transport: McpTransport;
  authType: McpAuthType;
  authHeaderName?: string;
  /** Write-only. Omit (or leave empty) to keep the stored value. */
  secret?: string;
  enabled?: boolean;
}

export interface McpServerTools {
  serverId: string;
  serverName: string;
  tools: McpTool[];
}

export interface McpTestResult {
  server: McpServer;
  transport: string;
  tools: McpTool[];
  durationMs: number;
}

export interface McpCallResult {
  server: string;
  tool: string;
  isError: boolean;
  text: string;
  structuredContent?: unknown;
  truncated: boolean;
  durationMs: number;
  transport?: string;
}

export interface McpActivityRow {
  tool_name: string | null;
  operation: 'call_tool' | 'list_tools';
  source: 'api' | 'ticket' | 'workflow' | 'test';
  status: 'success' | 'failure';
  error_message: string | null;
  duration_ms: number | null;
  result_bytes: number | null;
  created_at: string;
}

const BASE = '/api/integrations/mcp-servers';

export const mcpClientService = {
  list: async () => {
    const rows = await apiClient.get<McpServer[]>(BASE);
    return Array.isArray(rows) ? rows : [];
  },
  create: (input: McpServerInput) => apiClient.post<McpServer>(BASE, input),
  update: (id: string, input: Partial<McpServerInput>) => apiClient.put<McpServer>(`${BASE}/${id}`, input),
  remove: (id: string) => apiClient.delete(`${BASE}/${id}`),
  test: (id: string) => apiClient.post<McpTestResult>(`${BASE}/${id}/test`, {}),
  tools: async (id: string) => {
    const rows = await apiClient.get<McpTool[]>(`${BASE}/${id}/tools`);
    return Array.isArray(rows) ? rows : [];
  },
  setEnabledTools: (id: string, enabled: string[]) => apiClient.put<{ server: McpServer; tools: McpTool[] }>(`${BASE}/${id}/tools`, { enabled }),
  activity: async (id: string, limit = 8) => {
    const rows = await apiClient.get<McpActivityRow[]>(`${BASE}/${id}/activity`, { params: { limit } });
    return Array.isArray(rows) ? rows : [];
  },
  /** Enabled tools of enabled servers (staff): feeds the workflow form and the ticket "Run tool" dialog. */
  available: async () => {
    const rows = await apiClient.get<McpServerTools[]>(`${BASE}/tools`);
    return Array.isArray(rows) ? rows : [];
  },
  call: (serverId: string, tool: string, args: Record<string, unknown>, ticketId?: string) =>
    apiClient.post<McpCallResult>(`${BASE}/${serverId}/call`, { tool, arguments: args, ...(ticketId ? { ticketId } : {}) }),
};
