import { describe, it, expect } from 'vitest';
import {
  ACTION_CATALOG, canonicalActionType, defaultActionConfig, fromEngineConfig, getActionDefinition, readActionConfig,
  summarizeAction, toEngineConfig, validateActionConfig
} from '@/components/workflow/actionCatalog';
import { validateCanvasSettings, validateConditionConfig, validateDelayConfig, validateScheduleConfig, validateTriggerConfig, SUPPORTED_TRIGGER_TYPES } from '@/components/workflow/nodeValidation';
import { buildBasicDefinition, buildWorkflowDefinition, triggerTypeOf } from '@/components/workflow/canvasDefinition';
// the engine the builder talks to: the catalog must only offer actions it can run
import { ACTION_ALIASES, UNSUPPORTED_ACTIONS } from '../../../backend-ex/microservices/workflow-service/workflowActions.js';
import { lintDefinition } from '../../../backend-ex/microservices/workflow-service/workflowExecutionService.js';

const errorsOf = (type: string, cfg: Record<string, any>) => validateActionConfig(type, cfg);

describe('action catalog vs engine', () => {
  it('only offers actions the engine implements (and none it refuses)', () => {
    for (const a of ACTION_CATALOG) {
      expect(ACTION_ALIASES[a.value], `${a.value} is offered but the engine does not know it`).toBeTruthy();
      expect(UNSUPPORTED_ACTIONS[a.value], a.value).toBeUndefined();
    }
  });

  it('builds engine-valid definitions: lintDefinition accepts every catalog action', () => {
    const nodes = [{ id: 't', type: 'trigger' }, ...ACTION_CATALOG.map((a) => ({ id: a.value, type: 'action', data: { config: { actionType: a.value, config: {} } } }))];
    expect(lintDefinition({ nodes })).toEqual([]);
  });

  it('offers every action that existed in the old palettes (nothing is hidden)', () => {
    for (const restored of ['ai_classify', 'ai_suggest', 'custom_script', 'create_channel', 'archive_channel', 'create_document', 'send_survey', 'update_metrics', 'data_transform', 'cmdb_update', 'api_call', 'webhook', 'cmdb_link', 'kb_search', 'update_custom_field', 'send_teams', 'send_slack']) {
      expect(ACTION_CATALOG.some((a) => a.value === restored), restored).toBe(true);
    }
  });

  it('every trigger type offered is one the service fires', () => {
    expect(SUPPORTED_TRIGGER_TYPES.map((t) => t.value).sort()).toEqual(['api_call', 'assignee_changed', 'comment_added', 'customer_tier_changed', 'escalation_due', 'manual', 'priority_changed', 'schedule', 'sla_breach', 'status_changed', 'ticket_closed', 'ticket_created', 'ticket_updated', 'user_assigned', 'webhook']);
    expect(validateTriggerConfig({ triggerType: 'webhook' })).toBeNull();
    expect(validateTriggerConfig({ triggerType: 'api_call' })).toBeNull();
    expect(validateTriggerConfig({ triggerType: 'comment_added' })).toBeNull();
    expect(validateTriggerConfig({ triggerType: 'ticket_deleted' })).toMatch(/not a trigger/);
  });
});

describe('required field validation per action', () => {
  it('flags every missing required setting', () => {
    expect(errorsOf('send_email', {})).toEqual({ to: 'To is required', subject: 'Subject is required', body: 'Body is required' });
    expect(errorsOf('escalate', { raisePriority: false })._form).toMatch(/Choose who to escalate to/);
    expect(errorsOf('escalate', { escalateTo: 'manager' })).toEqual({});
    expect(errorsOf('assign_ticket', { assignmentType: 'specific' }).assignee).toBe('Assignee is required');
    expect(errorsOf('assign_ticket', { assignmentType: 'team' }).team).toBe('Team is required');
    expect(errorsOf('assign_ticket', { assignmentType: 'round_robin' })).toEqual({});
    expect(errorsOf('assign_team', { strategy: 'least_busy' }).team).toBe('Team is required');
    expect(errorsOf('set_sla', { selection: 'named' }).policyName).toBe('Policy name or id is required');
    expect(errorsOf('set_sla', { selection: 'auto' })).toEqual({});
    expect(errorsOf('create_subtask', {}).title).toBe('Title is required');
    expect(errorsOf('cmdb_link', {}).ciName).toBe('Item name or id is required');
    expect(errorsOf('schedule_task', {}).runAt).toBe('Continue at is required');
    expect(errorsOf('wait', { duration: 5, unit: 'minutes' })).toEqual({});
    expect(errorsOf('wait', {}).duration).toBe('Wait for is required');
    expect(errorsOf('kb_search', {})).toEqual({}); // everything optional: defaults to the ticket title
    expect(errorsOf('approval_request', {})).toEqual({}); // empty approvers = tenant admins
  });

  it('checks formats and ranges', () => {
    expect(errorsOf('send_sms', { to: '0176 123', message: 'x' }).to).toMatch(/international/);
    expect(errorsOf('send_sms', { to: '+15551234567', message: 'x' })).toEqual({});
    expect(errorsOf('send_sms', { to: '+15551234567, +15557654321, +15550000001, +15550000002, +15550000003, +15550000004', message: 'x' }).to).toMatch(/At most 5/);
    expect(errorsOf('send_slack', { channel: '#general', message: 'x' }).channel).toMatch(/https/);
    expect(errorsOf('send_slack', { channel: 'http://hooks.slack.com/x', message: 'x' }).channel).toMatch(/https/);
    expect(errorsOf('send_slack', { channel: 'https://hooks.slack.com/x', message: 'x' })).toEqual({});
    expect(errorsOf('send_email', { to: 'a@b', subject: 's', body: 'b' }).to).toMatch(/not valid/);
    expect(errorsOf('send_email', { to: 'assignee, a@b.co', subject: 's', body: 'b' })).toEqual({});
    expect(errorsOf('update_ticket', { field: 'status', value: 'done' }).value).toMatch(/Use open/);
    expect(errorsOf('update_ticket', { field: 'status', value: 'in progress' })).toEqual({});
    expect(errorsOf('update_ticket', { field: 'priority', value: 'urgent' })).toEqual({});
    expect(errorsOf('update_ticket', { field: 'due_date', value: 'tomorrow-ish' }).value).toMatch(/date/);
    expect(errorsOf('update_ticket', { field: 'due_date', value: '+48h' })).toEqual({});
    expect(errorsOf('schedule_task', { runAt: 'whenever' }).runAt).toMatch(/Use a date/);
    expect(errorsOf('schedule_task', { runAt: '+3d' })).toEqual({});
    expect(errorsOf('approval_request', { timeoutHours: 5000 }).timeoutHours).toMatch(/at most 2160/);
    expect(errorsOf('webhook', { method: 'POST', url: 'ftp://x' }).url).toMatch(/http/);
    expect(errorsOf('webhook', { method: 'POST', url: 'https://x.test', headers: '[1]' }).headers).toMatch(/JSON object/);
    expect(errorsOf('webhook', { method: 'POST', url: 'https://x.test', headers: '{oops' }).headers).toMatch(/not valid JSON/);
    expect(errorsOf('create_ticket', { title: 'x', priority: 'asap' }).priority).toMatch(/valid priority/);
    expect(errorsOf('add_tags', { tags: Array.from({ length: 21 }, (_, i) => `t${i}`).join(',') }).tags).toMatch(/At most 20/);
    expect(errorsOf('kb_search', { limit: 50 }).limit).toMatch(/at most 10/);
  });

  it('placeholders pass format checks, hidden fields are not required, unknown actions are rejected', () => {
    expect(errorsOf('send_sms', { to: '{{ticket.custom_fields.phone}}', message: 'x' })).toEqual({});
    expect(errorsOf('send_slack', { channel: '{{vars.hook}}', message: 'x' })).toEqual({});
    expect(errorsOf('assign_ticket', { assignmentType: 'least_busy' })).toEqual({}); // assignee is hidden for strategies
    expect(errorsOf('teleport_ticket', {})._form).toMatch(/not an action the workflow engine can run/);
    expect(errorsOf('', {})._form).toBe('Choose an action type');
  });
});

describe('config round trip', () => {
  it('reads nested and flat node configs, maps old names and writes what the engine reads', () => {
    expect(readActionConfig({ actionType: 'assign_to', config: { assignee: 'a' } })).toMatchObject({ actionType: 'assign_ticket', values: { assignee: 'a' } });
    expect(readActionConfig({ actionType: 'send_email', to: 'a@b.co' }).values).toEqual({ to: 'a@b.co' });
    expect(canonicalActionType('api_call')).toBe('api_call');
    expect(getActionDefinition('delay')?.value).toBe('wait');
    expect(readActionConfig(undefined).actionType).toBe('send_notification');

    // set_sla: the form says selection, the engine wants auto / policyName
    expect(toEngineConfig('set_sla', { selection: 'auto' })).toEqual({ auto: true });
    expect(toEngineConfig('set_sla', { selection: 'named', policyName: 'Gold' })).toEqual({ policyName: 'Gold' });
    expect(fromEngineConfig('set_sla', { auto: true }).selection).toBe('auto');
    expect(fromEngineConfig('set_sla', { policyName: 'Gold' }).selection).toBe('named');
    // booleans survive (raisePriority: false must reach the engine), empty strings do not
    expect(toEngineConfig('escalate', { raisePriority: false, escalateTo: 'manager', reason: '' })).toEqual({ raisePriority: false, escalateTo: 'manager' });
    expect(toEngineConfig('send_notification', { channel: 'email', recipients: 'a@b.co', message: 'x' })).toMatchObject({ notificationType: 'email', channel: 'email' });
    expect(toEngineConfig('assign_ticket', { assignmentType: 'specific', assignee: 'a', team: 'old' })).toEqual({ assignmentType: 'specific', assignee: 'a' });
    expect(defaultActionConfig('escalate')).toEqual({ raisePriority: true, notify: true, level: 'L2', reasonCode: 'sla_breach', notifyAll: true });
    expect(summarizeAction('assign_team', { team: 'Support', strategy: 'round_robin' })).toBe('Support (round robin)');
  });

  it('validateCanvasSettings reports problems per node in plain words', () => {
    const problems = validateCanvasSettings([
      { id: 'a', type: 'action', data: { label: 'Notify', config: { actionType: 'send_email', config: { to: 'a@b.co' } } } },
      { id: 'c', type: 'condition', data: { label: 'Is it urgent', config: { conditionType: 'field_comparison', field: 'priority' } } },
      { id: 'd', type: 'delay', data: { label: 'Wait', config: { duration: 400, unit: 'days' } } },
      { id: 't', type: 'trigger', data: { label: 'Start', config: { triggerType: 'schedule', scheduleType: 'cron', cronExpression: '61 * * *' } } }
    ]);
    expect(problems).toEqual([
      'Notify: Subject is required',
      'Notify: Body is required',
      'Is it urgent: Choose how to compare it',
      'Wait: Waits can be at most one year',
      'Start: A cron expression has 5 fields: minute hour day-of-month month day-of-week'
    ]);
  });
});

describe('condition / delay / schedule settings', () => {
  it('validates every condition type', () => {
    expect(validateConditionConfig({ conditionType: 'simple', condition: '' })).toMatch(/Enter the condition/);
    expect(validateConditionConfig({ conditionType: 'simple', condition: 'ticket.priority == "high"' })).toBeNull();
    expect(validateConditionConfig({ conditionType: 'field_comparison', field: 'status', operator: 'is_empty' })).toBeNull();
    expect(validateConditionConfig({ conditionType: 'field_comparison', field: 'status', operator: 'equals' })).toMatch(/value to compare/);
    expect(validateConditionConfig({ conditionType: 'list_check', field: 'status' })).toMatch(/Add list items/);
    expect(validateConditionConfig({ conditionType: 'api_check', apiUrl: 'ftp://x' })).toMatch(/http/);
    expect(validateConditionConfig({ conditionType: 'data_validation', validationRules: [] })).toMatch(/at least one rule/);
    expect(validateConditionConfig({ conditionType: 'data_validation', validationRules: [{ field: 'title', rule: 'regex' }] })).toMatch(/enter a value/);
    expect(validateConditionConfig({ conditionType: 'data_validation', validationRules: [{ field: 'title', rule: 'min', value: 'x' }] })).toMatch(/must be a number/);
    expect(validateConditionConfig({ conditionType: 'data_validation', validationRules: [{ field: 'title', rule: 'required' }] })).toBeNull();
    expect(validateConditionConfig({ conditionType: 'time_based', timeMode: 'business_hours', businessHoursStart: '17:00', businessHoursEnd: '09:00' })).toMatch(/after opening/);
    expect(validateConditionConfig({ conditionType: 'time_based', timeMode: 'business_hours', businessDays: [] })).toMatch(/at least one business day/);
    expect(validateConditionConfig({ conditionType: 'time_based', timeMode: 'ticket_age' })).toMatch(/how old/);
    expect(validateConditionConfig({ conditionType: 'time_based', timeMode: 'ticket_age', duration: 4 })).toBeNull();
    expect(validateConditionConfig({ conditionType: 'sparkly' })).toMatch(/not a condition/);
  });

  it('validates delays and schedules', () => {
    expect(validateDelayConfig({ duration: 5, unit: 'minutes' })).toBeNull();
    expect(validateDelayConfig({ duration: 'x', unit: 'minutes' })).toMatch(/how long/);
    expect(validateDelayConfig({ duration: 2, unit: 'weeks' })).toBeNull();
    expect(validateDelayConfig({ duration: 53, unit: 'weeks' })).toMatch(/at most one year/);
    expect(validateDelayConfig({ duration: 1, unit: 'fortnights' })).toMatch(/Choose a unit/);
    expect(validateScheduleConfig({ scheduleType: 'interval', intervalMinutes: 15 })).toBeNull();
    expect(validateScheduleConfig({ scheduleType: 'interval', intervalMinutes: 0 })).toMatch(/between 1 and 10080/);
    expect(validateScheduleConfig({ scheduleType: 'daily', dailyTime: '9am' })).toMatch(/HH:MM/);
    expect(validateScheduleConfig({ scheduleType: 'daily', dailyTime: '09:30' })).toBeNull();
    expect(validateScheduleConfig({ scheduleType: 'cron', cronExpression: '0 9 * * 1-5', timezone: 'Europe/Berlin' })).toBeNull();
    expect(validateScheduleConfig({ scheduleType: 'cron', cronExpression: '0 9 * * 1-5', timezone: 'Mars/Phobos' })).toMatch(/Unknown time zone/);
    expect(validateScheduleConfig({ scheduleType: 'cron', cronExpression: '' })).toMatch(/Enter a cron/);
    expect(validateScheduleConfig({ schedule: '0 9 * * 1-5' })).toBeNull(); // older workflows: one free text cron
  });
});

describe('canvas / basic builder definitions', () => {
  it('canvas definition carries the trigger type (the service registers event triggers from it) and drops callbacks', () => {
    const nodes: any[] = [
      { id: 't', type: 'trigger', position: { x: 0, y: 0 }, data: { label: 'T', config: { triggerType: 'status_changed' }, onEdit: () => undefined } },
      { id: 'a', type: 'action', position: { x: 0, y: 100 }, data: { label: 'A', config: { actionType: 'wait', config: { duration: 1, unit: 'days' } }, onDelete: () => undefined } }
    ];
    const def = buildWorkflowDefinition(nodes, [{ id: 'e', source: 't', target: 'a' } as any]);
    expect(def.triggerType).toBe('status_changed');
    expect(JSON.parse(JSON.stringify(def)).nodes[0].data).toEqual({ label: 'T', config: { triggerType: 'status_changed' } });
    expect(def.metadata).toMatchObject({ nodeCount: 2, actionCount: 1 });
    expect(triggerTypeOf([])).toBe('manual');
  });

  it('basic rules become a graph the engine accepts: trigger -> conditions (true) -> actions, real node types', () => {
    const def = buildBasicDefinition({
      triggerType: 'ticket_created',
      conditions: [{ id: 'c1', field: 'priority', operator: 'equals', value: 'high' }, { id: 'c2', field: 'custom_field', customField: 'region', operator: 'contains', value: 'EU' }, { id: 'c3', field: 'subject', operator: 'contains', value: 'vpn' }],
      actions: [{ id: 'a1', type: 'set_status', value: 'in_progress' }, { id: 'a2', type: 'send_email', value: 'ops@example.com' }, { id: 'a3', type: 'assign_to', value: 'agent@example.com' }]
    });
    expect(def.nodes.map((n) => n.type)).toEqual(['trigger', 'condition', 'condition', 'condition', 'action', 'action', 'action']);
    expect(def.nodes.map((n) => n.type)).not.toContain('TRIGGER');
    expect(def.edges.map((e) => `${e.source}>${e.target}${e.sourceHandle ? `:${e.sourceHandle}` : ''}`)).toEqual([
      'trigger-1>c1', 'c1>c2:true', 'c2>c3:true', 'c3>a1:true', 'a1>a2', 'a2>a3'
    ]);
    expect(def.nodes[2].data.config).toMatchObject({ field: 'custom_field.region', operator: 'contains', value: 'EU' });
    expect(def.nodes[3].data.config.field).toBe('title');
    expect(def.nodes[4].data.config).toEqual({ actionType: 'update_ticket', config: { field: 'status', value: 'in_progress' } });
    expect(def.nodes[5].data.config.config).toMatchObject({ to: 'ops@example.com', subject: expect.stringContaining('{{ticket.title}}') });
    expect(def.triggerType).toBe('ticket_created');
    expect(def.metadata.builderType).toBe('basic');
    expect(def.conditions).toHaveLength(3); // kept for re-editing
    // every generated action passes the catalog validation and the engine lint
    for (const n of def.nodes.filter((x) => x.type === 'action')) {
      const { actionType, values } = readActionConfig(n.data.config);
      expect(validateActionConfig(actionType, fromEngineConfig(actionType, values)), n.id).toEqual({});
    }
    expect(lintDefinition(def as any)).toEqual([]);
    // without conditions the trigger links straight to the first action
    expect(buildBasicDefinition({ triggerType: 'manual', actions: [{ type: 'add_tag', value: 'x' }] }).edges.map((e) => `${e.source}>${e.target}`)).toEqual(['trigger-1>action-0']);
  });
});

describe('escalation levels and push / all notification channels', () => {
  it('offers L1-L4 and the five reasons and validates them', () => {
    const def = getActionDefinition('escalate')!;
    expect(def.fields.find((f) => f.key === 'level')!.options!.map((o) => o.value)).toEqual(['L1', 'L2', 'L3', 'L4']);
    expect(def.fields.find((f) => f.key === 'reasonCode')!.options!.map((o) => o.value)).toEqual(['sla_breach', 'customer_request', 'complexity', 'vip_customer', 'priority_change']);
    expect(def.fields.some((f) => f.key === 'notifyAll')).toBe(true);
    expect(validateActionConfig('escalate', { level: 'L3', reasonCode: 'vip_customer', notifyAll: true })).toEqual({});
    expect(validateActionConfig('escalate', { level: 'L7' }).level).toMatch(/valid/i);
    expect(validateActionConfig('escalate', { reasonCode: 'because' }).reasonCode).toMatch(/valid/i);
    // a level counts as a target, so lowering the priority step is fine
    expect(validateActionConfig('escalate', { raisePriority: false, level: 'L2' })._form).toBeUndefined();
    expect(validateActionConfig('escalate', { raisePriority: false })._form).toMatch(/escalation level/);
    expect(summarizeAction('escalate', { level: 'L2' })).toBe('L2 manager');
  });

  it('opens workflows saved by the old builder (reason = code, notes = text)', () => {
    expect(fromEngineConfig('escalate', { level: 'L2', reason: 'sla_breach', notes: 'Due soon' })).toMatchObject({ reasonCode: 'sla_breach', reason: 'Due soon' });
    expect(fromEngineConfig('escalate', { reason: 'Free text', notes: 'More' })).toMatchObject({ reason: 'Free text\nMore' });
  });

  it('offers push and all channels', () => {
    const channel = getActionDefinition('send_notification')!.fields.find((f) => f.key === 'channel')!;
    expect(channel.options!.map((o) => o.value)).toEqual(expect.arrayContaining(['in_app', 'push', 'email', 'all', 'slack', 'teams', 'webhook', 'sms']));
    expect(validateActionConfig('send_notification', { channel: 'push', recipients: 'assignee', message: 'x' })).toEqual({});
    expect(validateActionConfig('send_notification', { channel: 'all', recipients: 'assignee, https://hooks.slack.com/services/a, +15551234567', message: 'x' })).toEqual({});
    expect(toEngineConfig('send_notification', { channel: 'all', recipients: 'a', message: 'x' }).notificationType).toBe('all');
  });
});
