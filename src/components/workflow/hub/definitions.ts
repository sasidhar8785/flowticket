/**
 * Converters between the models of the different workflow builders and the node/edge graph the workflow
 * service stores and its engine runs (backend-ex/microservices/workflow-service/workflowRunner.js).
 *
 *  - legacy drag-and-drop items (Simple / Enhanced builders, WorkflowCanvas): `itemsToDefinition`
 *  - professional canvas nodes + connections: `proToDefinition` / `definitionToPro`
 *  - unified / step builders (trigger, conditions, ordered actions): `chainToDefinition`
 *
 * Every converter keeps the builder's own model next to the graph (`definition.builderState`) so the same builder
 * can re-open the workflow exactly as it was drawn; the graph is what actually runs.
 */

import { canonicalActionType, getActionDefinition, toEngineConfig, fromEngineConfig, readActionConfig, validateActionConfig } from '../actionCatalog';
import { SUPPORTED_TRIGGER_TYPES, validateCanvasSettings } from '../nodeValidation';

export interface GraphNode { id: string; type: string; position: { x: number; y: number }; data: { label?: string; config?: Record<string, any> } }
export interface GraphEdge { id: string; source: string; target: string; sourceHandle?: string; targetHandle?: string }
export interface WorkflowGraph { nodes: GraphNode[]; edges: GraphEdge[] }

export type BuilderKind = 'basic' | 'steps' | 'unified' | 'classic' | 'enhanced' | 'enterprise-canvas' | 'professional' | 'board' | 'template';

export interface WorkflowItemLike {
  id: string;
  type: string;
  name: string;
  position: { x: number; y: number };
  data: Record<string, any>;
  connections: string[];
}

const TICKET_FIELD: Record<string, string> = {
  priority: 'priority', status: 'status', category: 'category', assignee: 'assigned_to', requester: 'created_by', tags: 'tags', subject: 'title', title: 'title'
};

const OPERATOR_ALIASES: Record<string, string> = { greater_equal: 'greater_or_equal', less_equal: 'less_or_equal', greater_than_or_equal: 'greater_or_equal', less_than_or_equal: 'less_or_equal', gte: 'greater_or_equal', lte: 'less_or_equal', in: 'in_list', not_in: 'not_in_list' };

/** Field names used by builder dropdowns -> the ticket column / path the engine resolves. */
export function engineField(field: string | undefined, customField?: string): string {
  if (!field) return '';
  if (field === 'custom_field') return `custom_field.${customField || ''}`;
  return TICKET_FIELD[field] || field;
}

const isBlank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

// ---------------------------------------------------------------------------------------------------- actions

export interface EngineAction { actionType: string; config: Record<string, any>; label: string }

const FOLLOW_UP_DEFAULT = '+1d';

/**
 * Builder action names (any builder, any age) -> catalog action + settings. Catalog action names pass through with
 * their settings; the older short names are translated to what the engine reads.
 */
export function toEngineAction(type: string | undefined, raw: Record<string, any> = {}): EngineAction {
  const value = raw.value ?? raw.target ?? '';
  const { actionType: _a, type: _t, value: _v, target: _tg, id: _id, advanced: _adv, name: _n, ...rest } = raw;
  const t = String(type || '').trim();
  switch (t) {
    case 'update_status': case 'set_status': return { actionType: 'update_ticket', config: { field: 'status', value }, label: 'Set status' };
    case 'change_priority': case 'set_priority': return { actionType: 'update_ticket', config: { field: 'priority', value }, label: 'Set priority' };
    case 'assign_user': case 'assign': case 'assign_to': return { actionType: 'assign_ticket', config: { assignmentType: 'specific', assignee: value }, label: 'Assign ticket' };
    case 'assign_team': return { actionType: 'assign_team', config: { strategy: 'least_busy', ...rest, team: raw.team ?? value }, label: 'Assign to team' };
    case 'remove_tag': return { actionType: 'remove_tags', config: { tags: value }, label: 'Remove tag' };
    case 'set_due_date': return { actionType: 'update_ticket', config: { field: 'due_date', value }, label: 'Set due date' };
    case 'close_ticket': return { actionType: 'update_ticket', config: { field: 'status', value: 'closed' }, label: 'Close ticket' };
    case 'reopen_ticket': return { actionType: 'update_ticket', config: { field: 'status', value: 'open' }, label: 'Reopen ticket' };
    case 'add_tag': return { actionType: 'add_tags', config: { tags: value }, label: 'Add tag' };
    case 'send_email': {
      const config = { subject: 'Workflow update: {{ticket.title}}', body: 'Ticket {{ticket.id}} "{{ticket.title}}" ({{ticket.status}}, {{ticket.priority}}) was handled by an automation rule.', ...rest, to: raw.to ?? value };
      return { actionType: 'send_email', config, label: 'Send email' };
    }
    case 'add_comment': return { actionType: 'add_comment', config: { commentType: 'internal', ...rest, comment: raw.comment ?? value }, label: 'Add comment' };
    case 'escalate': return { actionType: 'escalate', config: { raisePriority: true, notify: true, ...rest, ...(value && !rest.escalateTo ? { escalateTo: value } : {}) }, label: 'Escalate ticket' };
    case 'schedule_followup':
      return { actionType: 'create_subtask', config: { title: 'Follow up: {{ticket.title}}', dueDate: String(value || FOLLOW_UP_DEFAULT), assignee: 'inherit', ...rest }, label: 'Schedule follow-up' };
    case 'update_custom_field': return { actionType: 'update_custom_field', config: { ...rest, customFieldKey: raw.customFieldKey ?? raw.target, value: raw.value }, label: 'Update custom field' };
    case 'create_subtask': return { actionType: 'create_subtask', config: { ...rest, title: raw.title ?? value }, label: 'Create sub-task' };
    case 'webhook_call': return { actionType: 'webhook', config: { method: 'POST', ...rest, url: raw.url ?? value }, label: 'Call a webhook' };
    case 'run_script': return { actionType: 'custom_script', config: { ...rest, script: raw.script ?? value }, label: 'Run script' };
    case 'wait_for_approval': return { actionType: 'approval_request', config: { onReject: 'stop', ...rest, ...(value && !rest.approvers ? { approvers: value } : {}) }, label: 'Request approval' };
    default: {
      const canonical = canonicalActionType(t) || t;
      const label = getActionDefinition(canonical)?.label || canonical || 'Action';
      return { actionType: canonical, config: { ...rest, ...(isBlank(value) ? {} : { value }) }, label };
    }
  }
}

function actionNode(id: string, position: { x: number; y: number }, action: EngineAction, label?: string): GraphNode {
  const cfg = toEngineConfig(action.actionType, fromEngineConfig(action.actionType, action.config));
  return { id, type: 'action', position, data: { label: label || action.label, config: { actionType: action.actionType, config: cfg } } };
}

// ---------------------------------------------------------------------------------------------------- triggers

/** Older trigger names -> the triggers the engine fires, with the extra check that keeps their meaning. */
export function toEngineTrigger(triggerType: string | undefined, raw: Record<string, any> = {}): { config: Record<string, any>; guard?: { field: string; value: string } } {
  const t = String(triggerType || 'ticket_created').replace(/-/g, '_');
  if (t === 'ticket_assigned') return { config: { ...raw, triggerType: 'user_assigned' } };
  if (t === 'ticket_resolved') return { config: { ...raw, triggerType: 'status_changed' }, guard: { field: 'status', value: 'resolved' } };
  if (t === 'time_based') return { config: { ...raw, triggerType: 'schedule', scheduleType: raw.scheduleType || 'interval', intervalMinutes: raw.intervalMinutes || 60 } };
  return { config: { ...raw, triggerType: t } };
}

export const isKnownTrigger = (t: string) => SUPPORTED_TRIGGER_TYPES.some((x) => x.value === t) || ['webhook', 'api_call'].includes(t);

// ---------------------------------------------------------------------------------------------------- linear chain (unified, steps, basic)

export interface ChainCondition { id?: string; field: string; operator: string; value?: string; customField?: string }

/** Builder condition (any field the builders offer) -> condition node settings. */
export function conditionToConfig(c: ChainCondition): Record<string, any> {
  if (c.field === 'api_data') {
    return { conditionType: 'api_check', apiUrl: c.value ?? '', apiMethod: 'GET', apiResponseField: c.customField || 'result', trueLabel: 'Yes', falseLabel: 'No' };
  }
  const field = c.field === 'workflow_state' ? `vars.${c.customField || ''}`
    : c.field === 'sla_deadline' ? 'sla_due_at'
    : c.field === 'last_update' ? 'updated_at'
    : engineField(c.field, c.customField);
  return { conditionType: 'field_comparison', trueLabel: 'Yes', falseLabel: 'No', field, operator: OPERATOR_ALIASES[c.operator] || c.operator || 'equals', value: c.value ?? '' };
}
export interface ChainStep { id?: string; kind?: 'action' | 'delay' | 'condition'; actionType?: string; config?: Record<string, any>; label?: string }

/**
 * trigger -> condition 1 -(true)-> condition 2 -(true)-> ... -> step 1 -> step 2 -> ...
 * Conditions are ANDed (a failed one ends the run).
 */
export function chainToDefinition(input: {
  triggerType?: string;
  triggerConfig?: Record<string, any>;
  conditions?: ChainCondition[];
  steps: ChainStep[];
  builder: BuilderKind;
  state?: Record<string, any>;
}): Record<string, any> {
  const { config: triggerConfig, guard } = toEngineTrigger(input.triggerType, input.triggerConfig);
  const nodes: GraphNode[] = [{ id: 'trigger-1', type: 'trigger', position: { x: 80, y: 80 }, data: { label: 'Trigger', config: triggerConfig } }];
  const edges: GraphEdge[] = [];
  let previous = 'trigger-1';
  let handle: string | undefined;
  let y = 80;
  const link = (id: string) => {
    edges.push({ id: `e-${previous}-${id}`, source: previous, target: id, ...(handle ? { sourceHandle: handle } : {}) });
    previous = id;
    handle = undefined;
  };
  const addCondition = (id: string, label: string, config: Record<string, any>) => {
    y += 110;
    nodes.push({ id, type: 'condition', position: { x: 80, y }, data: { label, config: { conditionType: 'field_comparison', trueLabel: 'Yes', falseLabel: 'No', ...config } } });
    link(id);
    handle = 'true';
  };

  if (guard) addCondition('condition-guard', `Only when ${guard.field} is ${guard.value}`, { field: guard.field, operator: 'equals', value: guard.value });
  (input.conditions || []).forEach((c, i) => {
    addCondition(c.id || `condition-${i + 1}`, `Condition ${i + 1}`, conditionToConfig(c));
  });
  input.steps.forEach((s, i) => {
    const id = s.id || `step-${i + 1}`;
    y += 110;
    if (s.kind === 'delay') {
      nodes.push({ id, type: 'delay', position: { x: 80, y }, data: { label: s.label || 'Wait', config: { duration: s.config?.duration ?? 5, unit: s.config?.unit || 'minutes' } } });
    } else if (s.kind === 'condition') {
      nodes.push({ id, type: 'condition', position: { x: 80, y }, data: { label: s.label || 'Condition', config: { conditionType: 'field_comparison', ...s.config, operator: OPERATOR_ALIASES[s.config?.operator] || s.config?.operator || 'equals' } } });
    } else {
      const action = toEngineAction(s.actionType, s.config || {});
      nodes.push(actionNode(id, { x: 80, y }, action, s.label));
    }
    link(id);
    if (s.kind === 'condition') handle = 'true';
  });

  return {
    triggerType: triggerConfig.triggerType,
    nodes,
    edges,
    version: '1.0.0',
    metadata: { builderType: input.builder, workflowType: input.builder, nodeCount: nodes.length, edgeCount: edges.length },
    builderState: { builder: input.builder, ...(input.state || {}) }
  };
}

// ---------------------------------------------------------------------------------------------------- legacy drag-and-drop items

const NOTIFICATION_CHANNEL: Record<string, string> = { email: 'email', slack: 'slack', webhook: 'webhook', in_app: 'in_app', teams: 'teams', sms: 'sms', push: 'push', all: 'all' };

/** WorkflowCanvas items (TRIGGER / CONDITION / ACTION / NOTIFICATION / BRANCH / LOOP) -> engine graph. */
export function itemsToDefinition(items: WorkflowItemLike[], builder: BuilderKind = 'classic', extra: Record<string, any> = {}): Record<string, any> {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const idOf = new Map<string, string>(); // item id -> id of the node the item's INCOMING edges should enter
  const outOf = new Map<string, string>(); // item id -> id of the node its outgoing edges leave from
  const handleFor = new Map<string, string>(); // item id -> source handle of its outgoing edges (guarded triggers)
  let edgeN = 0;
  const pushEdge = (source: string, target: string, sourceHandle?: string) => {
    edges.push({ id: `e-${++edgeN}`, source, target, ...(sourceHandle ? { sourceHandle } : {}) });
  };

  for (const item of items) {
    const pos = item.position || { x: 0, y: 0 };
    const d = item.data || {};
    switch (String(item.type).toUpperCase()) {
      case 'TRIGGER': {
        const { config, guard } = toEngineTrigger(d.triggerType || d.trigger, Object.fromEntries(Object.entries(d).filter(([k]) => !['triggerType', 'trigger', 'event'].includes(k))));
        nodes.push({ id: item.id, type: 'trigger', position: pos, data: { label: item.name, config } });
        idOf.set(item.id, item.id);
        if (guard) {
          const gid = `${item.id}-guard`;
          nodes.push({ id: gid, type: 'condition', position: { x: pos.x + 40, y: pos.y + 90 }, data: { label: `Only when ${guard.field} is ${guard.value}`, config: { conditionType: 'field_comparison', field: guard.field, operator: 'equals', value: guard.value } } });
          pushEdge(item.id, gid);
          outOf.set(item.id, gid);
          handleFor.set(item.id, 'true');
        } else outOf.set(item.id, item.id);
        break;
      }
      case 'CONDITION':
        nodes.push({ id: item.id, type: 'condition', position: pos, data: { label: item.name, config: { conditionType: 'field_comparison', trueLabel: 'Yes', falseLabel: 'No', field: engineField(d.field, d.customField), operator: OPERATOR_ALIASES[d.operator] || d.operator || 'equals', value: d.value ?? '' } } });
        idOf.set(item.id, item.id); outOf.set(item.id, item.id);
        break;
      case 'ACTION': {
        const kind = String(d.actionType || '');
        if (kind === 'delay') {
          nodes.push({ id: item.id, type: 'delay', position: pos, data: { label: item.name, config: { duration: Number.parseFloat(String(d.value)) || d.duration || 5, unit: d.unit || (/[hdms]$/.test(String(d.value)) ? ({ h: 'hours', d: 'days', m: 'minutes', s: 'seconds' } as Record<string, string>)[String(d.value).slice(-1)] : 'minutes') } } });
        } else {
          nodes.push(actionNode(item.id, pos, toEngineAction(kind || 'update_status', d), item.name));
        }
        idOf.set(item.id, item.id); outOf.set(item.id, item.id);
        break;
      }
      case 'NOTIFICATION': {
        const channel = NOTIFICATION_CHANNEL[String(d.method || 'email')] || 'email';
        const action: EngineAction = { actionType: 'send_notification', label: 'Send notification', config: { channel, recipients: d.recipients || '', title: d.title || undefined, message: d.message || '' } };
        nodes.push(actionNode(item.id, pos, action, item.name));
        idOf.set(item.id, item.id); outOf.set(item.id, item.id);
        break;
      }
      case 'BRANCH':
        nodes.push({ id: item.id, type: 'parallel', position: pos, data: { label: item.name, config: { waitForAll: true, branches: d.paths || d.branches || 2 } } });
        idOf.set(item.id, item.id); outOf.set(item.id, item.id);
        break;
      case 'LOOP':
        nodes.push({ id: item.id, type: 'loop', position: pos, data: { label: item.name, config: { loopType: 'while', condition: d.condition || '', maxIterations: Number(d.maxIterations) || 10 } } });
        idOf.set(item.id, item.id); outOf.set(item.id, item.id);
        break;
      case 'END':
        nodes.push({ id: item.id, type: 'end', position: pos, data: { label: item.name, config: {} } });
        idOf.set(item.id, item.id); outOf.set(item.id, item.id);
        break;
      default:
        nodes.push({ id: item.id, type: String(item.type).toLowerCase(), position: pos, data: { label: item.name, config: { ...d } } });
        idOf.set(item.id, item.id); outOf.set(item.id, item.id);
    }
  }

  for (const item of items) {
    const type = String(item.type).toUpperCase();
    (item.connections || []).forEach((target, i) => {
      const from = outOf.get(item.id);
      const to = idOf.get(target);
      if (!from || !to) return;
      let handle = handleFor.get(item.id);
      if (type === 'CONDITION') handle = i === 0 ? 'true' : i === 1 ? 'false' : undefined;
      if (type === 'LOOP' && i === 0) handle = 'loop-body';
      pushEdge(from, to, handle);
    });
  }

  const trigger = nodes.find((n) => n.type === 'trigger');
  return {
    triggerType: trigger?.data.config?.triggerType || 'manual',
    nodes,
    edges,
    version: '1.0.0',
    metadata: { builderType: builder, workflowType: builder, nodeCount: nodes.length, edgeCount: edges.length },
    builderState: { builder, items, ...extra }
  };
}

/** Items back from a stored definition: the builder's own state when present, else derived from the graph. */
export function definitionToItems(definition: any): WorkflowItemLike[] {
  if (Array.isArray(definition?.builderState?.items)) return definition.builderState.items;
  if (Array.isArray(definition?.items)) return definition.items;
  const nodes: GraphNode[] = Array.isArray(definition?.nodes) ? definition.nodes : [];
  const edges: GraphEdge[] = Array.isArray(definition?.edges) ? definition.edges : [];
  return nodes.map((n) => {
    const cfg = n.data?.config || {};
    const out = edges.filter((e) => e.source === n.id);
    // true branch first so the condition keeps its yes/no order
    out.sort((a, b) => Number(b.sourceHandle === 'true') - Number(a.sourceHandle === 'true'));
    const connections = out.map((e) => e.target);
    const position = n.position || { x: 0, y: 0 };
    switch (n.type) {
      case 'trigger': return { id: n.id, type: 'TRIGGER', name: n.data?.label || 'Trigger', position, data: { triggerType: cfg.triggerType || 'ticket_created' }, connections };
      case 'condition': return { id: n.id, type: 'CONDITION', name: n.data?.label || 'Condition', position, data: { field: cfg.field, operator: cfg.operator, value: cfg.value }, connections };
      case 'parallel': return { id: n.id, type: 'BRANCH', name: n.data?.label || 'Branch', position, data: { name: n.data?.label, paths: cfg.branches || 2 }, connections };
      case 'loop': return { id: n.id, type: 'LOOP', name: n.data?.label || 'Loop', position, data: { condition: cfg.condition, maxIterations: cfg.maxIterations }, connections };
      case 'delay': return { id: n.id, type: 'ACTION', name: n.data?.label || 'Wait', position, data: { actionType: 'delay', value: `${cfg.duration ?? 5}` }, connections };
      default: {
        const { actionType, values } = readActionConfig(cfg);
        return { id: n.id, type: 'ACTION', name: n.data?.label || getActionDefinition(actionType)?.label || 'Action', position, data: { actionType, ...values }, connections };
      }
    }
  });
}

// ---------------------------------------------------------------------------------------------------- professional canvas

export interface ProNodeLike { id: string; type: string; name: string; position: { x: number; y: number }; size: { width: number; height: number }; data: Record<string, any> }
export interface ProConnectionLike { id: string; from: string; to: string; fromPort: string; toPort: string }

/** The professional canvas keeps engine settings in node.data.config (and the action type in data.config.actionType). */
export function proToDefinition(nodes: ProNodeLike[], connections: ProConnectionLike[]): Record<string, any> {
  const gnodes: GraphNode[] = nodes.map((n) => ({
    id: n.id,
    type: n.type,
    position: n.position,
    data: { label: n.name, config: n.type === 'trigger' ? { triggerType: 'ticket_created', ...(n.data?.config || {}) } : { ...(n.data?.config || {}) } }
  }));
  const gedges: GraphEdge[] = connections.map((c) => ({
    id: c.id, source: c.from, target: c.to,
    ...(c.fromPort === 'true' || c.fromPort === 'false' ? { sourceHandle: c.fromPort } : {})
  }));
  const trigger = gnodes.find((n) => n.type === 'trigger');
  return {
    triggerType: trigger?.data.config?.triggerType || 'manual',
    nodes: gnodes,
    edges: gedges,
    version: '1.0.0',
    metadata: { builderType: 'professional', workflowType: 'professional', nodeCount: gnodes.length, edgeCount: gedges.length },
    builderState: { builder: 'professional', size: Object.fromEntries(nodes.map((n) => [n.id, n.size])) }
  };
}

export function definitionToPro(definition: any): { nodes: ProNodeLike[]; connections: ProConnectionLike[] } {
  const gnodes: GraphNode[] = Array.isArray(definition?.nodes) ? definition.nodes : [];
  const gedges: GraphEdge[] = Array.isArray(definition?.edges) ? definition.edges : [];
  const sizes = definition?.builderState?.size || {};
  const nodes: ProNodeLike[] = gnodes.map((n, i) => ({
    id: n.id,
    type: ['trigger', 'condition', 'action', 'end'].includes(n.type) ? n.type : n.type === 'delay' ? 'action' : 'action',
    name: n.data?.label || n.type,
    position: n.position || { x: 100 + i * 220, y: 120 },
    size: sizes[n.id] || { width: 200, height: 100 },
    data: n.type === 'delay'
      ? { config: { actionType: 'wait', config: { duration: n.data?.config?.duration ?? 5, unit: n.data?.config?.unit || 'minutes' } } }
      : { config: n.data?.config || {} }
  }));
  const connections: ProConnectionLike[] = gedges.map((e) => ({
    id: e.id, from: e.source, to: e.target, fromPort: e.sourceHandle === 'true' || e.sourceHandle === 'false' ? e.sourceHandle : 'output', toPort: 'input'
  }));
  return { nodes, connections };
}

// ---------------------------------------------------------------------------------------------------- generic checks

/**
 * Structural + settings problems of a definition, as readable sentences (empty = good to save).
 * Used by every builder before it saves, so what is stored can always run.
 */
export function validateDefinition(definition: { nodes?: any[]; edges?: any[] } | null | undefined): string[] {
  const nodes = definition?.nodes || [];
  const edges = definition?.edges || [];
  const problems: string[] = [];
  if (nodes.length === 0) return ['Add at least a trigger and one step'];
  const triggers = nodes.filter((n) => n.type === 'trigger');
  if (triggers.length === 0) problems.push('Add a trigger so the workflow knows when to start');
  if (triggers.length > 1) problems.push('A workflow can have only one trigger');
  if (nodes.length > 1) {
    const connected = new Set<string>();
    for (const e of edges) { connected.add(e.source); connected.add(e.target); }
    const loose = nodes.filter((n) => !connected.has(n.id));
    if (loose.length) problems.push(`Connect ${loose.map((n) => n.data?.label || n.id).slice(0, 3).join(', ')}${loose.length > 3 ? ' and others' : ''} to the flow`);
  }
  if (!nodes.some((n) => n.type === 'action' || n.type === 'webhook' || n.type === 'delay' || n.type === 'loop' || n.type === 'parallel')) problems.push('Add at least one step after the trigger');
  // actions the engine runs that the catalog form does not describe (checked by the engine itself)
  const checkable = nodes.filter((n) => !(n.type === 'action' && ENGINE_ONLY_ACTIONS.includes(readActionConfig(n.data?.config).actionType)));
  problems.push(...validateCanvasSettings(checkable));
  return problems;
}

const ENGINE_ONLY_ACTIONS = ['remove_tags'];

/** Validation of one action node config; exposed for builders that edit actions inline. */
export function actionErrors(actionType: string, config: Record<string, any>): Record<string, string> {
  return validateActionConfig(actionType, fromEngineConfig(actionType, config));
}

/** Which builder a stored workflow was made with (falls back to the visual canvas for plain graphs). */
export function builderOf(definition: any): BuilderKind {
  const b = definition?.builderState?.builder || definition?.metadata?.builderType;
  const known: BuilderKind[] = ['basic', 'steps', 'unified', 'classic', 'enhanced', 'enterprise-canvas', 'professional', 'board', 'template'];
  return known.includes(b) ? b : 'enterprise-canvas';
}

// ---------------------------------------------------------------------------------------------------- graph -> chain

const FIELD_TO_BUILDER: Record<string, string> = { assigned_to: 'assignee', created_by: 'requester', title: 'subject', sla_due_at: 'sla_deadline', updated_at: 'last_update' };

/**
 * A stored graph shaped like trigger -> conditions (true branch) -> actions in a row, back as the lists the linear
 * builders edit. Returns null when the graph branches, has a condition after an action or uses a node type the
 * linear builders cannot show; the caller then opens it in the visual canvas instead.
 */
export function graphToChain(definition: any): { triggerType: string; triggerConfig: Record<string, any>; conditions: ChainCondition[]; steps: Array<{ id: string; kind: 'action'; actionType: string; config: Record<string, any> }> } | null {
  const nodes: GraphNode[] = Array.isArray(definition?.nodes) ? definition.nodes : [];
  const edges: GraphEdge[] = Array.isArray(definition?.edges) ? definition.edges : [];
  const trigger = nodes.find((n) => n.type === 'trigger');
  if (!trigger || nodes.filter((n) => n.type === 'trigger').length !== 1) return null;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const conditions: ChainCondition[] = [];
  const steps: Array<{ id: string; kind: 'action'; actionType: string; config: Record<string, any> }> = [];
  const seen = new Set<string>([trigger.id]);
  let current = trigger;
  for (;;) {
    const out = edges.filter((e) => e.source === current.id);
    if (out.length === 0) break;
    if (out.length > 1) return null;
    const edge = out[0];
    if (current.type === 'condition' && edge.sourceHandle !== 'true') return null;
    if (current.type !== 'condition' && edge.sourceHandle) return null;
    const next = byId.get(edge.target);
    if (!next || seen.has(next.id)) return null;
    seen.add(next.id);
    const cfg = next.data?.config || {};
    if (next.type === 'condition') {
      if (steps.length > 0) return null;
      if (cfg.conditionType && cfg.conditionType !== 'field_comparison') return null;
      const field: string = String(cfg.field || '');
      let uiField = FIELD_TO_BUILDER[field] || field;
      let customField: string | undefined;
      if (field.startsWith('custom_field.')) { uiField = 'custom_field'; customField = field.slice('custom_field.'.length); }
      else if (field.startsWith('vars.')) { uiField = 'workflow_state'; customField = field.slice('vars.'.length); }
      conditions.push({ id: next.id, field: uiField, operator: cfg.operator || 'equals', value: cfg.value ?? '', ...(customField ? { customField } : {}) });
    } else if (next.type === 'action') {
      const { actionType, values } = readActionConfig(cfg);
      steps.push({ id: next.id, kind: 'action', actionType, config: fromEngineConfig(actionType, values) });
    } else if (next.type === 'delay') {
      steps.push({ id: next.id, kind: 'action', actionType: 'wait', config: { duration: cfg.duration ?? 5, unit: cfg.unit || 'minutes' } });
    } else return null;
    current = next;
  }
  if (seen.size !== nodes.length) return null;
  const { triggerType: _t, ...triggerConfig } = trigger.data?.config || {};
  return { triggerType: trigger.data?.config?.triggerType || 'ticket_created', triggerConfig, conditions, steps };
}
