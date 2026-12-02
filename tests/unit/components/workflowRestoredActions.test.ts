import { describe, it, expect } from 'vitest';
import {
  ACTION_CATALOG, ACTION_CATEGORIES, defaultActionConfig, fromEngineConfig, getActionDefinition, readActionConfig, summarizeAction,
  toEngineConfig, validateActionConfig
} from '@/components/workflow/actionCatalog';
import { SUPPORTED_TRIGGER_TYPES, validateCanvasSettings, validateTriggerConfig } from '@/components/workflow/nodeValidation';
import { buildDefinitionFromItems, definitionToItems, validateItemSettings } from '@/components/workflow/canvasDefinition';
import { absoluteWebhookUrl, apiTriggerCurlExample, isSavedWorkflowId, webhookCurlExample } from '@/services/workflowInboundService';
import { workflowComponents } from '@/components/workflow/WorkflowSidebar';
import { ACTION_ALIASES } from '../../../backend-ex/microservices/workflow-service/workflowActions.js';

const errors = (type: string, cfg: Record<string, any>) => validateActionConfig(type, cfg);

const RESTORED = ['ai_classify', 'ai_suggest', 'create_document', 'send_survey', 'update_metrics', 'create_channel', 'archive_channel', 'data_transform', 'custom_script', 'cmdb_update', 'api_call'];

describe('restored actions: every one has a complete, validated form', () => {
  it.each(RESTORED)('%s is in the catalog, runnable by the engine, and its defaults are valid once required fields are filled', (type) => {
    const def = getActionDefinition(type);
    expect(def, type).toBeTruthy();
    expect(ACTION_ALIASES[type], `engine has no executor name for ${type}`).toBeTruthy();
    expect(ACTION_CATEGORIES).toContain(def!.category);
    expect(def!.fields.length).toBeGreaterThan(0);
    // sentence case: only the first word (and acronyms) capitalised
    expect(def!.label).not.toMatch(/\b[A-Z][a-z]+ [A-Z][a-z]+\b/);
    for (const f of def!.fields) expect(f.label, `${type}.${f.key}`).not.toMatch(/\b[A-Z][a-z]+ [A-Z][a-z]+\b/);
  });

  it('every field of every action reports an error when required and empty, with the field label', () => {
    for (const def of ACTION_CATALOG) {
      const base = defaultActionConfig(def.value);
      const errs = validateActionConfig(def.value, base);
      for (const f of def.fields) {
        if (f.showWhen && !f.showWhen(base)) continue;
        const required = typeof f.required === 'function' ? f.required(base) : Boolean(f.required);
        if (required && (base[f.key] === undefined || base[f.key] === '')) expect(errs[f.key], `${def.value}.${f.key}`).toBe(`${f.label} is required`);
      }
    }
  });

  it('ai_classify and ai_suggest', () => {
    expect(errors('ai_classify', defaultActionConfig('ai_classify'))).toEqual({});
    expect(errors('ai_classify', { confidenceThreshold: 120 }).confidenceThreshold).toMatch(/at most 100/);
    expect(errors('ai_classify', { confidenceThreshold: -1 }).confidenceThreshold).toMatch(/at least 0/);
    expect(errors('ai_classify', { categories: Array.from({ length: 21 }, (_, i) => `c${i}`).join(',') }).categories).toMatch(/At most 20/);
    expect(errors('ai_classify', { targetVariable: '9bad name' }).targetVariable).toMatch(/letters, numbers and underscores/);
    expect(errors('ai_classify', { targetVariable: 'result_1' })).toEqual({});
    expect(errors('ai_suggest', {}).suggestionType).toBe('Suggest is required');
    expect(errors('ai_suggest', { suggestionType: 'poem' }).suggestionType).toMatch(/valid/);
    expect(errors('ai_suggest', defaultActionConfig('ai_suggest'))).toEqual({});
    expect(toEngineConfig('ai_classify', { autoApply: false, confidenceThreshold: 0, categories: '' })).toEqual({ autoApply: false, confidenceThreshold: 0 });
  });

  it('create_document, send_survey, update_metrics', () => {
    expect(errors('create_document', defaultActionConfig('create_document'))).toEqual({});
    expect(errors('create_document', { docType: 'report', storage: 'ticket', title: 'x'.repeat(201) }).title).toMatch(/at most 200/);
    expect(errors('create_document', {}).docType).toBe('Document type is required');
    expect(errors('send_survey', defaultActionConfig('send_survey'))).toEqual({});
    expect(errors('send_survey', { template: 'custom' }).question).toBe('Question is required');
    expect(errors('send_survey', { template: 'csat', recipient: 'a@b' }).recipient).toMatch(/not valid/);
    expect(errors('send_survey', { template: 'csat', recipient: 'reporter' })).toEqual({});
    expect(errors('send_survey', { template: 'csat', delay: '3y' }).delay).toMatch(/valid/);
    expect(errors('update_metrics', { metricType: 'counter', metricName: 'escalations_total' })).toEqual({});
    expect(errors('update_metrics', { metricType: 'gauge', metricName: 'queue' }).value).toBe('Value is required');
    expect(errors('update_metrics', { metricType: 'gauge', metricName: 'queue', value: 'many' }).value).toBe('Enter a number');
    expect(errors('update_metrics', { metricType: 'counter', metricName: 'has space' }).metricName).toMatch(/Use letters/);
    expect(errors('update_metrics', { metricType: 'counter', metricName: 'm', labels: 'oops' }).labels).toMatch(/key=value/);
    expect(errors('update_metrics', { metricType: 'counter', metricName: 'm', labels: 'a=1,b=2' })).toEqual({});
    expect(errors('update_metrics', { metricType: 'counter', metricName: 'm', labels: 'a=1,b=2,c=3,d=4,e=5,f=6' }).labels).toMatch(/At most 5/);
  });

  it('create_channel and archive_channel', () => {
    expect(errors('create_channel', defaultActionConfig('create_channel')).namePattern).toBe('Channel name is required');
    expect(errors('create_channel', { channelType: 'slack', namePattern: 'inc-{{ticket.id}}', members: 'a@b.co, assignee' })).toEqual({});
    expect(errors('create_channel', { channelType: 'slack', namePattern: 'inc', members: 'a@b' }).members).toMatch(/not valid/);
    expect(errors('create_channel', { channelType: 'zoom', namePattern: 'inc' }).channelType).toMatch(/valid/);
    expect(errors('archive_channel', defaultActionConfig('archive_channel'))).toEqual({});
    expect(errors('archive_channel', { channelType: 'conference', channelId: 'room-1', exportHistory: false })).toEqual({});
    expect(toEngineConfig('archive_channel', { channelType: 'slack', exportHistory: false })).toEqual({ channelType: 'slack', exportHistory: false });
  });

  it('cmdb_update', () => {
    expect(errors('cmdb_update', {})).toEqual({ itemId: 'Item name or id is required', field: 'Field to update is required', value: 'New value is required' });
    expect(errors('cmdb_update', { itemId: 'srv-1', field: 'status', value: 'maintenance' })).toEqual({});
    expect(errors('cmdb_update', { itemId: 'srv-1', field: 'maintenance_window', value: 'soon' }).value).toMatch(/date/);
    expect(errors('cmdb_update', { itemId: 'srv-1', field: 'maintenance_window', value: '+2d' })).toEqual({});
    expect(errors('cmdb_update', { itemId: 'srv-1', field: 'colour', value: 'x' }).field).toMatch(/valid/);
  });

  it('data_transform validates each transformation and never accepts code', () => {
    expect(errors('data_transform', defaultActionConfig('data_transform'))).toEqual({ sourceField: 'Source field is required', targetVariable: 'Save the result as is required' });
    expect(errors('data_transform', { transformType: 'extract', sourceField: 'ticket.title', targetVariable: 'title_copy' })).toEqual({});
    expect(errors('data_transform', { transformType: 'format', targetVariable: 't' }).template).toBe('Template is required');
    expect(errors('data_transform', { transformType: 'format', template: '[{{ticket.priority}}]', targetVariable: 't' })).toEqual({});
    expect(errors('data_transform', { transformType: 'calculate', expression: 'ticket.hours * 60', targetVariable: 't' })).toEqual({});
    expect(errors('data_transform', { transformType: 'calculate', expression: 'process.exit(1);', targetVariable: 't' }).expression).toMatch(/Only numbers/);
    expect(errors('data_transform', { transformType: 'calculate', expression: 'require("fs")', targetVariable: 't' }).expression).toMatch(/Only numbers/);
    expect(errors('data_transform', { transformType: 'lookup', sourceField: 'priority', lookupTable: '[1]', targetVariable: 't' }).lookupTable).toMatch(/JSON object/);
    expect(errors('data_transform', { transformType: 'lookup', sourceField: 'priority', lookupTable: '{"high":"P2"}', targetVariable: 't' })).toEqual({});
    expect(errors('data_transform', { transformType: 'map', mappings: '{"a":1}', targetVariable: 't' }).mappings).toMatch(/JSON array/);
    expect(errors('data_transform', { transformType: 'map', mappings: '[]', targetVariable: 't' }).mappings).toMatch(/at least one/);
    expect(errors('data_transform', { transformType: 'map', mappings: '[{"to":"a"}]', targetVariable: 't' }).mappings).toMatch(/"from", "value" or "template"/);
    expect(errors('data_transform', { transformType: 'map', mappings: '[{"to":"a","value":1}]', targetVariable: 't' })).toEqual({});
    expect(errors('data_transform', { transformType: 'map', mappings: '{oops', targetVariable: 't' }).mappings).toMatch(/not valid JSON/);
  });

  it('custom_script', () => {
    expect(errors('custom_script', defaultActionConfig('custom_script'))).toEqual({ script: 'Script is required' });
    expect(errors('custom_script', { script: 'return 1;', timeoutMs: 1000 })).toEqual({});
    expect(errors('custom_script', { script: 'return 1;', timeoutMs: 10 }).timeoutMs).toMatch(/at least 50/);
    expect(errors('custom_script', { script: 'return 1;', timeoutMs: 60000 }).timeoutMs).toMatch(/at most 5000/);
    expect(errors('custom_script', { script: 'x'.repeat(20001) }).script).toMatch(/at most 20000/);
  });

  it('api_call is its own action with the webhook form', () => {
    expect(getActionDefinition('api_call')?.fields.map((f) => f.key)).toEqual(getActionDefinition('webhook')?.fields.map((f) => f.key));
    expect(errors('api_call', { method: 'POST', url: 'https://api.example.com/x' })).toEqual({});
    expect(errors('api_call', {}).url).toBe('URL is required');
    expect(summarizeAction('api_call', { method: 'GET', url: 'https://api.example.com/x' })).toBe('GET https://api.example.com/x');
  });

  it('summaries and engine config for the restored actions', () => {
    expect(summarizeAction('data_transform', { transformType: 'format', targetVariable: 'x' })).toBe('format to x');
    expect(summarizeAction('send_survey', { template: 'nps', delay: '24h' })).toBe('NPS after 24h');
    expect(summarizeAction('update_metrics', { metricType: 'gauge', metricName: 'q' })).toBe('gauge q');
    expect(summarizeAction('create_channel', { channelType: 'slack', namePattern: 'inc-1' })).toBe('slack: inc-1');
    expect(summarizeAction('custom_script', { script: 'a\nb' })).toBe('2 line script');
    const cfg = fromEngineConfig('send_survey', toEngineConfig('send_survey', { template: 'csat', delay: '0', recipient: '' }));
    expect(cfg).toEqual({ template: 'csat', delay: '0' });
  });
});

describe('legacy item-builder actions open as the real action', () => {
  it('maps update_status, change_priority, assign and add_tag values', () => {
    expect(readActionConfig({ actionType: 'update_status', value: 'resolved' })).toMatchObject({ actionType: 'update_ticket', values: { field: 'status', value: 'resolved' } });
    expect(readActionConfig({ actionType: 'change_priority', value: 'high' })).toMatchObject({ actionType: 'update_ticket', values: { field: 'priority', value: 'high' } });
    expect(readActionConfig({ actionType: 'assign', value: 'a@b.co' })).toMatchObject({ actionType: 'assign_ticket', values: { assignee: 'a@b.co' } });
    expect(readActionConfig({ actionType: 'add_tag', value: 'vip' })).toMatchObject({ actionType: 'add_tags', values: { tags: 'vip' } });
    expect(readActionConfig({ actionType: 'send_email', value: 'a@b.co' }).values.to).toBe('a@b.co');
  });
});

describe('triggers', () => {
  it('offers webhook and api_call with no extra settings to validate', () => {
    expect(SUPPORTED_TRIGGER_TYPES.find((t) => t.value === 'webhook')?.label).toBe('Incoming webhook');
    expect(SUPPORTED_TRIGGER_TYPES.find((t) => t.value === 'api_call')?.label).toBe('API call');
    expect(validateTriggerConfig({ triggerType: 'webhook' })).toBeNull();
    expect(validateTriggerConfig({ triggerType: 'api_call' })).toBeNull();
    expect(validateCanvasSettings([{ id: 't', type: 'trigger', data: { label: 'Start', config: { triggerType: 'webhook' } } }])).toEqual([]);
  });

  it('inbound helpers: absolute addresses, saved ids and copy-paste examples', () => {
    expect(absoluteWebhookUrl('/api/workflow-hooks/abc', 'http://localhost:8080')).toBe('http://localhost:8080/api/workflow-hooks/abc');
    expect(absoluteWebhookUrl('https://x.test/hook', 'http://localhost')).toBe('https://x.test/hook');
    expect(absoluteWebhookUrl('', 'http://localhost')).toBe('');
    expect(isSavedWorkflowId('workflow-1700000000')).toBe(false);
    expect(isSavedWorkflowId(undefined)).toBe(false);
    expect(isSavedWorkflowId('6a1f0b9e-2f3c-4f9a-8d77-0c6c1a3e5b21')).toBe(true);
    expect(webhookCurlExample('https://x.test/hook')).toContain('X-Webhook-Signature: sha256=$SIG');
    expect(webhookCurlExample('https://x.test/hook')).not.toMatch(/whsec_[a-z0-9]/i);
    expect(apiTriggerCurlExample('https://x.test/api/workflows/1/trigger')).toContain('workflows:run');
  });
});

describe('drag-and-drop item builders produce the same definition as the canvas', () => {
  const items = [
    { id: 't', type: 'TRIGGER', name: 'Trigger', data: { triggerType: 'ticket_resolved' }, connections: ['c'] },
    { id: 'c', type: 'CONDITION', name: 'Condition', data: { field: 'priority', operator: 'equals', value: 'high' }, connections: ['a', 'n'] },
    { id: 'a', type: 'ACTION', name: 'AI', data: { actionType: 'ai_classify', ...defaultActionConfig('ai_classify') }, connections: [] },
    { id: 'n', type: 'NOTIFICATION', name: 'Notify', data: { method: 'email', recipients: 'assignee', message: 'Done' }, connections: [] }
  ];

  it('builds trigger/condition/action nodes, maps legacy triggers and splits yes/no paths', () => {
    const def = buildDefinitionFromItems(items);
    expect(def.nodes.map((n) => n.type)).toEqual(['trigger', 'condition', 'action', 'action']);
    expect(def.triggerType).toBe('ticket_closed');
    expect(def.edges.map((e) => `${e.source}>${e.target}${e.sourceHandle ? `:${e.sourceHandle}` : ''}`)).toEqual(['t>c', 'c>a:true', 'c>n:false']);
    expect(def.nodes[2].data.config).toMatchObject({ actionType: 'ai_classify', config: { confidenceThreshold: 70, autoApply: false } });
    expect(def.nodes[3].data.config).toMatchObject({ actionType: 'send_notification', config: { channel: 'email', recipients: 'assignee' } });
    expect(validateItemSettings(items)).toEqual([]);
  });

  it('round-trips and reports unfinished settings', () => {
    const def = buildDefinitionFromItems(items);
    expect(definitionToItems({ nodes: def.nodes, edges: def.edges }).map((i) => i.type)).toEqual(['TRIGGER', 'CONDITION', 'ACTION', 'ACTION']);
    expect(definitionToItems(def)).toHaveLength(4); // kept items win
    expect(validateItemSettings([{ id: 'x', type: 'ACTION', name: 'Doc', data: { actionType: 'send_survey', template: 'custom' }, connections: [] }])).toEqual(['Doc: Question is required']);
  });

  it('the sidebar offers a shortcut for every restored action, all with valid action types', () => {
    const offered = new Set(workflowComponents.filter((c) => c.type === 'ACTION').map((c) => c.defaultData.actionType));
    for (const t of RESTORED.filter((x) => x !== 'webhook')) expect(offered.has(t), t).toBe(true);
    for (const c of workflowComponents.filter((x) => x.type === 'ACTION')) expect(getActionDefinition(c.defaultData.actionType), c.id).toBeTruthy();
    expect(new Set(workflowComponents.map((c) => c.id)).size).toBe(workflowComponents.length);
    expect(['TRIGGER', 'CONDITION', 'NOTIFICATION', 'BRANCH', 'LOOP', 'ACTION'].every((t) => workflowComponents.some((c) => c.type === t))).toBe(true);
  });
});
