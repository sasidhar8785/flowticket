/**
 * Ticketing / ITSM / document providers: ServiceNow, Salesforce, Zendesk, Confluence, SharePoint.
 * See providers.js for the provider contract. Hosts are restricted to each vendor's own domains so credentials can
 * never be sent to an arbitrary server.
 */

import {
  ProviderError, EMAIL_RE, SUBDOMAIN_RE, requireString, asArray, basicAuth, clip, parseHttpsUrl, baseOf
} from './provider-kit.js';

const escapeHtml = (text) => String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const textToStorageHtml = (text) =>
  String(text ?? '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`)
    .join('') || '<p></p>';

const ticketBody = (ticket) =>
  [ticket.description, `Helpdesk ticket ${ticket.id}${ticket.url ? `: ${ticket.url}` : ''}`, `Status: ${ticket.status}  Priority: ${ticket.priority}`].filter(Boolean).join('\n\n');

// ---------------------------------------------------------------------------
// ServiceNow (Table API, basic auth)
// ---------------------------------------------------------------------------

const SERVICENOW_HOST = /(^|\.)(service-now\.com|servicenowservices\.com)$/i;
const SYS_ID_RE = /^[0-9a-f]{32}$/i;
const INCIDENT_NUMBER_RE = /^INC\d{4,12}$/i;

export function serviceNowBase(credentials) {
  const raw = requireString(credentials.instance, 'Instance').toLowerCase();
  const host = raw.includes('.') ? raw.replace(/^https?:\/\//, '').replace(/\/.*$/, '') : `${raw}.service-now.com`;
  if (!SERVICENOW_HOST.test(host) || !/^[a-z0-9.-]+$/.test(host)) throw new ProviderError('Instance must be a ServiceNow address such as "acme" or "acme.service-now.com"');
  return `https://${host}`;
}

function serviceNowRequest(ctx, credentials, config) {
  return ctx.request({
    ...config,
    url: `${serviceNowBase(credentials)}${config.path}`,
    path: undefined,
    headers: { Authorization: basicAuth(credentials.username, credentials.password), Accept: 'application/json', 'Content-Type': 'application/json' }
  });
}

const SN_URGENCY = { critical: '1', high: '1', medium: '2', low: '3' };
const SN_IMPACT = { critical: '1', high: '2', medium: '2', low: '3' };

async function serviceNowSysId(ctx, credentials, reference) {
  const ref = requireString(String(reference ?? ''), 'incident (number or sys_id)');
  if (SYS_ID_RE.test(ref)) return ref;
  if (!INCIDENT_NUMBER_RE.test(ref)) throw new ProviderError('Incident must be a number like INC0010001 or a 32 character sys_id');
  const { data } = await serviceNowRequest(ctx, credentials, {
    method: 'GET',
    path: '/api/now/table/incident',
    params: { sysparm_query: `number=${ref.toUpperCase()}`, sysparm_limit: 1, sysparm_fields: 'sys_id,number' }
  });
  const hit = data?.result?.[0];
  if (!hit) throw new ProviderError(`Incident ${ref} was not found`, 404);
  return hit.sys_id;
}

const servicenow = {
  id: 'servicenow',
  name: 'ServiceNow',
  category: 'ticketing',
  icon: 'servicenow',
  docsUrl: 'https://developer.servicenow.com/dev.do#!/reference/api/latest/rest/c_TableAPI',
  description: 'Open, update and look up ServiceNow incidents from tickets (Table API)',
  authType: 'basic',
  fields: [
    { name: 'instance', label: 'Instance', secret: false, required: true, placeholder: 'acme (for acme.service-now.com)' },
    { name: 'username', label: 'Username', secret: false, required: true },
    { name: 'password', label: 'Password', secret: true, required: true }
  ],
  rateLimits: { requestsPerMinute: 60, requestsPerHour: 3600 },
  validate(credentials) {
    serviceNowBase(credentials);
    requireString(credentials.username, 'Username');
    requireString(credentials.password, 'Password');
  },
  async test(ctx, credentials) {
    const { data } = await serviceNowRequest(ctx, credentials, {
      method: 'GET',
      path: '/api/now/table/sys_user',
      params: { sysparm_limit: 1, sysparm_fields: 'user_name', sysparm_query: `user_name=${credentials.username}` }
    });
    const user = data?.result?.[0]?.user_name;
    return { message: `Authenticated to ${serviceNowBase(credentials).replace('https://', '')}${user ? ` as ${user}` : ''}`, details: {} };
  },
  operations: {
    async createIncident(ctx, credentials, data) {
      const body = { short_description: clip(requireString(data.title, 'title'), 160), description: data.description || '' };
      for (const key of ['urgency', 'impact', 'category', 'caller_id', 'assignment_group']) if (data[key]) body[key] = String(data[key]);
      return serviceNowRequest(ctx, credentials, { method: 'POST', path: '/api/now/table/incident', data: body });
    },
    async getIncident(ctx, credentials, data) {
      const sysId = await serviceNowSysId(ctx, credentials, data.incident);
      return serviceNowRequest(ctx, credentials, { method: 'GET', path: `/api/now/table/incident/${sysId}` });
    },
    async listIncidents(ctx, credentials, data) {
      return serviceNowRequest(ctx, credentials, {
        method: 'GET',
        path: '/api/now/table/incident',
        params: { sysparm_limit: Math.min(Number(data.limit) || 20, 100), sysparm_fields: 'number,short_description,state,priority,sys_id', ...(data.query ? { sysparm_query: String(data.query) } : { sysparm_query: 'active=true^ORDERBYDESCsys_created_on' }) }
      });
    },
    async addWorkNote(ctx, credentials, data) {
      const sysId = await serviceNowSysId(ctx, credentials, data.incident);
      const field = data.visibleToCaller === true ? 'comments' : 'work_notes';
      return serviceNowRequest(ctx, credentials, { method: 'PATCH', path: `/api/now/table/incident/${sysId}`, data: { [field]: requireString(data.note, 'note') } });
    },
    /** data: { incident, fields: { state: '6', close_notes: '...' } } */
    async updateIncident(ctx, credentials, data) {
      const sysId = await serviceNowSysId(ctx, credentials, data.incident);
      if (!data.fields || typeof data.fields !== 'object' || Object.keys(data.fields).length === 0) throw new ProviderError('fields is required');
      return serviceNowRequest(ctx, credentials, { method: 'PATCH', path: `/api/now/table/incident/${sysId}`, data: data.fields });
    }
  },
  operationMeta: {
    createIncident: { label: 'Create an incident', fields: [{ name: 'title', label: 'Short description', required: true }, { name: 'description', label: 'Description', type: 'textarea' }] },
    listIncidents: { label: 'List active incidents', fields: [] },
    addWorkNote: { label: 'Add a work note', fields: [{ name: 'incident', label: 'Incident number', required: true, placeholder: 'INC0010001' }, { name: 'note', label: 'Note', type: 'textarea', required: true }] }
  },
  settingsFields: [{ name: 'auto_create', label: 'Create an incident for every new ticket', type: 'boolean', default: false }],
  events: ['ticket.created'],
  ticketActions: {
    createIncident: {
      label: 'Create ServiceNow incident',
      description: 'Open an incident and link it to this ticket',
      operation: 'createIncident',
      isDefault: true,
      fields: [],
      build: (ticket) => ({
        title: `[${ticket.id}] ${clip(ticket.title, 140)}`,
        description: ticketBody(ticket),
        urgency: SN_URGENCY[String(ticket.priority || 'medium').toLowerCase()] || '2',
        impact: SN_IMPACT[String(ticket.priority || 'medium').toLowerCase()] || '2'
      })
    }
  },
  link(credentials, operation, response) {
    const r = response?.result;
    if (operation !== 'createIncident' || !r?.sys_id) return null;
    return { key: r.number || r.sys_id, url: `${serviceNowBase(credentials)}/nav_to.do?uri=incident.do%3Fsys_id%3D${r.sys_id}`, label: `ServiceNow ${r.number || 'incident'}` };
  }
};

// ---------------------------------------------------------------------------
// Salesforce (REST API; access token or OAuth client credentials)
// ---------------------------------------------------------------------------

const SALESFORCE_HOST = /(^|\.)(salesforce\.com|force\.com|salesforce-setup\.com|cloudforce\.com|salesforce\.mil|force\.mil)$/i;
const SF_API = 'v60.0';
const SF_ID_RE = /^[a-zA-Z0-9]{15,18}$/;
const SF_PRIORITY = { critical: 'High', high: 'High', medium: 'Medium', low: 'Low' };

async function salesforceToken(ctx, credentials) {
  if (credentials.access_token) return credentials.access_token;
  const base = baseOf(new URL(credentials.instance_url));
  const response = await ctx.userUrlRequest({
    method: 'POST',
    url: `${base}/services/oauth2/token`,
    data: new URLSearchParams({ grant_type: 'client_credentials', client_id: credentials.client_id, client_secret: credentials.client_secret }).toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }
  });
  if (!response.data?.access_token) throw new ProviderError('Salesforce did not return an access token', 502);
  return response.data.access_token;
}

async function salesforceRequest(ctx, credentials, config) {
  const token = await salesforceToken(ctx, credentials);
  const base = baseOf(new URL(credentials.instance_url));
  return ctx.userUrlRequest({
    ...config,
    url: `${base}/services/data/${SF_API}${config.path}`,
    path: undefined,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' }
  });
}

const sfId = (value, label = 'record id') => {
  const id = requireString(String(value ?? ''), label);
  if (!SF_ID_RE.test(id)) throw new ProviderError(`${label} is invalid`);
  return id;
};

const salesforce = {
  id: 'salesforce',
  name: 'Salesforce',
  category: 'ticketing',
  icon: 'salesforce',
  docsUrl: 'https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/intro_what_is_rest_api.htm',
  description: 'Create and update Salesforce cases from tickets and run SOQL queries',
  authType: 'oauth',
  fields: [
    { name: 'instance_url', label: 'Instance URL', secret: false, required: true, placeholder: 'https://your-domain.my.salesforce.com' },
    { name: 'access_token', label: 'Access token (instead of client credentials)', secret: true, required: false },
    { name: 'client_id', label: 'Connected app consumer key', secret: false, required: false },
    { name: 'client_secret', label: 'Connected app consumer secret', secret: true, required: false }
  ],
  requiredOneOf: [['access_token'], ['client_id', 'client_secret']],
  rateLimits: { requestsPerMinute: 60, requestsPerHour: 3600 },
  validate(credentials, ctx) {
    parseHttpsUrl(credentials.instance_url, 'Instance URL', SALESFORCE_HOST);
    if (!credentials.access_token && !(credentials.client_id && credentials.client_secret)) {
      throw new ProviderError('Provide an access token, or a consumer key and secret for the client credentials flow');
    }
    return ctx?.assertUrl ? ctx.assertUrl(credentials.instance_url) : undefined;
  },
  async test(ctx, credentials) {
    const { data } = await salesforceRequest(ctx, credentials, { method: 'GET', path: '/limits' });
    const daily = data?.DailyApiRequests;
    return { message: `Connected to Salesforce${daily ? ` (${daily.Remaining} of ${daily.Max} daily API calls left)` : ''}`, details: { apiVersion: SF_API } };
  },
  operations: {
    async createCase(ctx, credentials, data) {
      const body = { Subject: clip(requireString(data.title, 'title'), 255), Description: clip(data.description || '', 32000), Origin: data.origin || 'Web' };
      if (data.priority) body.Priority = data.priority;
      if (data.status) body.Status = data.status;
      return salesforceRequest(ctx, credentials, { method: 'POST', path: '/sobjects/Case', data: body });
    },
    async getCase(ctx, credentials, data) {
      return salesforceRequest(ctx, credentials, { method: 'GET', path: `/sobjects/Case/${sfId(data.id, 'case id')}` });
    },
    async updateCase(ctx, credentials, data) {
      if (!data.fields || typeof data.fields !== 'object' || Object.keys(data.fields).length === 0) throw new ProviderError('fields is required');
      return salesforceRequest(ctx, credentials, { method: 'PATCH', path: `/sobjects/Case/${sfId(data.id, 'case id')}`, data: data.fields });
    },
    async addCaseComment(ctx, credentials, data) {
      return salesforceRequest(ctx, credentials, {
        method: 'POST',
        path: '/sobjects/CaseComment',
        data: { ParentId: sfId(data.id, 'case id'), CommentBody: requireString(data.body, 'body'), IsPublished: data.isPublished === true }
      });
    },
    /** data: { soql } - read-only SOQL query. */
    async query(ctx, credentials, data) {
      const soql = requireString(data.soql, 'soql');
      if (!/^\s*select\s/i.test(soql)) throw new ProviderError('Only SELECT queries are allowed');
      return salesforceRequest(ctx, credentials, { method: 'GET', path: '/query', params: { q: soql } });
    }
  },
  operationMeta: {
    createCase: { label: 'Create a case', fields: [{ name: 'title', label: 'Subject', required: true }, { name: 'description', label: 'Description', type: 'textarea' }] },
    query: { label: 'Run a SOQL query', fields: [{ name: 'soql', label: 'SOQL', required: true, placeholder: 'SELECT Id, Subject FROM Case LIMIT 5' }] }
  },
  settingsFields: [{ name: 'auto_create', label: 'Create a case for every new ticket', type: 'boolean', default: false }],
  events: ['ticket.created'],
  ticketActions: {
    createCase: {
      label: 'Create Salesforce case',
      description: 'Open a case and link it to this ticket',
      operation: 'createCase',
      isDefault: true,
      fields: [],
      build: (ticket) => ({ title: `[${ticket.id}] ${clip(ticket.title, 200)}`, description: ticketBody(ticket), priority: SF_PRIORITY[String(ticket.priority || 'medium').toLowerCase()] })
    }
  },
  link(credentials, operation, response) {
    if (operation !== 'createCase' || !response?.id) return null;
    return { key: response.id, url: `${baseOf(new URL(credentials.instance_url))}/lightning/r/Case/${response.id}/view`, label: 'Salesforce case' };
  }
};

// ---------------------------------------------------------------------------
// Zendesk (REST API v2, email + API token)
// ---------------------------------------------------------------------------

const ZD_PRIORITY = { critical: 'urgent', high: 'high', medium: 'normal', low: 'low' };

function zendeskRequest(ctx, credentials, config) {
  return ctx.request({
    ...config,
    url: `https://${credentials.subdomain}.zendesk.com/api/v2${config.path}`,
    path: undefined,
    headers: { Authorization: basicAuth(`${credentials.email}/token`, credentials.api_token), Accept: 'application/json', 'Content-Type': 'application/json' }
  });
}

const zendeskId = (value) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new ProviderError('ticket id must be a positive integer');
  return n;
};

const zendesk = {
  id: 'zendesk',
  name: 'Zendesk',
  category: 'ticketing',
  icon: 'zendesk',
  docsUrl: 'https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/',
  description: 'Create Zendesk tickets from helpdesk tickets, add comments and search',
  authType: 'api_key',
  fields: [
    { name: 'subdomain', label: 'Subdomain', secret: false, required: true, placeholder: 'your-company (for your-company.zendesk.com)' },
    { name: 'email', label: 'Agent email', secret: false, required: true },
    { name: 'api_token', label: 'API token', secret: true, required: true }
  ],
  rateLimits: { requestsPerMinute: 100, requestsPerHour: 6000 },
  validate(credentials) {
    if (!SUBDOMAIN_RE.test(credentials.subdomain || '')) throw new ProviderError('Subdomain must be the name only, e.g. "your-company"');
    if (!EMAIL_RE.test(credentials.email || '')) throw new ProviderError('Agent email is invalid');
    requireString(credentials.api_token, 'API token');
  },
  async test(ctx, credentials) {
    const { data } = await zendeskRequest(ctx, credentials, { method: 'GET', path: '/users/me.json' });
    return { message: `Authenticated as ${data.user?.name || credentials.email} (${data.user?.role || 'agent'})`, details: { id: data.user?.id } };
  },
  operations: {
    async createTicket(ctx, credentials, data) {
      const ticket = { subject: clip(requireString(data.title, 'title'), 250), comment: { body: requireString(data.description || data.title, 'description') } };
      if (data.priority) ticket.priority = data.priority;
      if (data.tags) ticket.tags = asArray(data.tags);
      if (data.requesterEmail) ticket.requester = { email: data.requesterEmail, ...(data.requesterName ? { name: data.requesterName } : {}) };
      return zendeskRequest(ctx, credentials, { method: 'POST', path: '/tickets.json', data: { ticket } });
    },
    async getTicket(ctx, credentials, data) {
      return zendeskRequest(ctx, credentials, { method: 'GET', path: `/tickets/${zendeskId(data.id)}.json` });
    },
    async addComment(ctx, credentials, data) {
      return zendeskRequest(ctx, credentials, {
        method: 'PUT',
        path: `/tickets/${zendeskId(data.id)}.json`,
        data: { ticket: { comment: { body: requireString(data.body, 'body'), public: data.isPublic !== false } } }
      });
    },
    async searchTickets(ctx, credentials, data) {
      return zendeskRequest(ctx, credentials, { method: 'GET', path: '/search.json', params: { query: `type:ticket ${requireString(data.query, 'query')}`, per_page: Math.min(Number(data.limit) || 25, 100) } });
    }
  },
  operationMeta: {
    createTicket: { label: 'Create a ticket', fields: [{ name: 'title', label: 'Subject', required: true }, { name: 'description', label: 'Description', type: 'textarea', required: true }] },
    searchTickets: { label: 'Search tickets', fields: [{ name: 'query', label: 'Query', required: true, placeholder: 'status:open' }] }
  },
  settingsFields: [{ name: 'auto_create', label: 'Create a Zendesk ticket for every new ticket', type: 'boolean', default: false }],
  events: ['ticket.created'],
  ticketActions: {
    createTicket: {
      label: 'Create Zendesk ticket',
      description: 'Open a Zendesk ticket and link it to this one',
      operation: 'createTicket',
      isDefault: true,
      fields: [],
      build: (ticket) => ({
        title: `[${ticket.id}] ${clip(ticket.title, 200)}`,
        description: ticketBody(ticket),
        priority: ZD_PRIORITY[String(ticket.priority || 'medium').toLowerCase()],
        tags: ['helpdesk'],
        requesterEmail: ticket.requester_email || undefined,
        requesterName: ticket.requester_name || undefined
      })
    }
  },
  link: (credentials, operation, response) => (operation === 'createTicket' && response?.ticket?.id ? { key: `#${response.ticket.id}`, url: `https://${credentials.subdomain}.zendesk.com/agent/tickets/${response.ticket.id}`, label: `Zendesk #${response.ticket.id}` } : null)
};

// ---------------------------------------------------------------------------
// Confluence Cloud (REST API v2 pages, email + API token)
// ---------------------------------------------------------------------------

function confluenceRequest(ctx, credentials, config) {
  return ctx.request({
    ...config,
    url: `https://${credentials.site}.atlassian.net/wiki${config.path}`,
    path: undefined,
    headers: { Authorization: basicAuth(credentials.email, credentials.api_token), Accept: 'application/json', 'Content-Type': 'application/json' }
  });
}

async function confluenceSpaceId(ctx, credentials, data) {
  if (data.spaceId) return String(data.spaceId);
  const key = data.spaceKey || credentials.default_space_key;
  if (!key) throw new ProviderError('spaceKey is required (or save a default space key)');
  const { data: found } = await confluenceRequest(ctx, credentials, { method: 'GET', path: '/api/v2/spaces', params: { keys: String(key), limit: 1 } });
  const hit = found?.results?.[0];
  if (!hit) throw new ProviderError(`Confluence space "${key}" was not found`, 404);
  return String(hit.id);
}

const confluence = {
  id: 'confluence',
  name: 'Confluence',
  category: 'documents',
  icon: 'confluence',
  docsUrl: 'https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/',
  description: 'Publish ticket write-ups and runbooks as Confluence Cloud pages',
  authType: 'api_key',
  fields: [
    { name: 'site', label: 'Cloud site name', secret: false, required: true, placeholder: 'your-company (for your-company.atlassian.net)' },
    { name: 'email', label: 'Account email', secret: false, required: true },
    { name: 'api_token', label: 'API token', secret: true, required: true },
    { name: 'default_space_key', label: 'Default space key', secret: false, required: false, placeholder: 'KB' }
  ],
  rateLimits: { requestsPerMinute: 100, requestsPerHour: 6000 },
  validate(credentials) {
    if (!SUBDOMAIN_RE.test(credentials.site || '')) throw new ProviderError('Site name must be the subdomain only, e.g. "your-company"');
    if (!EMAIL_RE.test(credentials.email || '')) throw new ProviderError('Account email is invalid');
    requireString(credentials.api_token, 'API token');
    if (credentials.default_space_key !== undefined && !/^[A-Za-z0-9~_-]{1,255}$/.test(credentials.default_space_key)) throw new ProviderError('Space key is invalid');
  },
  async test(ctx, credentials) {
    const { data } = await confluenceRequest(ctx, credentials, { method: 'GET', path: '/api/v2/spaces', params: { limit: 1 } });
    return { message: `Connected to Confluence site ${credentials.site}`, details: { spacesVisible: (data?.results || []).length } };
  },
  operations: {
    async getSpaces(ctx, credentials, data) {
      return confluenceRequest(ctx, credentials, { method: 'GET', path: '/api/v2/spaces', params: { limit: Math.min(Number(data.limit) || 25, 250) } });
    },
    /** data: { title, body (plain text), spaceKey | spaceId, parentId? } */
    async createPage(ctx, credentials, data) {
      const spaceId = await confluenceSpaceId(ctx, credentials, data);
      return confluenceRequest(ctx, credentials, {
        method: 'POST',
        path: '/api/v2/pages',
        data: {
          spaceId,
          status: 'current',
          title: clip(requireString(data.title, 'title'), 250),
          ...(data.parentId ? { parentId: String(data.parentId) } : {}),
          body: { representation: 'storage', value: data.html || textToStorageHtml(data.body) }
        }
      });
    },
    /** data: { cql } e.g. type = page AND text ~ "vpn" */
    async searchPages(ctx, credentials, data) {
      return confluenceRequest(ctx, credentials, { method: 'GET', path: '/rest/api/search', params: { cql: requireString(data.cql, 'cql'), limit: Math.min(Number(data.limit) || 10, 50) } });
    }
  },
  operationMeta: {
    createPage: { label: 'Create a page', fields: [{ name: 'spaceKey', label: 'Space key (optional)', placeholder: 'Uses the default space' }, { name: 'title', label: 'Title', required: true }, { name: 'body', label: 'Content', type: 'textarea', required: true }] },
    searchPages: { label: 'Search pages', fields: [{ name: 'cql', label: 'CQL', required: true, placeholder: 'type = page AND text ~ "vpn"' }] }
  },
  settingsFields: [],
  events: [],
  ticketActions: {
    createPage: {
      label: 'Create Confluence page',
      description: 'Write this ticket up as a page (post-incident review, runbook)',
      operation: 'createPage',
      isDefault: false,
      fields: [{ name: 'spaceKey', label: 'Space key', settingsDefault: 'default_space_key', placeholder: 'KB' }],
      build: (ticket, input) => ({ spaceKey: input.spaceKey || undefined, title: `${ticket.id}: ${clip(ticket.title, 200)}`, body: ticketBody(ticket) })
    }
  },
  link(credentials, operation, response) {
    if (operation !== 'createPage' || !response?.id) return null;
    const base = response._links?.base || `https://${credentials.site}.atlassian.net/wiki`;
    return { key: String(response.id), url: response._links?.webui ? `${base}${response._links.webui}` : base, label: 'Confluence page' };
  }
};

// ---------------------------------------------------------------------------
// SharePoint (Microsoft Graph, app-only client credentials)
// ---------------------------------------------------------------------------

const SHAREPOINT_HOST = /(^|\.)sharepoint\.(com|us|de|cn)$/i;
const ENTRA_TENANT_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-z0-9.-]+\.[a-z]{2,})$/i;
const GRAPH = 'https://graph.microsoft.com/v1.0';

async function graphToken(ctx, credentials) {
  const response = await ctx.request({
    method: 'POST',
    url: `https://login.microsoftonline.com/${encodeURIComponent(credentials.tenant_id)}/oauth2/v2.0/token`,
    data: new URLSearchParams({ grant_type: 'client_credentials', client_id: credentials.client_id, client_secret: credentials.client_secret, scope: 'https://graph.microsoft.com/.default' }).toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }
  });
  if (!response.data?.access_token) throw new ProviderError('Microsoft did not return an access token', 502);
  return response.data.access_token;
}

async function graphRequest(ctx, credentials, token, config) {
  return ctx.request({ ...config, url: `${GRAPH}${config.path}`, path: undefined, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(config.headers || {}) } });
}

async function sharepointSite(ctx, credentials, token) {
  const url = new URL(credentials.site_url);
  const path = url.pathname.replace(/\/+$/, '');
  const { data } = await graphRequest(ctx, credentials, token, { method: 'GET', path: `/sites/${url.hostname}:${path || '/'}` });
  if (!data?.id) throw new ProviderError('SharePoint site was not found', 404);
  return data;
}

const safeSegment = (value) => String(value).replace(/[\\/:*?"<>|#%]+/g, '-').replace(/^\.+/, '').slice(0, 120);
const safePath = (value) => String(value || '').split('/').map(safeSegment).filter(Boolean).map(encodeURIComponent).join('/');

const sharepoint = {
  id: 'sharepoint',
  name: 'SharePoint',
  category: 'documents',
  icon: 'sharepoint',
  docsUrl: 'https://learn.microsoft.com/en-us/graph/api/driveitem-put-content',
  description: 'Save ticket write-ups and files to a SharePoint document library (Microsoft Graph, app permissions)',
  authType: 'oauth',
  fields: [
    { name: 'tenant_id', label: 'Directory (tenant) ID', secret: false, required: true, placeholder: 'GUID or contoso.onmicrosoft.com' },
    { name: 'client_id', label: 'Application (client) ID', secret: false, required: true },
    { name: 'client_secret', label: 'Client secret', secret: true, required: true },
    { name: 'site_url', label: 'Site URL', secret: false, required: true, placeholder: 'https://contoso.sharepoint.com/sites/IT' },
    { name: 'folder', label: 'Folder in the document library', secret: false, required: false, placeholder: 'Tickets' }
  ],
  rateLimits: { requestsPerMinute: 60, requestsPerHour: 3600 },
  validate(credentials, ctx) {
    if (!ENTRA_TENANT_RE.test(credentials.tenant_id || '')) throw new ProviderError('Directory (tenant) ID is invalid');
    requireString(credentials.client_id, 'Application (client) ID');
    requireString(credentials.client_secret, 'Client secret');
    parseHttpsUrl(credentials.site_url, 'Site URL', SHAREPOINT_HOST);
    return ctx?.assertUrl ? ctx.assertUrl(credentials.site_url) : undefined;
  },
  async test(ctx, credentials) {
    const token = await graphToken(ctx, credentials);
    const site = await sharepointSite(ctx, credentials, token);
    return { message: `Connected to SharePoint site ${site.displayName || site.name}`, details: { siteId: site.id } };
  },
  operations: {
    /** data: { name, content (text), folder? } -> uploads a small text file (up to 4 MB) to the site's default library. */
    async uploadFile(ctx, credentials, data) {
      const token = await graphToken(ctx, credentials);
      const site = await sharepointSite(ctx, credentials, token);
      const name = safeSegment(requireString(data.name, 'name'));
      const folder = safePath(data.folder || credentials.folder);
      const content = String(data.content ?? '');
      if (Buffer.byteLength(content) > 4 * 1024 * 1024) throw new ProviderError('Content is larger than 4 MB');
      return graphRequest(ctx, credentials, token, {
        method: 'PUT',
        path: `/sites/${site.id}/drive/root:/${folder ? `${folder}/` : ''}${encodeURIComponent(name)}:/content`,
        data: content,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    },
    async listFiles(ctx, credentials, data) {
      const token = await graphToken(ctx, credentials);
      const site = await sharepointSite(ctx, credentials, token);
      const folder = safePath(data.folder || credentials.folder);
      return graphRequest(ctx, credentials, token, { method: 'GET', path: `/sites/${site.id}/drive/root${folder ? `:/${folder}:` : ''}/children`, params: { $top: 50 } });
    }
  },
  operationMeta: {
    uploadFile: { label: 'Upload a text file', fields: [{ name: 'name', label: 'File name', required: true, placeholder: 'notes.txt' }, { name: 'content', label: 'Content', type: 'textarea', required: true }] },
    listFiles: { label: 'List files', fields: [] }
  },
  settingsFields: [],
  events: [],
  ticketActions: {
    saveTicket: {
      label: 'Save to SharePoint',
      description: 'Store a text summary of this ticket in the document library',
      operation: 'uploadFile',
      isDefault: false,
      fields: [],
      build: (ticket) => ({ name: `${ticket.id}.txt`, content: `${ticket.id}: ${ticket.title}\n\n${ticketBody(ticket)}\n` })
    }
  },
  link: (credentials, operation, response) => (operation === 'uploadFile' && response?.webUrl ? { key: response.name || 'file', url: response.webUrl, label: 'SharePoint file' } : null)
};

export const itsmProviders = { servicenow, salesforce, zendesk, confluence, sharepoint };
