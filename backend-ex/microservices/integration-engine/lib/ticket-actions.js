/**
 * Settings and ticket actions of integrations.
 *
 *   sanitizeSettings()   validates the non-secret per-tenant settings (subscribed ticket events + provider defaults)
 *   actionCatalog()      the actions an agent can run on a ticket, per connected provider (no secrets)
 *   runTicketAction()    loads the ticket (tenant scoped), builds the vendor payload, calls the provider operation and
 *                        records the resulting external object (issue key, URL ...) on the ticket's timeline
 */

import { ProviderError, asArray, clip } from './provider-kit.js';

export const MAX_SETTING_LENGTH = 500;

/**
 * @param {object} provider
 * @param {{events?: string[], values?: object}} body
 * @returns {object} flat settings: { events: [...], ...values }
 */
export function sanitizeSettings(provider, body = {}) {
  const allowedEvents = new Set(provider.events || []);
  const events = [...new Set(asArray(body.events))];
  const unknown = events.filter((e) => !allowedEvents.has(e));
  if (unknown.length > 0) throw new ProviderError(`${provider.name} cannot subscribe to: ${unknown.join(', ')}`);

  const values = body.values && typeof body.values === 'object' ? body.values : {};
  const out = { events };
  for (const field of provider.settingsFields || []) {
    const raw = values[field.name];
    if (raw === undefined || raw === null || raw === '') continue;
    if (field.type === 'boolean') {
      out[field.name] = raw === true || raw === 'true';
    } else if (field.type === 'select') {
      const option = (field.options || []).find((o) => o.value === raw);
      if (!option) throw new ProviderError(`${field.label} has an unknown value`);
      out[field.name] = option.value;
    } else {
      out[field.name] = clip(String(raw).trim(), MAX_SETTING_LENGTH);
    }
  }
  return out;
}

/** Fields of type "list" arrive as comma separated text from simple clients; turn them into arrays. */
export function normalizeActionInput(fields = [], input = {}) {
  const out = {};
  for (const [key, value] of Object.entries(input && typeof input === 'object' ? input : {})) {
    if (typeof value === 'string' && value.trim() === '') continue;
    out[key] = value;
  }
  for (const field of fields) {
    if (field.type === 'list' && typeof out[field.name] === 'string') {
      out[field.name] = out[field.name].split(',').map((s) => s.trim()).filter(Boolean);
    }
  }
  return out;
}

/** UI description of the ticket actions of one connected provider, prefilled from the saved settings. */
export function actionCatalog(provider, settings = {}) {
  return Object.entries(provider.ticketActions || {}).map(([name, action]) => ({
    name,
    label: action.label,
    description: action.description,
    fields: (action.fields || []).map((f) => ({ ...f, ...(f.settingsDefault && settings[f.settingsDefault] ? { default: settings[f.settingsDefault] } : {}) }))
  }));
}

export const TICKET_COLUMNS = 'id, title, description, status, priority, category, requester_email, requester_name, assigned_to, created_at';

export async function loadTicket(pool, tenantId, ticketId) {
  const result = await pool.query(`SELECT ${TICKET_COLUMNS} FROM tickets WHERE id = $1 AND tenant_id = $2`, [String(ticketId).slice(0, 50), tenantId]);
  return result.rows[0] || null;
}

export const ticketUrl = (env, ticketId) => {
  const base = String(env.APP_URL || env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
  return base ? `${base}/tickets/${encodeURIComponent(ticketId)}` : null;
};

/**
 * Run one ticket action. `exec` is the engine's executor (rate limit, usage log, decrypt) so that actions are logged and
 * limited exactly like direct executions.
 *
 * @returns {{ link: object|null, message: string }}
 */
export async function runTicketAction({ pool, env, provider, actionName, ticket, input, settings, userId, tenantId, exec }) {
  const action = Object.hasOwn(provider.ticketActions || {}, actionName) ? provider.ticketActions[actionName] : null;
  if (!action) throw new ProviderError(`${provider.name} has no action "${String(actionName).slice(0, 50)}". Available: ${Object.keys(provider.ticketActions || {}).join(', ') || 'none'}`, 404);

  const normalized = normalizeActionInput(action.fields, input);
  for (const field of action.fields || []) {
    if (field.required && !normalized[field.name] && !(field.settingsDefault && settings[field.settingsDefault])) {
      throw new ProviderError(`${field.label} is required`);
    }
  }
  const data = action.build({ ...ticket, url: ticketUrl(env, ticket.id) }, normalized, settings);
  const { credentials, response } = await exec(action.operation, data);
  const link = provider.link ? provider.link(credentials, action.operation, response.data) : null;

  await pool
    .query('INSERT INTO ticket_activities (ticket_id, user_id, action, details, created_at) VALUES ($1, $2, $3, $4, NOW())', [
      ticket.id,
      userId || null,
      'integration_action',
      JSON.stringify({ provider: provider.id, providerName: provider.name, action: actionName, label: action.label, link: link || null, tenantId })
    ])
    .catch((error) => console.error(`Could not record integration action on ticket ${ticket.id}: ${error.message}`));

  return { link, message: link?.label || `${action.label} completed` };
}
