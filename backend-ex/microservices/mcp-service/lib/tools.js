/**
 * The tools an assistant gets. Every tool declares
 *   - `scope`  the API key scope it needs (a user token holds every scope), and
 *   - `level`  the least role it makes sense for ('any' member incl. customers, or 'staff'),
 * and the server lists only the tools the connection may use. That filter is a convenience for the assistant; the
 * services behind every call remain the authority (role checks, customers only see their own tickets, internal notes
 * are staff-only, one tenant per token), so a tool can never do more than the member could do in the web app.
 */
import { z } from 'zod';
import { ToolError } from './backend.js';
import { ago, clip, day, facts, htmlToText } from './format.js';
import { canUse, hasScope, isStaff } from './principal.js';

const STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled'];
const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TICKET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const ticketId = z.string().trim().regex(TICKET_ID_RE, 'a ticket id such as TICK-1129').describe('Ticket id, for example TICK-1129.');

/** `me`, a user id, or (with the users:read scope, staff only) a name or e-mail. Returns a user id. */
export async function resolveAssignee(value, ctx) {
  const v = String(value).trim();
  if (/^(me|self|myself)$/i.test(v)) return ctx.principal.userId;
  if (UUID_RE.test(v)) return v;
  if (!isStaff(ctx.principal) || !hasScope(ctx.principal, 'users:read')) {
    throw new ToolError('Pass the person\'s user id or "me". Looking people up by name or e-mail needs the users:read scope (staff only); the find_users tool lists ids.');
  }
  const res = await ctx.backend.get('user', '/users', { query: { search: v, limit: 10, status: 'active' }, what: `looking up "${v}"` });
  const list = asList(res, 'users');
  const exact = list.filter((u) => String(u.email).toLowerCase() === v.toLowerCase() || String(u.name).toLowerCase() === v.toLowerCase());
  const pick = exact.length === 1 ? exact : list;
  if (pick.length === 1) return pick[0].id;
  if (pick.length === 0) throw new ToolError(`No active person matches "${v}". Use find_users to look people up.`);
  throw new ToolError(`"${v}" matches ${pick.length} people (${pick.slice(0, 5).map((u) => `${u.name} <${u.email}>`).join(', ')}). Use the user id or the full e-mail address.`);
}

const ticketLine = (t) => [
  t.id,
  String(t.status || '').replace('_', ' '),
  t.priority,
  t.category,
  clip(t.title, 90),
  t.assignee_name ? `assigned to ${t.assignee_name}` : t.assigned_to ? 'assigned' : 'unassigned',
  t.created_by_name ? `requested by ${t.created_by_name}` : null,
  t.updated_at ? `updated ${ago(t.updated_at)}` : null,
].filter(Boolean).join(' | ');

const triggerTypeOf = (def) => {
  const d = def && typeof def === 'object' ? def : {};
  if (typeof d.triggerType === 'string' && d.triggerType) return d.triggerType;
  const node = (Array.isArray(d.nodes) ? d.nodes : []).find((n) => n?.type === 'trigger');
  return node?.data?.config?.triggerType || node?.data?.triggerType || '';
};

const asList = (res, ...keys) => {
  for (const k of keys) {
    const v = res?.data?.[k] ?? res?.[k];
    if (Array.isArray(v)) return v;
  }
  return Array.isArray(res?.data) ? res.data : [];
};

export const TOOLS = [
  // ------------------------------------------------------------------------------------------------ tickets
  {
    name: 'search_tickets',
    title: 'Search tickets',
    scope: 'tickets:read',
    level: 'any',
    readOnly: true,
    description:
      'Search and list support tickets. Filter by free text (matches title and description), status, priority, category or assignee. Newest first. '
      + 'Customers only ever see tickets they requested; staff see the whole organization. Returns ticket ids you can pass to get_ticket.',
    inputSchema: {
      query: z.string().trim().max(200).optional().describe('Words to look for in the title or description.'),
      status: z.enum(STATUSES).optional().describe('Only tickets in this status.'),
      priority: z.enum(PRIORITIES).optional().describe('Only tickets with this priority.'),
      category: z.string().trim().max(100).optional().describe('Only tickets in this category, for example Hardware.'),
      assignee: z.string().trim().max(200).optional().describe('Only tickets assigned to this person: "me", a user id, or (staff with users:read) a name or e-mail.'),
      limit: z.number().int().min(1).max(50).default(10).describe('How many tickets to return (1-50, default 10).'),
      page: z.number().int().min(1).max(1000).default(1).describe('Page number for more results (default 1).'),
    },
    async handler(args, ctx) {
      const query = { search: args.query, status: args.status, priority: args.priority, category: args.category, limit: args.limit, page: args.page };
      if (args.assignee) query.assignee_id = await resolveAssignee(args.assignee, ctx);
      const res = await ctx.backend.get('ticket', '/tickets', { query, what: 'searching tickets' });
      const tickets = asList(res, 'tickets');
      const p = res?.data?.pagination || {};
      if (tickets.length === 0) return 'No tickets match. Try fewer filters or different words.';
      const from = ((p.page || 1) - 1) * (p.limit || args.limit) + 1;
      const lines = [`${p.total ?? tickets.length} ticket${(p.total ?? tickets.length) === 1 ? '' : 's'} found, showing ${from}-${from + tickets.length - 1}:`, '', ...tickets.map((t) => `- ${ticketLine(t)}`)];
      lines.push('', 'Use get_ticket with an id for the full ticket and its recent comments.');
      if (p.hasNext) lines.push(`More results: call again with page ${(p.page || 1) + 1}.`);
      return lines.join('\n');
    },
  },
  {
    name: 'get_ticket',
    title: 'Get a ticket',
    scope: 'tickets:read',
    level: 'any',
    readOnly: true,
    description:
      'Read one ticket in full: description, status, priority, category, assignee, requester, dates, SLA state, custom fields and its most recent comments '
      + '(staff also see internal notes, marked as such; customers never do).',
    inputSchema: {
      ticket_id: ticketId,
      comment_limit: z.number().int().min(0).max(50).default(10).describe('How many of the most recent comments to include (0-50, default 10).'),
    },
    async handler(args, ctx) {
      const id = encodeURIComponent(args.ticket_id);
      const res = await ctx.backend.get('ticket', `/tickets/${id}`, { what: `reading ticket ${args.ticket_id}` });
      const t = res?.data || res;
      let comments = [];
      let commentNote = '';
      if (args.comment_limit > 0) {
        try {
          comments = asList(await ctx.backend.get('ticket', `/tickets/${id}/comments`, { what: `reading the comments of ${args.ticket_id}` }));
        } catch (error) {
          commentNote = `(Comments could not be loaded: ${error.message})`;
        }
      }
      const custom = t.custom_fields && typeof t.custom_fields === 'object' ? Object.entries(t.custom_fields).map(([k, v]) => `${k}: ${v}`).join('; ') : '';
      const head = [
        `${t.id}: ${t.title}`,
        facts([
          ['Status', String(t.status || '').replace('_', ' ')],
          ['Priority', t.priority],
          ['Category', t.category],
          ['Assignee', t.assignee_name ? `${t.assignee_name} (${t.assignee_email || t.assigned_to})` : t.assigned_to ? t.assigned_to : t.status ? 'unassigned' : null],
          ['Requested by', t.created_by_name ? `${t.created_by_name}${t.created_by_email ? ` (${t.created_by_email})` : ''}` : t.requester_name || null],
          ['Created', day(t.created_at)],
          ['Updated', t.updated_at ? `${day(t.updated_at)} (${ago(t.updated_at)})` : null],
          ['Due', day(t.due_date)],
          ['SLA', t.sla_breached === true ? 'breached' : t.sla_breached === false ? 'on track' : null],
          ['Tags', Array.isArray(t.tags) && t.tags.length ? t.tags.join(', ') : null],
          ['Custom fields', custom],
          ['Resolution', t.resolution],
        ]),
        '',
        'Description:',
        clip(t.description, 4000),
      ];
      const recent = comments.slice(-args.comment_limit);
      if (args.comment_limit > 0 && !commentNote) {
        head.push('', recent.length ? `Comments (${recent.length} of ${comments.length}, oldest first):` : 'No comments yet.');
        for (const c of recent) {
          const kind = c.is_internal ? ' [internal note]' : '';
          head.push(`- #${c.id} ${c.author || 'Unknown'}${c.author_role ? ` (${String(c.author_role).replace('_', ' ')})` : ''}, ${ago(c.created_at)}${kind}: ${clip(c.content, 1500)}`);
        }
      } else if (commentNote) head.push('', commentNote);
      return head.join('\n');
    },
  },
  {
    name: 'create_ticket',
    title: 'Create a ticket',
    scope: 'tickets:write',
    level: 'any',
    description:
      'Open a new support ticket. A clear title and a description with what happened, what was expected and any error text work best. '
      + 'The ticket is created as the person this connection acts as (the requester). Automations and assignment rules run as usual.',
    inputSchema: {
      title: z.string().trim().min(3).max(200).describe('Short summary of the problem.'),
      description: z.string().trim().min(3).max(20000).describe('What happened, what was expected, steps to reproduce, error messages.'),
      category: z.string().trim().min(1).max(100).default('General').describe('Category, for example General, Technical or Billing (default General).'),
      priority: z.enum(PRIORITIES).default('medium').describe('low, medium (default), high or critical.'),
      assignee: z.string().trim().max(200).optional().describe('Staff only: assign right away to "me", a user id, or a name/e-mail (needs users:read). Customers cannot assign.'),
    },
    async handler(args, ctx) {
      const body = { title: args.title, description: args.description, category: args.category, priority: args.priority };
      if (args.assignee) body.assignee_id = await resolveAssignee(args.assignee, ctx);
      const res = await ctx.backend.post('ticket', '/tickets', { body, what: 'creating the ticket' });
      const t = res?.data || res;
      return [`Created ticket ${t.id}: ${t.title}`, facts([['Status', t.status], ['Priority', t.priority], ['Category', t.category], ['Assignee', t.assignee_name || (t.assigned_to ? 'assigned' : 'unassigned')]])].join('\n');
    },
  },
  {
    name: 'update_ticket',
    title: 'Update a ticket',
    scope: 'tickets:write',
    level: 'staff',
    description:
      'Change a ticket\'s status, priority, assignee or category (support staff only). Pass only what should change. '
      + 'To hand a ticket to someone use assignee ("me", a user id, or a name/e-mail with users:read); use "unassigned" to clear it.',
    inputSchema: {
      ticket_id: ticketId,
      status: z.enum(STATUSES).optional().describe('New status.'),
      priority: z.enum(PRIORITIES).optional().describe('New priority.'),
      assignee: z.string().trim().max(200).optional().describe('New assignee: "me", a user id, a name/e-mail, or "unassigned".'),
      category: z.string().trim().min(1).max(100).optional().describe('New category.'),
    },
    async handler(args, ctx) {
      const body = {};
      if (args.status) body.status = args.status;
      if (args.priority) body.priority = args.priority;
      if (args.category) body.category = args.category;
      if (args.assignee !== undefined) body.assignee_id = /^(unassigned|none|nobody)$/i.test(args.assignee.trim()) ? null : await resolveAssignee(args.assignee, ctx);
      if (Object.keys(body).length === 0) throw new ToolError('Nothing to change: pass at least one of status, priority, assignee or category.');
      const res = await ctx.backend.put('ticket', `/tickets/${encodeURIComponent(args.ticket_id)}`, { body, what: `updating ticket ${args.ticket_id}` });
      const t = res?.data || res;
      const changed = Object.entries({ status: args.status, priority: args.priority, category: args.category, assignee: args.assignee }).filter(([, v]) => v !== undefined).map(([k, v]) => `${k} -> ${v}`);
      return `Updated ${t.id || args.ticket_id} (${changed.join(', ')}).\nNow: ${ticketLine({ ...t, id: t.id || args.ticket_id })}`;
    },
  },
  {
    name: 'add_comment',
    title: 'Comment on a ticket',
    scope: 'tickets:write',
    level: 'any',
    description:
      'Add a comment to a ticket. By default it is a public reply the requester can see (and they are notified). '
      + 'Set internal=true for a private note only support staff can read; customers cannot post internal notes.',
    inputSchema: {
      ticket_id: ticketId,
      comment: z.string().trim().min(1).max(20000).describe('The comment text.'),
      internal: z.boolean().default(false).describe('true = internal note visible to staff only. false (default) = public reply.'),
    },
    async handler(args, ctx) {
      const res = await ctx.backend.post('ticket', `/tickets/${encodeURIComponent(args.ticket_id)}/comments`, {
        body: { content: args.comment, is_internal: args.internal },
        what: `commenting on ${args.ticket_id}`,
      });
      const c = res?.data || res;
      return `Added ${c.is_internal ? 'an internal note' : 'a public reply'} (comment #${c.id}) to ${args.ticket_id}.`;
    },
  },

  // ------------------------------------------------------------------------------------------------ knowledge base
  {
    name: 'search_knowledge_base',
    title: 'Search the knowledge base',
    scope: 'kb:read',
    level: 'any',
    readOnly: true,
    description: 'Search published knowledge base articles (how-tos, troubleshooting, policies). Returns titles, ids and short excerpts; use get_article for the full text.',
    inputSchema: {
      query: z.string().trim().min(2).max(200).describe('What to look for, in plain words (at least 2 characters).'),
      category: z.string().trim().max(100).optional().describe('Only articles in this category name.'),
      limit: z.number().int().min(1).max(20).default(5).describe('How many articles to return (1-20, default 5).'),
    },
    async handler(args, ctx) {
      const res = await ctx.backend.get('kb', '/api/kb/search', { query: { q: args.query, category: args.category, limit: args.limit }, what: 'searching the knowledge base' });
      const articles = asList(res, 'articles');
      if (articles.length === 0) return `No published articles match "${args.query}".`;
      const lines = [`${articles.length} article${articles.length === 1 ? '' : 's'} for "${args.query}":`, ''];
      for (const a of articles) {
        lines.push(`- ${a.title} (id ${a.id})${a.categoryName ? ` [${a.categoryName}]` : ''}`);
        const blurb = a.summary || htmlToText(a.content);
        if (blurb) lines.push(`  ${clip(blurb.replace(/\s+/g, ' '), 220)}`);
      }
      lines.push('', 'Use get_article with an id to read one in full.');
      return lines.join('\n');
    },
  },
  {
    name: 'get_article',
    title: 'Read a knowledge base article',
    scope: 'kb:read',
    level: 'any',
    readOnly: true,
    description: 'Read one knowledge base article in full as plain text. Customers can only open published articles.',
    inputSchema: { article_id: z.string().trim().regex(UUID_RE, 'an article id (uuid) from search_knowledge_base').describe('Article id from search_knowledge_base.') },
    async handler(args, ctx) {
      const res = await ctx.backend.get('kb', `/api/kb/articles/${args.article_id}`, { what: 'reading the article' });
      const a = res?.data || res;
      return [
        `${a.title}`,
        facts([['Category', a.category_name], ['Status', a.status], ['Tags', Array.isArray(a.tags) && a.tags.length ? a.tags.join(', ') : null], ['Updated', day(a.updated_at)], ['Author', a.author_name]]),
        '',
        a.summary ? `${a.summary}\n` : '',
        clip(htmlToText(a.content), 12000),
      ].join('\n').trim();
    },
  },

  // ------------------------------------------------------------------------------------------------ workflows
  {
    name: 'list_workflows',
    title: 'List workflows',
    scope: 'workflows:run',
    level: 'staff',
    readOnly: true,
    description: 'List automation workflows with their status and trigger. Only active workflows that use the "API call" trigger can be started with run_workflow; those are marked runnable.',
    inputSchema: {
      runnable_only: z.boolean().default(false).describe('true = only workflows run_workflow can start (active, "API call" trigger).'),
      limit: z.number().int().min(1).max(100).default(50).describe('Maximum workflows to return (1-100, default 50).'),
    },
    async handler(args, ctx) {
      const res = await ctx.backend.get('workflow', '/workflows', { query: { limit: 100 }, what: 'listing workflows' });
      let rows = asList(res).map((w) => ({ ...w, trigger: triggerTypeOf(w.definition), runnable: w.status === 'active' && triggerTypeOf(w.definition) === 'api_call' }));
      if (args.runnable_only) rows = rows.filter((w) => w.runnable);
      rows = rows.slice(0, args.limit);
      if (rows.length === 0) return args.runnable_only ? 'No workflow can be started from here. A workflow needs the "API call" trigger and the active status.' : 'This organization has no workflows yet.';
      return [
        `${rows.length} workflow${rows.length === 1 ? '' : 's'}:`, '',
        ...rows.map((w) => `- ${w.name} (id ${w.id}) | ${w.status} | trigger: ${w.trigger || 'none'}${w.runnable ? ' | RUNNABLE' : ''}${w.executionCount ? ` | ${w.executionCount} runs` : ''}${w.description ? `\n  ${clip(w.description, 160)}` : ''}`),
        '', 'Use run_workflow with an id marked RUNNABLE.',
      ].join('\n');
    },
  },
  {
    name: 'run_workflow',
    title: 'Run a workflow',
    scope: 'workflows:run',
    level: 'staff',
    description:
      'Start an active workflow that uses the "API call" trigger (see list_workflows). Optionally pass a JSON payload the workflow can read and a ticket id for it to act on. '
      + 'Workflows can change tickets and send notifications, so only run one when that is what the user wants.',
    inputSchema: {
      workflow_id: z.string().trim().regex(UUID_RE, 'a workflow id (uuid) from list_workflows').describe('Workflow id from list_workflows.'),
      payload: z.record(z.string(), z.unknown()).default({}).describe('JSON object handed to the workflow as its trigger payload.'),
      ticket_id: ticketId.optional().describe('Ticket the workflow should act on, for example TICK-1129.'),
    },
    async handler(args, ctx) {
      const body = { payload: args.payload };
      if (args.ticket_id) body.ticketId = args.ticket_id;
      const res = await ctx.backend.post('workflow', `/workflows/${args.workflow_id}/trigger`, { body, what: 'starting the workflow' });
      return `Workflow started. Execution ${res?.executionId || res?.data?.executionId || '(id unavailable)'} is ${res?.status || res?.data?.status || 'running'}.`;
    },
  },

  // ------------------------------------------------------------------------------------------------ metrics, people
  {
    name: 'get_metrics',
    title: 'Get support metrics',
    scope: 'metrics:read',
    level: 'staff',
    readOnly: true,
    description: 'Core support metrics for a period: tickets created, resolved and open, resolution rate, resolution and first-response times, SLA compliance and customer satisfaction. Same numbers as the Analytics and Reports pages.',
    inputSchema: { range: z.enum(['24h', '7d', '30d', '90d', '1y', 'all']).default('30d').describe('Period: 24h, 7d, 30d (default), 90d, 1y or all.') },
    async handler(args, ctx) {
      const res = await ctx.backend.get('analytics', '/api/analytics/metrics/core', { query: { range: args.range }, what: 'reading metrics' });
      const m = res?.data || res;
      const t = m.tickets || {};
      const r = m.resolution || {};
      const f = m.firstResponse || {};
      const s = m.sla || {};
      const c = m.csat || {};
      const hrs = (v) => (v === null || v === undefined ? 'n/a' : `${v}h`);
      const pct = (v) => (v === null || v === undefined ? 'n/a' : `${v}%`);
      return [
        `Support metrics, ${m.label || m.range}:`,
        facts([
          ['Tickets created', t.created], ['Resolved', t.resolved], ['Cancelled', t.cancelled], ['Resolution rate', pct(t.resolutionRate)],
          ['Open right now', t.openNow], ['Open and unassigned now', t.unassignedOpenNow], ['All tickets ever', t.totalAllTime],
          ['Time to resolve (avg / median)', `${hrs(r.avgHours)} / ${hrs(r.medianHours)} over ${r.count ?? 0} tickets`],
          ['First response (avg / median)', `${hrs(f.avgHours)} / ${hrs(f.medianHours)} over ${f.count ?? 0} tickets`],
          ['SLA resolution compliance', `${pct(s.resolutionCompliance)} (${s.resolutionMet ?? 0} met, ${s.resolutionBreached ?? 0} breached)`],
          ['SLA first-response compliance', `${pct(s.firstResponseCompliance)} (${s.firstResponseMet ?? 0} met, ${s.firstResponseBreached ?? 0} breached)`],
          ['Customer satisfaction', `${pct(c.percent)} positive from ${c.total ?? 0} responses`],
        ]),
      ].join('\n');
    },
  },
  {
    name: 'find_users',
    title: 'Find people',
    scope: 'users:read',
    level: 'staff',
    readOnly: true,
    description: 'Look up people in this organization by name or e-mail and get their user ids (for example to assign a ticket). Support staff only.',
    inputSchema: {
      query: z.string().trim().min(1).max(100).describe('Part of a name or e-mail address.'),
      role: z.enum(['agent', 'tenant_admin', 'viewer']).optional().describe('Only people with this role (viewer = customer).'),
      limit: z.number().int().min(1).max(25).default(10).describe('Maximum people to return (1-25, default 10).'),
    },
    async handler(args, ctx) {
      const res = await ctx.backend.get('user', '/users', { query: { search: args.query, role: args.role, limit: args.limit, status: 'active' }, what: 'looking up people' });
      const users = asList(res, 'users');
      if (users.length === 0) return `Nobody matches "${args.query}".`;
      return [`${users.length} ${users.length === 1 ? 'person' : 'people'}:`, '', ...users.map((u) => `- ${u.name} <${u.email}> | ${String(u.role).replace('_', ' ')} | id ${u.id}`)].join('\n');
    },
  },
];

export const toolsFor = (principal) => TOOLS.filter((t) => canUse(principal, t));

/** Result of a tool run: readable text, or an isError result with a sentence the assistant can act on. */
export async function runTool(tool, args, ctx) {
  try {
    const text = await tool.handler(args, ctx);
    return { content: [{ type: 'text', text: String(text) }] };
  } catch (error) {
    if (error instanceof ToolError) return { content: [{ type: 'text', text: error.message }], isError: true };
    ctx.log?.error?.(`tool ${tool.name} failed:`, error);
    return { content: [{ type: 'text', text: `Something went wrong while running ${tool.name}. Try again; if it keeps failing, ask an administrator to check the MCP service logs.` }], isError: true };
  }
}
