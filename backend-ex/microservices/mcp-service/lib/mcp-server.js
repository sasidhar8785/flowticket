/**
 * One McpServer per request (stateless Streamable HTTP): it is built for exactly the caller of that request, so the
 * tools, resources and prompts it exposes are the ones this key / role may use, and every handler closes over the
 * verified principal. Nothing is shared between callers or tenants.
 */
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { createBackend } from './backend.js';
import { htmlToText } from './format.js';
import { canUse, describePrincipal, isStaff } from './principal.js';
import { runTool, toolsFor, TOOLS } from './tools.js';

export const SERVER_INFO = Object.freeze({ name: 'flowticket', title: 'FlowTicket', version: '1.0.0' });

const text = (uri, body, mimeType = 'text/plain') => ({ contents: [{ uri: String(uri), mimeType, text: body }] });

const RESOURCES = [
  { name: 'ticket', template: 'flowticket://tickets/{ticket_id}', scope: 'tickets:read', description: 'A FlowTicket ticket with its recent comments, as text.', tool: 'get_ticket', argKey: 'ticket_id' },
  { name: 'article', template: 'flowticket://kb/{article_id}', scope: 'kb:read', description: 'A published knowledge base article, as text.', tool: 'get_article', argKey: 'article_id' },
];

const PROMPTS = [
  {
    name: 'triage_ticket',
    title: 'Triage a ticket',
    scope: 'tickets:read',
    level: 'staff',
    description: 'Read a ticket, check the knowledge base, and propose priority, category, assignee and a first response.',
    build: (ticketId) => `Triage FlowTicket ticket ${ticketId}.\n\n1. Read it with get_ticket.\n2. Search the knowledge base (search_knowledge_base) for anything relevant.\n3. Recommend a priority, a category and who should own it, and say why in one or two sentences each.\n4. Draft a short first response to the requester that links the right article if there is one.\n\nDo not change the ticket or reply to the requester until I confirm.`,
  },
  {
    name: 'draft_reply',
    title: 'Draft a reply',
    scope: 'tickets:read',
    level: 'staff',
    description: 'Draft a customer-facing reply to a ticket, using its history and the knowledge base. Nothing is posted.',
    build: (ticketId) => `Draft a reply to the requester of FlowTicket ticket ${ticketId}.\n\nRead the ticket and its comments with get_ticket, look for a matching article with search_knowledge_base, then write a clear, friendly reply in plain language that answers the latest message, says what happens next, and does not promise anything the ticket does not support. Show me the draft; do not post it with add_comment until I say so.`,
  },
];

/** Instructions the assistant reads once on connect: who it is acting as and what it may do. */
export function instructionsFor(principal) {
  const tools = toolsFor(principal);
  const customer = principal.role === 'viewer';
  return [
    'FlowTicket service desk. You act as the person this connection belongs to, inside one organization; you cannot see anything that person could not see in the web app.',
    `Connection: ${describePrincipal(principal)}.`,
    customer ? 'This is a customer connection: only tickets this customer requested and published knowledge base articles are visible, and internal notes are never shown.' : '',
    `Available tools: ${tools.map((t) => t.name).join(', ') || 'none (this key has no usable scopes)'}.`,
    'Tools that need other key scopes or a staff role are not listed. Ticket ids look like TICK-1129. Ask before changing tickets, commenting or running workflows.',
  ].filter(Boolean).join('\n');
}

export function createMcpServer(principal, { backend = createBackend(principal), log = console } = {}) {
  const server = new McpServer(SERVER_INFO, { instructions: instructionsFor(principal), capabilities: { logging: {} } });
  const ctx = { principal, backend, log };

  for (const tool of toolsFor(principal)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: `${tool.description}\n\nNeeds: ${tool.scope}${tool.level === 'staff' ? ', support staff role' : ''}.`,
        inputSchema: tool.inputSchema,
        annotations: { title: tool.title, readOnlyHint: Boolean(tool.readOnly), destructiveHint: false, idempotentHint: Boolean(tool.readOnly), openWorldHint: false },
      },
      async (args) => {
        const started = Date.now();
        const result = await runTool(tool, args, ctx);
        log.log?.(`MCP tool=${tool.name} tenant=${principal.tenantId} user=${principal.userId} auth=${principal.authType}${principal.keyId ? ` key=${principal.keyId}` : ''} ${result.isError ? 'error' : 'ok'} ${Date.now() - started}ms`);
        return result;
      }
    );
  }

  for (const r of RESOURCES) {
    if (!canUse(principal, r)) continue;
    const tool = TOOLS.find((t) => t.name === r.tool);
    server.registerResource(
      r.name,
      new ResourceTemplate(r.template, { list: undefined }),
      { title: r.name === 'ticket' ? 'Ticket' : 'Knowledge base article', description: r.description, mimeType: 'text/plain' },
      async (uri, vars) => {
        const result = await runTool(tool, { [r.argKey]: String(vars[r.argKey]), ...(r.name === 'ticket' ? { comment_limit: 20 } : {}) }, ctx);
        if (result.isError) throw new Error(result.content[0].text);
        return text(uri, result.content[0].text);
      }
    );
  }

  for (const p of PROMPTS) {
    if (!canUse(principal, p)) continue;
    server.registerPrompt(
      p.name,
      { title: p.title, description: p.description, argsSchema: { ticket_id: z.string().trim().min(1).max(64).describe('Ticket id, for example TICK-1129.') } },
      ({ ticket_id: ticketId }) => ({ messages: [{ role: 'user', content: { type: 'text', text: p.build(ticketId) } }] })
    );
  }

  return server;
}

export { htmlToText, isStaff };
