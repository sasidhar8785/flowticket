/**
 * Workflow action `mcp_call_tool`: run a tool of a remote MCP server that a tenant administrator connected under
 * Integrations > MCP servers.
 *
 * Config (what the form in src/components/workflow/actionCatalog.ts saves):
 *   serverId        id of the MCP server (uuid)
 *   toolName        tool of that server; it must be enabled by the administrator
 *   arguments       object; every string may use {{ticket.title}}-style placeholders (resolved by the runner before this
 *                   executor sees them). Strings are converted to the types of the tool's input schema.
 *   saveToNote      true = post the result as an internal note on the ticket
 *   targetVariable  optional workflow variable that receives { text, structured, server, tool }
 *
 * The call goes through integration-engine with the service key and the tenant, which checks that the server belongs to the
 * tenant, that the tool is enabled, validates the arguments, applies the SSRF guard, timeouts and size limits and writes the
 * audit entry. A tool that reports an error fails the node. A test run (dry run) never calls the tool, because a tool may
 * have side effects: it checks the server, the tool and the arguments only.
 */
import { ActionError } from './workflowErrors.js';
import { coerceArguments, validateArguments, isPlainObject } from '../../shared/mcp-tool-schema.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const MAX_COMMENT = 10_000;
const STEP_TEXT_LIMIT = 2_000;

const clip = (s, n) => { const x = String(s ?? ''); return x.length > n ? `${x.slice(0, n - 1)}...` : x; };
const truthy = (v) => v === true || v === 'true';

/** Arguments arrive as an object, or as a JSON object in text (older / hand-written configs). */
export function readArguments(raw) {
  if (raw === undefined || raw === null || raw === '') return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (isPlainObject(parsed)) return parsed;
    } catch { /* fall through */ }
    throw new ActionError('The tool arguments are not a valid JSON object', 'INVALID_CONFIG');
  }
  if (!isPlainObject(raw)) throw new ActionError('The tool arguments must be an object', 'INVALID_CONFIG');
  return raw;
}

export function createMcpExecutors(h) {
  const { tenantOf, pick, dry, deps, executors } = h;
  const { services } = deps;

  const needServices = () => {
    if (!services?.mcpCallTool) throw new ActionError('Calls to other services are not configured for the workflow engine', 'NO_SERVICES');
    return services;
  };
  const guard = async (fn) => {
    try { return await fn(); } catch (e) {
      if (e instanceof ActionError) throw e;
      if (e?.name === 'ServiceCallError') throw new ActionError(e.message, e.code || 'SERVICE_CALL_FAILED');
      throw e;
    }
  };

  function readConfig(cfg) {
    const serverId = String(pick(cfg, 'serverId', 'server') ?? '').trim();
    if (!serverId) throw new ActionError('No MCP server chosen', 'INVALID_CONFIG');
    if (!UUID_RE.test(serverId)) throw new ActionError('The MCP server is not valid: choose a server from the list', 'INVALID_CONFIG');
    const toolName = String(pick(cfg, 'toolName', 'tool') ?? '').trim();
    if (!toolName) throw new ActionError('No MCP tool chosen', 'INVALID_CONFIG');
    const args = readArguments(pick(cfg, 'arguments', 'args'));
    const saveToNote = truthy(pick(cfg, 'saveToNote', 'saveAsNote'));
    const variable = pick(cfg, 'targetVariable');
    const targetVariable = variable === undefined ? null : String(variable).trim();
    if (targetVariable !== null && !VAR_NAME_RE.test(targetVariable)) throw new ActionError(`Variable name "${targetVariable}" is not valid (letters, digits and "_", max 40)`, 'INVALID_CONFIG');
    return { serverId, toolName, args, saveToNote, targetVariable };
  }

  async function mcp_call_tool(cfg, ctx) {
    const tenantId = tenantOf(ctx);
    const { serverId, toolName, args, saveToNote, targetVariable } = readConfig(cfg);
    const svc = needServices();

    if (ctx.dryRun) {
      const servers = await guard(() => svc.mcpListTools({ tenantId }));
      const server = (Array.isArray(servers) ? servers : []).find((s) => s.serverId === serverId);
      if (!server) throw new ActionError('The MCP server is not available: it was removed or turned off, or none of its tools are enabled', 'MCP_SERVER_UNAVAILABLE');
      const tool = server.tools.find((t) => t.name === toolName);
      if (!tool) throw new ActionError(`The tool "${toolName}" is not enabled on "${server.serverName}"`, 'MCP_TOOL_UNAVAILABLE');
      const problems = validateArguments(tool.inputSchema, coerceArguments(tool.inputSchema, args));
      if (problems.length > 0) throw new ActionError(`Invalid tool arguments: ${problems.slice(0, 3).join('; ')}`, 'INVALID_CONFIG');
      return dry(`would call "${toolName}" on "${server.serverName}"${saveToNote ? ' and add the result as an internal note' : ''}${targetVariable ? ` and save it in {{vars.${targetVariable}}}` : ''} (tools are not called in test runs)`,
        { server: server.serverName, tool: toolName, argumentNames: Object.keys(args), saveToNote, targetVariable });
    }

    const result = await guard(() => svc.mcpCallTool({
      tenantId, actorUserId: ctx.actorUserId, serverId, tool: toolName, args, ticketId: ctx.ticket?.id, workflowId: ctx.workflowId
    }));
    const server = result.server || serverId;
    if (result.isError) throw new ActionError(`The tool "${toolName}" on "${server}" reported an error: ${clip(result.text, 300)}`, 'TOOL_ERROR');

    if (targetVariable) {
      ctx.vars = ctx.vars || {};
      ctx.vars[targetVariable] = { text: result.text, structured: result.structuredContent ?? null, server, tool: toolName };
    }
    if (saveToNote) {
      if (!ctx.ticket?.id) throw new ActionError('Saving the result as a note needs a ticket, but the workflow was started without one', 'NO_TICKET');
      const body = `MCP tool "${toolName}" (${server}):\n\n${result.text || '(no output)'}`;
      await executors.add_comment({ comment: clip(body, MAX_COMMENT), commentType: 'internal' }, ctx);
    }
    return {
      data: { server, tool: toolName, durationMs: result.durationMs, truncated: Boolean(result.truncated), text: clip(result.text, STEP_TEXT_LIMIT), savedToNote: saveToNote, variable: targetVariable },
      message: `Ran "${toolName}" on "${server}"${saveToNote ? ', result added as an internal note' : ''}${targetVariable ? `, result in {{vars.${targetVariable}}}` : ''}`
    };
  }

  return { executors: { mcp_call_tool } };
}
