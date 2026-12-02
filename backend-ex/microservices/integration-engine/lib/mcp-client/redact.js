/**
 * Keeping secrets out of everything that leaves the service: API responses, error messages, logs and the audit trail.
 *
 *   describeServer(row)       the only shape of a stored server that is ever sent to a client: no secret, no ciphertext,
 *                             only whether a secret is set.
 *   redactSecrets(text, ...)  masks the known secret values plus anything that looks like a bearer token, an
 *                             Authorization header or an api-key / token / secret assignment.
 */

const MASK = '[redacted]';

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @param {unknown} input
 * @param {...(string|null|undefined)} secrets exact secret values to mask wherever they appear
 */
export function redactSecrets(input, ...secrets) {
  let text = typeof input === 'string' ? input : input instanceof Error ? input.message : String(input ?? '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) text = text.replace(new RegExp(escapeRegExp(secret), 'g'), MASK);
  }
  return text
    .replace(/(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${MASK}`)
    .replace(/((?:authorization|x-api-key|api[-_]?key|access[-_]?token|secret|password)["']?\s*[:=]\s*["']?)[^\s"',;}]{4,}/gi, `$1${MASK}`);
}

const countEnabled = (tools) => (Array.isArray(tools) ? tools.filter((t) => t.enabled).length : 0);

/** Public view of a server row (mcp_client_servers). Never includes `encrypted_secret`. */
export function describeServer(row) {
  const tools = Array.isArray(row.tools) ? row.tools : [];
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    transport: row.transport,
    authType: row.auth_type,
    authHeaderName: row.auth_type === 'header' ? row.auth_header_name : null,
    secretSet: Boolean(row.encrypted_secret),
    enabled: row.enabled,
    toolCount: tools.length,
    enabledToolCount: countEnabled(tools),
    toolsFetchedAt: row.tools_fetched_at || null,
    serverInfo: row.server_info || null,
    lastStatus: row.last_status || null,
    lastError: row.last_error || null,
    lastCheckedAt: row.last_checked_at || null,
    lastCall: row.last_call_at ? { at: row.last_call_at, tool: row.last_call_tool, status: row.last_call_status, durationMs: row.last_call_ms } : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/** Tool list entry as shown to admins (with schema). */
export function describeTool(tool) {
  return {
    name: tool.name,
    title: tool.title || null,
    description: tool.description || '',
    inputSchema: tool.inputSchema || { type: 'object', properties: {} },
    annotations: tool.annotations || null,
    enabled: Boolean(tool.enabled)
  };
}
