import type { Node, Edge } from 'reactflow';
import { fromEngineConfig, readActionConfig, toEngineConfig } from './actionCatalog';
import { validateCanvasSettings } from './nodeValidation';

/** The trigger type chosen on the trigger node (the service registers event triggers from `definition.triggerType`). */
export function triggerTypeOf(nodes: Array<{ type?: string; data?: any }>): string {
  return nodes.find((n) => n.type === 'trigger')?.data?.config?.triggerType || 'manual';
}

/**
 * Canvas -> the definition stored by the workflow service and run by its engine.
 * Callbacks stored on node data (onEdit/onDelete) are dropped by JSON serialisation.
 */
export function buildWorkflowDefinition(nodes: Node[], edges: Edge[]) {
  return {
    triggerType: triggerTypeOf(nodes),
    nodes: nodes.map((node) => ({
      id: node.id,
      type: node.type,
      position: node.position,
      data: { label: node.data?.label, config: node.data?.config }
    })),
    edges: edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: edge.sourceHandle,
      targetHandle: edge.targetHandle
    })),
    version: '1.0.0',
    metadata: {
      nodeCount: nodes.length,
      edgeCount: edges.length,
      triggerCount: nodes.filter((n) => n.type === 'trigger').length,
      actionCount: nodes.filter((n) => n.type === 'action').length,
      conditionCount: nodes.filter((n) => n.type === 'condition').length
    }
  };
}

// ---------------------------------------------------------------------------- basic (rule) builder

interface BasicCondition { id?: string; field: string; operator: string; value: string; customField?: string }
interface BasicAction { id?: string; type: string; value: string }

const BASIC_FIELD_TO_TICKET: Record<string, string> = {
  priority: 'priority', status: 'status', category: 'category', assignee: 'assigned_to', requester: 'created_by', tags: 'tags', subject: 'title'
};

/** The basic builder's action names -> engine action + its settings. */
function basicActionNode(action: BasicAction, index: number) {
  const value = action.value ?? '';
  const common = { label: undefined as string | undefined };
  switch (action.type) {
    case 'assign_to': return { actionType: 'assign_ticket', config: { assignmentType: 'specific', assignee: value }, ...common, label: 'Assign ticket' };
    case 'set_priority': return { actionType: 'update_ticket', config: { field: 'priority', value }, label: 'Set priority' };
    case 'set_status': return { actionType: 'update_ticket', config: { field: 'status', value }, label: 'Set status' };
    case 'add_tag': return { actionType: 'add_tags', config: { tags: value }, label: 'Add tag' };
    case 'add_comment': return { actionType: 'add_comment', config: { commentType: 'internal', comment: value }, label: 'Add comment' };
    case 'send_email':
      return {
        actionType: 'send_email',
        config: { to: value, subject: 'Workflow update: {{ticket.title}}', body: 'Ticket {{ticket.id}} "{{ticket.title}}" ({{ticket.status}}, {{ticket.priority}}) was handled by an automation rule.' },
        label: 'Send email'
      };
    default: return { actionType: action.type, config: { value }, label: `Action ${index + 1}` };
  }
}

/**
 * Basic builder (IF conditions ALL true THEN actions) -> the node/edge graph the engine runs:
 * trigger -> condition 1 -(true)-> condition 2 -(true)-> ... -(true)-> action 1 -> action 2 -> ...
 * The raw conditions/actions are kept next to the graph so the basic builder can re-open the workflow.
 */
export function buildBasicDefinition(data: { triggerType?: string; conditions?: BasicCondition[]; actions?: BasicAction[] }) {
  const triggerType = data.triggerType || 'manual';
  const conditions = data.conditions || [];
  const actions = data.actions || [];
  const nodes: any[] = [{ id: 'trigger-1', type: 'trigger', position: { x: 100, y: 100 }, data: { label: 'Trigger', config: { triggerType } } }];
  const edges: any[] = [];
  let previous = 'trigger-1';
  let previousHandle: string | undefined;
  const link = (target: string) => {
    edges.push({ id: `${previous}-${target}`, source: previous, target, ...(previousHandle ? { sourceHandle: previousHandle } : {}) });
    previous = target;
  };

  conditions.forEach((c, i) => {
    const id = c.id || `condition-${i}`;
    const field = c.field === 'custom_field' ? `custom_field.${c.customField || ''}` : BASIC_FIELD_TO_TICKET[c.field] || c.field;
    nodes.push({
      id, type: 'condition', position: { x: 100, y: 200 + i * 100 },
      data: { label: `Condition ${i + 1}`, config: { conditionType: 'field_comparison', field, operator: c.operator || 'equals', value: c.value, trueLabel: 'Yes', falseLabel: 'No' } }
    });
    link(id);
    previousHandle = 'true';
  });

  actions.forEach((a, i) => {
    const id = a.id || `action-${i}`;
    const def = basicActionNode(a, i);
    nodes.push({ id, type: 'action', position: { x: 100, y: 500 + i * 100 }, data: { label: def.label, config: { actionType: def.actionType, config: def.config } } });
    link(id);
    previousHandle = undefined;
  });

  return {
    triggerType,
    conditions,
    actions,
    nodes,
    edges,
    metadata: { builderType: 'basic', workflowType: 'basic' }
  };
}

// ---------------------------------------------------------------------------- drag-and-drop item builders

/**
 * The drag-and-drop builders (Enhanced builder, Simple builder, WorkflowCanvas) keep a flat list of items
 * { id, type: TRIGGER | CONDITION | ACTION | NOTIFICATION | BRANCH | LOOP, data, connections: targetIds }.
 * These helpers turn that list into the node/edge graph the engine runs, and back, so every builder saves the
 * same definition shape.
 */
export interface BuilderItem {
  id: string;
  type: string;
  name?: string;
  position?: { x: number; y: number };
  data: Record<string, any>;
  connections?: string[];
}

/** Trigger names the older item builders used -> the ones the engine fires. */
const LEGACY_TRIGGERS: Record<string, Record<string, any>> = {
  ticket_resolved: { triggerType: 'ticket_closed' },
  time_based: { triggerType: 'schedule', scheduleType: 'interval', intervalMinutes: 60 }
};

export function itemToNode(item: BuilderItem, index = 0): { id: string; type: string; position: { x: number; y: number }; data: { label: string; config: Record<string, any> } } {
  const d = item.data || {};
  const position = item.position || { x: 100, y: 100 + index * 120 };
  const label = item.name || item.type;
  switch (item.type) {
    case 'TRIGGER': {
      const raw = String(d.triggerType || 'ticket_created');
      const { triggerType: _t, ...rest } = d;
      return { id: item.id, type: 'trigger', position, data: { label, config: { ...rest, triggerType: raw, ...(LEGACY_TRIGGERS[raw] || {}) } } };
    }
    case 'CONDITION':
      return { id: item.id, type: 'condition', position, data: { label, config: { conditionType: 'field_comparison', field: d.field, operator: d.operator || 'equals', value: d.value, trueLabel: 'Yes', falseLabel: 'No' } } };
    case 'NOTIFICATION': {
      const channel = d.method || d.notificationType || 'in_app';
      return {
        id: item.id, type: 'action', position,
        data: { label, config: { actionType: 'send_notification', config: toEngineConfig('send_notification', { channel, recipients: d.recipients ?? d.recipient, title: d.title, message: d.message }) } }
      };
    }
    case 'BRANCH':
      return { id: item.id, type: 'parallel', position, data: { label: d.name || label, config: { branches: Number(d.paths) || 2, waitForAll: true } } };
    case 'LOOP':
      return { id: item.id, type: 'loop', position, data: { label, config: { loopType: 'while', condition: d.condition, maxIterations: Number(d.maxIterations) || 10 } } };
    case 'ACTION':
    default: {
      const { actionType, values } = readActionConfig(d);
      return { id: item.id, type: 'action', position, data: { label, config: { actionType, config: toEngineConfig(actionType, fromEngineConfig(actionType, values)) } } };
    }
  }
}

export function buildDefinitionFromItems(items: BuilderItem[]) {
  const nodes = items.map((item, i) => itemToNode(item, i));
  const edges: any[] = [];
  const ids = new Set(items.map((i) => i.id));
  for (const item of items) {
    (item.connections || []).filter((t) => ids.has(t)).forEach((target, k) => {
      // a condition has a yes path and a no path: first link = yes, second = no
      const sourceHandle = item.type === 'CONDITION' ? (k === 1 ? 'false' : 'true') : undefined;
      edges.push({ id: `${item.id}-${target}`, source: item.id, target, ...(sourceHandle ? { sourceHandle } : {}) });
    });
  }
  return {
    triggerType: triggerTypeOf(nodes),
    nodes,
    edges,
    version: '1.0.0',
    metadata: {
      builderType: 'items',
      nodeCount: nodes.length,
      edgeCount: edges.length,
      triggerCount: nodes.filter((n) => n.type === 'trigger').length,
      actionCount: nodes.filter((n) => n.type === 'action').length,
      conditionCount: nodes.filter((n) => n.type === 'condition').length
    },
    // kept so an item builder reopens the workflow exactly as it was drawn
    items
  };
}

/** Problems with the settings of an item list, in plain words (same checks as the canvas). */
export function validateItemSettings(items: BuilderItem[]): string[] {
  const nodes = items.map((item, i) => itemToNode(item, i));
  return validateCanvasSettings(nodes as any);
}

/** Inverse of buildDefinitionFromItems for definitions that were saved by another builder (or the engine templates). */
export function definitionToItems(definition: { nodes?: any[]; edges?: any[]; items?: BuilderItem[] } | null | undefined): BuilderItem[] {
  if (!definition) return [];
  if (Array.isArray(definition.items) && definition.items.length) return definition.items;
  const nodes = Array.isArray(definition.nodes) ? definition.nodes : [];
  const edges = Array.isArray(definition.edges) ? definition.edges : [];
  const typeOf: Record<string, string> = { trigger: 'TRIGGER', condition: 'CONDITION', action: 'ACTION', parallel: 'BRANCH', loop: 'LOOP' };
  return nodes.filter((n) => typeOf[n.type]).map((n, i) => {
    const cfg = n.data?.config || {};
    const type = typeOf[n.type];
    let data: Record<string, any>;
    if (type === 'ACTION') {
      const { actionType, values } = readActionConfig(cfg);
      data = { actionType, ...fromEngineConfig(actionType, values) };
    } else if (type === 'BRANCH') data = { name: n.data?.label || 'Branch', paths: cfg.branches || 2 };
    else if (type === 'LOOP') data = { condition: cfg.condition, maxIterations: cfg.maxIterations };
    else data = { ...cfg };
    return {
      id: n.id, type, name: n.data?.label || type, position: n.position || { x: 100, y: 100 + i * 120 }, data,
      connections: edges.filter((e) => e.source === n.id).map((e) => e.target)
    };
  });
}
