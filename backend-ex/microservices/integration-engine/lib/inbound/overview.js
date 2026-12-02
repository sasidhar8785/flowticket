/**
 * "Connect your systems": one read-only summary of every way a tenant's other systems can raise tickets, for the
 * Settings > Integrations > Connect your systems page. Counts only (never a key, URL or secret); every query is
 * scoped by tenant_id.
 */

const MCP_KEY_DESCRIPTION = 'AI assistant (MCP)'; // keys created on the "AI assistants" tab carry this description
const MCP_ONLY_SCOPES = ['kb:read', 'users:read', 'metrics:read'];

const rowsOf = async (pool, sql, params, fallback) => {
  try {
    return (await pool.query(sql, params)).rows;
  } catch (error) {
    console.error(`inbound overview query failed: ${error.message}`);
    return fallback;
  }
};

export async function loadMethodCounts(pool, tenantId) {
  const [keys] = await rowsOf(
    pool,
    `SELECT
        COUNT(*) FILTER (WHERE COALESCE(description, '') <> $2 AND NOT (scopes ?| $3::text[]))::int AS api_keys,
        COUNT(*) FILTER (WHERE COALESCE(description, '') <> $2 AND NOT (scopes ?| $3::text[]) AND scopes ? 'tickets:write')::int AS api_keys_write,
        MAX(last_used_at) FILTER (WHERE COALESCE(description, '') <> $2 AND NOT (scopes ?| $3::text[])) AS api_last_used,
        COUNT(*) FILTER (WHERE COALESCE(description, '') = $2 OR scopes ?| $3::text[])::int AS assistant_keys,
        COUNT(*) FILTER (WHERE (COALESCE(description, '') = $2 OR scopes ?| $3::text[]) AND scopes ? 'tickets:write')::int AS assistant_keys_write
       FROM api_keys
      WHERE tenant_id = $1 AND is_active = true AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > NOW())`,
    [tenantId, MCP_KEY_DESCRIPTION, MCP_ONLY_SCOPES],
    [{}]
  );
  const [grants] = await rowsOf(
    pool,
    `SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE 'tickets:write' = ANY(scopes))::int AS n_write
       FROM mcp_oauth_grants WHERE tenant_id = $1 AND revoked_at IS NULL AND activated_at IS NOT NULL`,
    [tenantId],
    [{}]
  );
  const [workflows] = await rowsOf(
    pool,
    `SELECT COUNT(*)::int AS n FROM workflows
      WHERE tenant_id = $1 AND status = 'active'
        AND (definition->>'triggerType' IN ('webhook', 'api_call')
             OR jsonb_path_exists(definition, '$.nodes[*].data.config.triggerType ? (@ == "webhook" || @ == "api_call")'))`,
    [tenantId],
    [{}]
  );
  return {
    apiKeys: keys?.api_keys || 0,
    apiKeysWrite: keys?.api_keys_write || 0,
    apiLastUsedAt: keys?.api_last_used || null,
    assistantKeys: keys?.assistant_keys || 0,
    assistantKeysWrite: keys?.assistant_keys_write || 0,
    assistantConnections: grants?.n || 0,
    assistantConnectionsWrite: grants?.n_write || 0,
    workflows: workflows?.n || 0
  };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * @param channels  describeChannel() results of the tenant
 * @param counts    loadMethodCounts() result
 * @param slack     { connected, signingSecretSet }
 * Every entry: { id, title, status: 'ready' | 'partial' | 'off', detail, tab, canCreate }
 *   ready     set up and able to create tickets
 *   partial   started but cannot create tickets yet (detail says what is missing)
 *   off       not set up
 * `tab` tells the UI where the configuration lives.
 */
export function buildMethods({ channels, counts, slack, env = process.env }) {
  const byType = (type) => channels.filter((c) => c.type === type);
  const active = (list) => list.filter((c) => c.isActive);
  const webhooks = byType('webhook');
  const forms = byType('form');
  const email = byType('email')[0];
  const slackChannel = byType('slack')[0];
  const teams = byType('teams');

  const methods = [];

  methods.push({
    id: 'api',
    title: 'REST API',
    summary: 'Your own code or another system calls FlowTicket directly with an API key.',
    status: counts.apiKeysWrite > 0 ? 'ready' : counts.apiKeys > 0 ? 'partial' : 'off',
    detail:
      counts.apiKeysWrite > 0
        ? `${plural(counts.apiKeysWrite, 'key')} can create tickets${counts.apiLastUsedAt ? '' : '; never used yet'}.`
        : counts.apiKeys > 0
          ? `${plural(counts.apiKeys, 'key')} exist but none can create tickets. Give one the "Create and update tickets" ability.`
          : 'No API key yet.',
    tab: 'api'
  });

  methods.push({
    id: 'webhook',
    title: 'Webhooks from tools',
    summary: 'Monitoring and DevOps tools (Prometheus, Grafana, Sentry, Datadog, Azure Monitor, AWS, GitHub) post alerts and FlowTicket opens, updates and resolves tickets.',
    status: active(webhooks).length ? 'ready' : webhooks.length ? 'partial' : 'off',
    detail: active(webhooks).length ? `${plural(active(webhooks).length, 'webhook')} receiving.` : webhooks.length ? 'Every webhook is paused.' : 'No webhook yet.',
    tab: 'webhook'
  });

  methods.push({
    id: 'form',
    title: 'Web request form',
    summary: 'A "Submit a request" page or widget for your website or intranet. No login needed for the person asking.',
    status: active(forms).length ? 'ready' : forms.length ? 'partial' : 'off',
    detail: active(forms).length ? `${plural(active(forms).length, 'form')} open.` : forms.length ? 'Every form is paused.' : 'No form yet.',
    tab: 'form'
  });

  const emailReady = email && email.isActive && (email.inboundAddress || email.customAddress);
  methods.push({
    id: 'email',
    title: 'E-mail',
    summary: 'People write to a support address; every message becomes a ticket and every reply lands on the same ticket.',
    status: emailReady ? 'ready' : email ? 'partial' : 'off',
    detail: emailReady
      ? `Receiving at ${email.inboundAddress || email.customAddress}.`
      : email
        ? email.isActive
          ? 'Turned on, but no inbound address yet. Set INBOUND_EMAIL_DOMAIN on the server or enter your own support address.'
          : 'Paused.'
        : env.INBOUND_EMAIL_DOMAIN
          ? 'Not turned on.'
          : 'Not turned on. Needs a mail provider (SendGrid, Mailgun or Postmark) pointed at your domain.',
    tab: 'email'
  });

  const slackReady = slackChannel && slackChannel.isActive && slack?.connected && slack?.signingSecretSet;
  methods.push({
    id: 'slack',
    title: 'Slack /ticket command',
    summary: 'Type /ticket in any Slack channel to open a ticket without leaving Slack.',
    status: slackReady ? 'ready' : slackChannel || slack?.connected ? 'partial' : 'off',
    detail: slackReady
      ? 'The slash command is on.'
      : slackChannel
        ? !slack?.connected
          ? 'Turned on, but Slack is not connected yet (Connections tab).'
          : !slack?.signingSecretSet
            ? 'Turned on, but the Slack signing secret is missing (Connections tab).'
            : 'Paused.'
        : slack?.connected
          ? 'Slack is connected; the slash command is not turned on.'
          : 'Not turned on.',
    tab: 'slack'
  });

  const teamsReady = active(teams).filter((c) => c.securityTokenSet);
  methods.push({
    id: 'teams',
    title: 'Microsoft Teams',
    summary: 'Write @FlowTicket and your request in a Teams channel to open a ticket. FlowTicket answers in the channel with the ticket reference.',
    status: teamsReady.length ? 'ready' : teams.length ? 'partial' : 'off',
    detail: teamsReady.length
      ? `${plural(teamsReady.length, 'Teams webhook')} receiving.`
      : teams.length
        ? active(teams).length
          ? 'Created, but the security token from Teams is not pasted in yet.'
          : 'Every Teams webhook is paused.'
        : 'Not turned on. Needs no Azure bot: Teams "Outgoing webhook" only.',
    tab: 'teams'
  });

  const assistantWrite = counts.assistantKeysWrite + counts.assistantConnectionsWrite;
  const assistantAny = counts.assistantKeys + counts.assistantConnections;
  methods.push({
    id: 'mcp',
    title: 'AI assistants (MCP)',
    summary: 'Claude, ChatGPT, Cursor and other assistants open and update tickets for people who ask them to.',
    status: assistantWrite > 0 ? 'ready' : assistantAny > 0 ? 'partial' : 'off',
    detail:
      assistantWrite > 0
        ? `${plural(assistantWrite, 'assistant connection')} can create tickets.`
        : assistantAny > 0
          ? 'Assistants are connected but read-only. Allow "Create and update tickets" to let them raise tickets.'
          : 'No assistant connected.',
    tab: 'mcp'
  });

  methods.push({
    id: 'workflow',
    title: 'Workflow triggers',
    summary: 'Run an automation when another system calls a signed URL or the API, for example to enrich data and then create a ticket.',
    status: counts.workflows > 0 ? 'ready' : 'off',
    detail: counts.workflows > 0 ? `${plural(counts.workflows, 'active workflow')} can be started from outside.` : 'No active workflow uses the Incoming webhook or API call trigger.',
    tab: 'workflow'
  });

  return methods;
}
