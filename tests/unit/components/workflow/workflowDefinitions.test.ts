import { describe, expect, it } from 'vitest';
import {
  builderOf, chainToDefinition, conditionToConfig, definitionToItems, definitionToPro, itemsToDefinition, proToDefinition, toEngineAction, toEngineTrigger, validateDefinition
} from '@/components/workflow/hub/definitions';
import { simpleItemsToDefinition } from '@/components/workflow/SimpleWorkflowBuilder';
import { detectCycles } from '@/components/workflow/EnhancedWorkflowBuilderFixed';

describe('builder action names', () => {
  it('maps the short names of the older builders to engine actions', () => {
    expect(toEngineAction('update_status', { value: 'resolved' })).toMatchObject({ actionType: 'update_ticket', config: { field: 'status', value: 'resolved' } });
    expect(toEngineAction('change_priority', { value: 'high' })).toMatchObject({ actionType: 'update_ticket', config: { field: 'priority', value: 'high' } });
    expect(toEngineAction('assign_user', { value: 'a@b.co' })).toMatchObject({ actionType: 'assign_ticket', config: { assignmentType: 'specific', assignee: 'a@b.co' } });
    expect(toEngineAction('close_ticket').config).toEqual({ field: 'status', value: 'closed' });
    expect(toEngineAction('run_script', { value: 'return 1' })).toMatchObject({ actionType: 'custom_script', config: { script: 'return 1' } });
    expect(toEngineAction('webhook_call', { value: 'https://x.test' })).toMatchObject({ actionType: 'webhook', config: { url: 'https://x.test', method: 'POST' } });
    expect(toEngineAction('wait_for_approval', { value: 'a@b.co' }).actionType).toBe('approval_request');
    expect(toEngineAction('ai_classify', { categories: 'a,b' })).toMatchObject({ actionType: 'ai_classify', config: { categories: 'a,b' } });
  });

  it('turns time_based and ticket_resolved triggers into ones the engine fires', () => {
    expect(toEngineTrigger('time_based').config).toMatchObject({ triggerType: 'schedule', scheduleType: 'interval' });
    const resolved = toEngineTrigger('ticket_resolved');
    expect(resolved.config.triggerType).toBe('status_changed');
    expect(resolved.guard).toEqual({ field: 'status', value: 'resolved' });
    expect(toEngineTrigger('ticket_assigned').config.triggerType).toBe('user_assigned');
    expect(toEngineTrigger('webhook').config.triggerType).toBe('webhook');
  });

  it('maps unified-only condition fields', () => {
    expect(conditionToConfig({ field: 'api_data', operator: 'equals', value: 'https://x.test/ok', customField: 'ok' })).toMatchObject({ conditionType: 'api_check', apiUrl: 'https://x.test/ok', apiResponseField: 'ok' });
    expect(conditionToConfig({ field: 'workflow_state', operator: 'equals', value: 'x', customField: 'ai_classify.category' }).field).toBe('vars.ai_classify.category');
    expect(conditionToConfig({ field: 'assignee', operator: 'gte', value: '1' })).toMatchObject({ field: 'assigned_to', operator: 'greater_or_equal' });
  });
});

describe('chainToDefinition', () => {
  it('builds trigger -> conditions (true branch) -> steps', () => {
    const def = chainToDefinition({
      triggerType: 'ticket_resolved',
      conditions: [{ field: 'priority', operator: 'equals', value: 'high' }],
      steps: [{ actionType: 'add_comment', config: { value: 'hi' } }, { kind: 'delay', config: { duration: 5, unit: 'minutes' } }],
      builder: 'unified'
    });
    expect(def.nodes.map((n: any) => n.type)).toEqual(['trigger', 'condition', 'condition', 'action', 'delay']);
    expect(def.edges.filter((e: any) => e.sourceHandle === 'true')).toHaveLength(2);
    expect(def.triggerType).toBe('status_changed');
    expect(builderOf(def)).toBe('unified');
    expect(validateDefinition(def)).toEqual([]);
  });
});

describe('legacy items', () => {
  const items = [
    { id: 't', type: 'TRIGGER', name: 'Trigger', position: { x: 0, y: 0 }, data: { triggerType: 'ticket_resolved' }, connections: ['c'] },
    { id: 'c', type: 'CONDITION', name: 'Priority', position: { x: 0, y: 0 }, data: { field: 'priority', operator: 'equals', value: 'high' }, connections: ['a', 'n'] },
    { id: 'a', type: 'ACTION', name: 'Assign', position: { x: 0, y: 0 }, data: { actionType: 'assign', value: 'agent@example.com' }, connections: [] },
    { id: 'n', type: 'NOTIFICATION', name: 'Tell', position: { x: 0, y: 0 }, data: { method: 'in_app', recipients: 'assignee', message: 'Hello' }, connections: [] }
  ];

  it('converts to an engine graph with yes/no handles and a resolved guard', () => {
    const def = itemsToDefinition(items);
    expect(def.nodes.find((n: any) => n.id === 'a').data.config.actionType).toBe('assign_ticket');
    expect(def.nodes.some((n: any) => n.id === 't-guard')).toBe(true);
    const fromCondition = def.edges.filter((e: any) => e.source === 'c');
    expect(fromCondition.map((e: any) => e.sourceHandle)).toEqual(['true', 'false']);
    expect(validateDefinition(def)).toEqual([]);
  });

  it('round-trips through the stored builder state', () => {
    const def = itemsToDefinition(items, 'enhanced');
    expect(definitionToItems(def)).toEqual(items);
    expect(builderOf(def)).toBe('enhanced');
  });

  it('derives items from a plain graph', () => {
    const def = itemsToDefinition(items);
    delete (def as any).builderState;
    const derived = definitionToItems(def);
    expect(derived.find((i) => i.id === 'c')!.connections).toEqual(['a', 'n']);
    expect(derived.find((i) => i.id === 'a')!.data.actionType).toBe('assign_ticket');
  });

  it('maps the old branch and loop items to parallel and loop nodes', () => {
    const def = itemsToDefinition([
      { id: 't', type: 'TRIGGER', name: 'T', position: { x: 0, y: 0 }, data: { triggerType: 'manual' }, connections: ['b'] },
      { id: 'b', type: 'BRANCH', name: 'Split', position: { x: 0, y: 0 }, data: { paths: 2 }, connections: ['l'] },
      { id: 'l', type: 'LOOP', name: 'Repeat', position: { x: 0, y: 0 }, data: { condition: 'counter < 3', maxIterations: 3 }, connections: ['x'] },
      { id: 'x', type: 'ACTION', name: 'Note', position: { x: 0, y: 0 }, data: { actionType: 'add_comment', comment: 'x' }, connections: [] }
    ]);
    expect(def.nodes.map((n: any) => n.type)).toEqual(['trigger', 'parallel', 'loop', 'action']);
    expect(def.edges.find((e: any) => e.source === 'l').sourceHandle).toBe('loop-body');
  });
});

describe('professional canvas', () => {
  it('round-trips nodes, ports and sizes', () => {
    const nodes = [
      { id: 't', type: 'trigger', name: 'Start', position: { x: 1, y: 2 }, size: { width: 210, height: 90 }, data: { config: { triggerType: 'ticket_created' } } },
      { id: 'c', type: 'condition', name: 'If', position: { x: 3, y: 4 }, size: { width: 200, height: 100 }, data: { config: { conditionType: 'field_comparison', field: 'priority', operator: 'equals', value: 'high' } } },
      { id: 'a', type: 'action', name: 'Note', position: { x: 5, y: 6 }, size: { width: 200, height: 100 }, data: { config: { actionType: 'add_comment', config: { commentType: 'internal', comment: 'hi' } } } }
    ];
    const connections = [
      { id: 'k1', from: 't', to: 'c', fromPort: 'output', toPort: 'input' },
      { id: 'k2', from: 'c', to: 'a', fromPort: 'true', toPort: 'input' }
    ];
    const def = proToDefinition(nodes, connections);
    expect(def.edges[1].sourceHandle).toBe('true');
    expect(validateDefinition(def)).toEqual([]);
    const back = definitionToPro(def);
    expect(back.nodes[0].size).toEqual({ width: 210, height: 90 });
    expect(back.connections).toEqual(connections);
  });
});

describe('validateDefinition', () => {
  it('explains what is missing', () => {
    expect(validateDefinition({ nodes: [], edges: [] })).toEqual(['Add at least a trigger and one step']);
    const noTrigger = validateDefinition({ nodes: [{ id: 'a', type: 'action', data: { config: { actionType: 'add_comment', config: { comment: 'x' } } } }], edges: [] });
    expect(noTrigger[0]).toMatch(/trigger/);
  });

  it('flags unconnected steps and bad settings', () => {
    const def = chainToDefinition({ triggerType: 'ticket_created', steps: [{ actionType: 'add_comment', config: { comment: '' } }], builder: 'unified' });
    expect(validateDefinition(def).join(' ')).toMatch(/Comment is required/);
    def.edges = [];
    expect(validateDefinition(def).join(' ')).toMatch(/Connect/);
  });
});

describe('simple list builder', () => {
  it('turns ordered items into a runnable chain', () => {
    const def = simpleItemsToDefinition([
      { id: 'c', type: 'condition', name: 'Condition', field: 'priority', operator: 'equals', value: 'high' },
      { id: 'a', type: 'action', name: 'Action', actionType: 'close_ticket' },
      { id: 'n', type: 'notification', name: 'Notification', notificationType: 'in_app', recipient: 'assignee', template: 'done' },
      { id: 'e', type: 'escalation', name: 'Escalation', escalateTo: 'manager', reason: 'late' },
      { id: 'p', type: 'action', name: 'Approval', actionType: 'approval_request', value: '' }
    ], 'time_based', { scheduleMinutes: 15 });
    expect(def.triggerType).toBe('schedule');
    expect(def.nodes[0].data.config.intervalMinutes).toBe(15);
    expect(def.nodes.map((n: any) => n.type)).toEqual(['trigger', 'condition', 'action', 'action', 'action', 'action']);
    expect(validateDefinition(def)).toEqual([]);
  });
});

describe('cycle detection (restored from the Enhanced builder)', () => {
  it('finds circular connections', () => {
    expect(detectCycles([{ id: 'a', connections: ['b'] }, { id: 'b', connections: ['a'] }])).toBe(true);
    expect(detectCycles([{ id: 'a', connections: ['b'] }, { id: 'b', connections: [] }])).toBe(false);
  });
});
