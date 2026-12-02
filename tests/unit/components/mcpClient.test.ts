import { describe, it, expect } from 'vitest';
import {
  argFields, cleanValues, guessTicketField, prefillFromTicket, pruneValues, registerSchema, suggestTemplates, validateField, validateValues,
} from '@/components/settings/integrations/mcp-client/schemaForm';
import {
  ACTION_CATALOG, defaultActionConfig, getActionDefinition, summarizeAction, toEngineConfig, validateActionConfig, validateWorkflowNodes,
} from '@/components/workflow/actionCatalog';
import { ACTION_ALIASES } from '../../../backend-ex/microservices/workflow-service/workflowActions.js';

const SCHEMA = {
  type: 'object',
  properties: {
    order_id: { type: 'string', description: 'Order id' },
    include_items: { type: 'boolean' },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
    mode: { type: 'string', enum: ['short', 'full'] },
    filters: { type: 'object' },
    description: { type: 'string' },
  },
  required: ['order_id', 'limit'],
};

describe('MCP tool argument form (generated from the JSON schema)', () => {
  const fields = argFields(SCHEMA);

  it('builds one field per property with the right kind and required flag', () => {
    expect(fields.map((f) => [f.name, f.kind, f.required])).toEqual([
      ['order_id', 'text', true], ['include_items', 'boolean', false], ['limit', 'integer', true],
      ['mode', 'select', false], ['filters', 'json', false], ['description', 'textarea', false],
    ]);
    expect(fields[0].label).toBe('Order id');
    expect(fields[3].options?.map((o) => o.value)).toEqual(['short', 'full']);
  });

  it('validates required values, numbers, ranges, enums and JSON; placeholders pass', () => {
    const errors = validateValues(fields, { limit: '500', mode: 'x', filters: '[1]' });
    expect(errors.order_id).toMatch(/required/);
    expect(errors.limit).toMatch(/at most 50/);
    expect(errors.mode).toMatch(/valid/);
    expect(errors.filters).toMatch(/JSON object/);
    expect(validateValues(fields, { order_id: 'A-1', limit: '5', filters: '{"a":1}' })).toEqual({});
    expect(validateValues(fields, { order_id: '{{ticket.id}}', limit: '{{ticket.priority}}' })).toEqual({});
    expect(validateField(fields[2], '2.5')).toMatch(/whole number/);
  });

  it('cleans values for storage: empty dropped, checkbox boolean, text kept as typed', () => {
    expect(cleanValues(fields, { order_id: ' A-1 ', include_items: true, limit: '5', mode: '', filters: '' })).toEqual({ order_id: ' A-1 ', include_items: true, limit: '5' });
    expect(pruneValues(fields, { order_id: 'x', gone: 'y' })).toEqual({ order_id: 'x' });
  });

  it('prefills from a ticket by argument name, and suggests {{ticket.*}} placeholders for workflows', () => {
    const textFields = argFields({ type: 'object', properties: { title: { type: 'string' }, ticket_id: { type: 'string' }, query: { type: 'string' }, other: { type: 'string' }, priority: { type: 'string' } } });
    expect(prefillFromTicket(textFields, { id: 'T-9', title: 'VPN down', description: 'cannot connect', priority: 'high' })).toEqual({ title: 'VPN down', ticket_id: 'T-9', query: 'cannot connect', priority: 'high' });
    expect(suggestTemplates(textFields)).toEqual({ title: '{{ticket.title}}', ticket_id: '{{ticket.id}}', query: '{{ticket.description}}', priority: '{{ticket.priority}}' });
    expect(guessTicketField('RequesterEmail')).toBe('requester_email');
    expect(guessTicketField('colour')).toBeNull();
  });
});

describe('Call MCP tool in the workflow catalog', () => {
  it('is offered, known to the engine and has a form for every setting', () => {
    const def = getActionDefinition('mcp_call_tool');
    expect(def?.category).toBe('Integrations');
    expect(ACTION_ALIASES.mcp_call_tool).toBe('mcp_call_tool');
    expect(ACTION_CATALOG.filter((a) => a.value === 'mcp_call_tool')).toHaveLength(1);
    expect(def!.fields.map((f) => f.key)).toEqual(['serverId', 'toolName', 'arguments', 'saveToNote', 'targetVariable']);
  });

  it('requires a server and a tool, and checks the variable name', () => {
    expect(validateActionConfig('mcp_call_tool', {})).toMatchObject({ serverId: 'MCP server is required', toolName: 'Tool is required' });
    expect(validateActionConfig('mcp_call_tool', { serverId: 's1', toolName: 'ping' })).toEqual({});
    expect(validateActionConfig('mcp_call_tool', { serverId: 's1', toolName: 'ping', targetVariable: '1 bad' }).targetVariable).toMatch(/letters/);
  });

  it('checks required tool arguments once the tool schema is known', () => {
    registerSchema('srv-1', 'lookup', SCHEMA);
    expect(validateActionConfig('mcp_call_tool', { serverId: 'srv-1', toolName: 'lookup' })._form).toMatch(/Order id is required/);
    expect(validateActionConfig('mcp_call_tool', { serverId: 'srv-1', toolName: 'lookup', arguments: { order_id: '{{ticket.id}}', limit: '5' } })).toEqual({});
    expect(validateActionConfig('mcp_call_tool', { serverId: 'srv-1', toolName: 'lookup', arguments: { order_id: 'A', limit: 'many' } })._form).toMatch(/number/);
    const problems = validateWorkflowNodes([{ id: 'n', type: 'action', data: { label: 'Look up', config: { actionType: 'mcp_call_tool', config: { serverId: 'srv-1', toolName: 'lookup' } } } }]);
    expect(problems.join(' ')).toMatch(/Look up: Order id is required/);
  });

  it('has a card summary and engine config that keeps the arguments object', () => {
    expect(summarizeAction('mcp_call_tool', { serverId: 's', toolName: 'lookup_order', saveToNote: true, targetVariable: 'order' })).toBe('lookup_order, note, order');
    expect(summarizeAction('mcp_call_tool', {})).toBe('');
    expect(defaultActionConfig('mcp_call_tool')).toEqual({ saveToNote: false });
    const engine = toEngineConfig('mcp_call_tool', { serverId: 's', toolName: 't', arguments: { a: '{{ticket.title}}' }, saveToNote: true, targetVariable: '' });
    expect(engine).toEqual({ serverId: 's', toolName: 't', arguments: { a: '{{ticket.title}}' }, saveToNote: true });
  });
});
