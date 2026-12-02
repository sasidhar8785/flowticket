import { apiClient, API_BASE_URL } from '@/lib/api-client';

/** Everything the "AI assistants" tab needs from the server: keys, members, server status. Keys use the existing API keys API. */

/** Keys created from this tab carry this description so the tab can tell them apart from keys for scripts. */
export const MCP_KEY_DESCRIPTION = 'AI assistant (MCP)';

export interface ScopeOption {
  id: string;
  label: string;
  hint: string;
  /** Pre-selected for a new assistant key (read-only access). */
  defaultOn: boolean;
  /** Only meaningful for support staff; a customer key never gets these tools. */
  staffOnly: boolean;
}

export const SCOPE_OPTIONS: ScopeOption[] = [
  { id: 'tickets:read', label: 'Read tickets', hint: 'Search and open tickets and read their comments.', defaultOn: true, staffOnly: false },
  { id: 'kb:read', label: 'Search the knowledge base', hint: 'Find and read published articles.', defaultOn: true, staffOnly: false },
  { id: 'tickets:write', label: 'Create and update tickets', hint: 'Open tickets, reply, add internal notes, change status, priority, category and assignee.', defaultOn: false, staffOnly: false },
  { id: 'workflows:run', label: 'Run workflows', hint: 'List workflows and start the ones that use the "API call" trigger.', defaultOn: false, staffOnly: true },
  { id: 'metrics:read', label: 'Read support metrics', hint: 'Ticket volume, response and resolution times, SLA and satisfaction.', defaultOn: false, staffOnly: true },
  { id: 'users:read', label: 'Look up people', hint: 'Find colleagues by name or e-mail, for example to assign a ticket.', defaultOn: false, staffOnly: true },
];

const SCOPE_LABEL = new Map(SCOPE_OPTIONS.map((s) => [s.id, s.label]));
export const scopeLabel = (scope: string) => SCOPE_LABEL.get(scope) ?? scope;

/** The scopes to show for a key: "Read tickets" is implied by "Create and update tickets". */
export const visibleScopes = (scopes: string[]) => scopes.filter((s) => s !== 'tickets:read' || !scopes.includes('tickets:write'));

export interface AssistantKey {
  id: string;
  name: string;
  description: string | null;
  key_prefix: string | null;
  scopes: string[];
  expires_at: string | null;
  created_at: string;
  last_used_at: string | null;
  usage_count: number | null;
  is_active: boolean;
  revoked_at: string | null;
  acts_as_user_id?: string | null;
  acts_as_name?: string | null;
  acts_as_email?: string | null;
  acts_as_role?: string | null;
}

export interface Member {
  id: string;
  name: string;
  email: string;
  role: string;
}

const MCP_ONLY = ['kb:read', 'users:read', 'metrics:read'];

/** Keys made for assistants: created from this tab, or carrying a scope only the MCP server understands. */
export const isAssistantKey = (key: Pick<AssistantKey, 'description' | 'scopes'>) =>
  key.description === MCP_KEY_DESCRIPTION || (key.scopes || []).some((s) => MCP_ONLY.includes(s));

export const unwrap = <T,>(res: unknown): T => ((res as { data?: T } | null)?.data ?? res) as T;

/** Public URL of the MCP server: the gateway (VITE_API_BASE_URL) when set, otherwise this site (reverse proxy). */
export const mcpServerUrl = () => `${API_BASE_URL || (typeof window !== 'undefined' ? window.location.origin : 'https://your-flowticket-host')}/mcp`;

export async function listAssistantKeys(): Promise<AssistantKey[]> {
  const keys = unwrap<AssistantKey[]>(await apiClient.request('/api/api-keys', { method: 'GET' })) || [];
  return keys.filter(isAssistantKey);
}

export async function listMembers(): Promise<Member[]> {
  const res = unwrap<{ users?: Member[] } | Member[]>(await apiClient.request('/api/users?limit=100&status=active', { method: 'GET' }));
  const list = Array.isArray(res) ? res : res?.users ?? [];
  return list.filter((m) => m && m.id);
}

export interface CreateKeyInput {
  name: string;
  scopes: string[];
  actsAsUserId?: string | null;
  expiresOn?: string;
}

export async function createAssistantKey(input: CreateKeyInput): Promise<{ id: string; api_key: string }> {
  const body: Record<string, unknown> = { name: input.name.trim(), description: MCP_KEY_DESCRIPTION, scopes: input.scopes };
  if (input.actsAsUserId) body.acts_as_user_id = input.actsAsUserId;
  if (input.expiresOn) body.expires_at = new Date(`${input.expiresOn}T23:59:59`).toISOString();
  return unwrap<{ id: string; api_key: string }>(await apiClient.request('/api/api-keys', { method: 'POST', body: JSON.stringify(body) }));
}

export const revokeKey = (id: string) => apiClient.request(`/api/api-keys/${id}`, { method: 'DELETE' });

export type ServerState = 'checking' | 'running' | 'unreachable';

/**
 * Is the MCP endpoint answering? A real round trip through the gateway: the signed-in user's own token and an MCP
 * "ping", which a running server answers with an empty result. No key is used and nothing is read or changed.
 */
export async function probeServer(): Promise<ServerState> {
  try {
    const res = await apiClient.request<{ result?: unknown }>('/mcp', {
      method: 'POST',
      headers: { Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    return res && typeof res === 'object' && 'result' in res ? 'running' : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

/** "5 minutes ago", "3 days ago"; never in the future. */
export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'Never';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 'Never';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'Just now';
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  if (s < 3600) return plural(Math.round(s / 60), 'minute');
  if (s < 86400) return plural(Math.round(s / 3600), 'hour');
  if (s < 30 * 86400) return plural(Math.round(s / 86400), 'day');
  return new Date(t).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

export type KeyStatus = 'revoked' | 'expired' | 'active' | 'idle' | 'unused';

/** active = used in the last 15 minutes; idle = used before; unused = never. */
export function keyStatus(key: Pick<AssistantKey, 'is_active' | 'revoked_at' | 'expires_at' | 'last_used_at'>, now = Date.now()): KeyStatus {
  if (!key.is_active || key.revoked_at) return 'revoked';
  if (key.expires_at && Date.parse(key.expires_at) < now) return 'expired';
  if (!key.last_used_at) return 'unused';
  return now - Date.parse(key.last_used_at) <= 15 * 60 * 1000 ? 'active' : 'idle';
}

export const roleLabel = (role?: string | null) => (role === 'viewer' || role === 'customer' ? 'customer' : role ? role.replace('_', ' ') : '');
