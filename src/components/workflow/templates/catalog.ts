/**
 * Ready-made workflows. Every template is a real definition (trigger, conditions, actions, connections) in the
 * format the workflow engine runs, built with the same settings keys the action forms save. "Use template" stores
 * it as an inactive draft and opens it in the builder named by `builder`.
 */

import { toEngineConfig, fromEngineConfig } from '../actionCatalog';
import type { BuilderKind, GraphEdge, GraphNode } from '../hub/definitions';

export type TemplateCategory = 'Escalation' | 'Routing' | 'Communication' | 'SLA' | 'Approvals' | 'Customer experience' | 'Integrations' | 'AI and knowledge' | 'IT operations';

export interface WorkflowTemplateDef {
  id: string;
  name: string;
  description: string;
  category: TemplateCategory;
  tags: string[];
  complexity: 'low' | 'medium' | 'high';
  /** Builder the template opens in. */
  builder: BuilderKind;
  /** What it needs to work, shown on the card. */
  requires?: string;
  /** Plain steps shown in the preview. */
  steps: string[];
  definition: { triggerType: string; nodes: GraphNode[]; edges: GraphEdge[]; version: string; metadata: Record<string, any>; builderState: Record<string, any> };
}

// ------------------------------------------------------------------------------------------------ tiny graph DSL

type NodeSpec = { id: string; type: 'trigger' | 'condition' | 'action' | 'delay'; label: string; config: Record<string, any> };

const trigger = (id: string, label: string, config: Record<string, any>): NodeSpec => ({ id, type: 'trigger', label, config });
const when = (id: string, label: string, field: string, operator: string, value: string): NodeSpec => ({
  id, type: 'condition', label, config: { conditionType: 'field_comparison', field, operator, value, trueLabel: 'Yes', falseLabel: 'No' }
});
const act = (id: string, label: string, actionType: string, config: Record<string, any>): NodeSpec => ({
  id, type: 'action', label, config: { actionType, config: toEngineConfig(actionType, fromEngineConfig(actionType, config)) }
});
const wait = (id: string, label: string, duration: number, unit: string): NodeSpec => ({ id, type: 'delay', label, config: { duration, unit } });

/** `edges` entries: [from, to] or [from, to, 'true' | 'false']. Positions are laid out by depth from the trigger. */
function graph(specs: NodeSpec[], edges: Array<[string, string, ('true' | 'false')?]>) {
  const depth = new Map<string, number>([[specs[0].id, 0]]);
  for (let pass = 0; pass < specs.length; pass++) {
    for (const [from, to] of edges) if (depth.has(from) && (depth.get(to) ?? -1) < depth.get(from)! + 1) depth.set(to, depth.get(from)! + 1);
  }
  const rowAt = new Map<number, number>();
  const nodes: GraphNode[] = specs.map((s) => {
    const d = depth.get(s.id) ?? 0;
    const row = rowAt.get(d) ?? 0;
    rowAt.set(d, row + 1);
    return { id: s.id, type: s.type, position: { x: 80 + d * 280, y: 80 + row * 150 }, data: { label: s.label, config: s.config } };
  });
  const graphEdges: GraphEdge[] = edges.map(([source, target, handle], i) => ({ id: `e${i + 1}-${source}-${target}`, source, target, ...(handle ? { sourceHandle: handle } : {}) }));
  return { nodes, edges: graphEdges, triggerType: String(specs[0].config.triggerType) };
}

function template(t: Omit<WorkflowTemplateDef, 'definition' | 'steps'> & { specs: NodeSpec[]; edges: Array<[string, string, ('true' | 'false')?]>; steps: string[] }): WorkflowTemplateDef {
  const { specs, edges, ...rest } = t;
  const g = graph(specs, edges);
  return {
    ...rest,
    definition: {
      triggerType: g.triggerType,
      nodes: g.nodes,
      edges: g.edges,
      version: '1.0.0',
      metadata: { builderType: rest.builder, workflowType: rest.builder, template: rest.id, nodeCount: g.nodes.length, edgeCount: g.edges.length },
      builderState: { builder: rest.builder, template: rest.id }
    }
  };
}

// ------------------------------------------------------------------------------------------------ templates

export const WORKFLOW_TEMPLATES: WorkflowTemplateDef[] = [
  template({
    id: 'incident-escalation', name: 'Critical incident escalation', category: 'Escalation', complexity: 'medium', builder: 'enterprise-canvas',
    description: 'When a critical ticket arrives, raise it to the team manager, leave a note and notify the assignee.',
    tags: ['incident', 'escalation', 'critical'],
    steps: ['Ticket is created', 'Priority is critical?', 'Escalate to the manager of the assignee team', 'Add an internal note', 'Notify the assignee'],
    specs: [
      trigger('t', 'Ticket created', { triggerType: 'ticket_created' }),
      when('c1', 'Is it critical?', 'priority', 'equals', 'critical'),
      act('a1', 'Escalate to manager', 'escalate', { escalateTo: 'manager', raisePriority: false, reason: 'Critical incident: {{ticket.title}}', notify: true }),
      act('a2', 'Note the escalation', 'add_comment', { commentType: 'internal', comment: 'Escalated automatically because the ticket is critical.' }),
      act('a3', 'Notify the assignee', 'send_notification', { channel: 'in_app', recipients: 'assignee', title: 'Critical ticket: {{ticket.title}}', message: 'Ticket {{ticket.id}} was escalated to your manager.' })
    ],
    edges: [['t', 'c1'], ['c1', 'a1', 'true'], ['a1', 'a2'], ['a2', 'a3']]
  }),
  template({
    id: 'sla-breach-warning', name: 'SLA breach warning', category: 'SLA', complexity: 'medium', builder: 'enterprise-canvas',
    description: 'Every 30 minutes, find high priority tickets nobody has touched for 4 hours, raise their priority and ping the manager.',
    tags: ['sla', 'schedule', 'escalation'], requires: 'Tickets with priority high or critical',
    steps: ['Every 30 minutes, high and critical open tickets idle for 4 hours', 'Raise the priority one step and notify the manager', 'Add an internal note'],
    specs: [
      trigger('t', 'Every 30 minutes', { triggerType: 'schedule', scheduleType: 'interval', intervalMinutes: 30, ticketFilter: { statuses: ['open', 'in_progress'], priorities: ['high', 'critical'], notUpdatedForHours: 4, cooldownHours: 12 } }),
      act('a1', 'Escalate to manager', 'escalate', { escalateTo: 'manager', raisePriority: true, reason: 'No activity for 4 hours on a {{ticket.priority}} ticket', notify: true }),
      act('a2', 'Note the warning', 'add_comment', { commentType: 'internal', comment: 'SLA warning: no activity for 4 hours. Escalated automatically.' })
    ],
    edges: [['t', 'a1'], ['a1', 'a2']]
  }),
  template({
    id: 'round-robin-assignment', name: 'Round robin assignment', category: 'Routing', complexity: 'low', builder: 'unified',
    description: 'Hand every new ticket to the next agent in turn, and say who got it.',
    tags: ['assignment', 'round robin'],
    steps: ['Ticket is created', 'Assign to the next agent in the rotation', 'Add an internal note'],
    specs: [
      trigger('t', 'Ticket created', { triggerType: 'ticket_created' }),
      act('a1', 'Assign round robin', 'assign_ticket', { assignmentType: 'round_robin' }),
      act('a2', 'Note the assignment', 'add_comment', { commentType: 'internal', comment: 'Assigned automatically (round robin).' })
    ],
    edges: [['t', 'a1'], ['a1', 'a2']]
  }),
  template({
    id: 'vip-priority', name: 'VIP customer priority', category: 'Routing', complexity: 'medium', builder: 'unified',
    description: 'Tickets tagged vip jump to high priority, go to the support team and alert it.',
    tags: ['vip', 'priority', 'routing'], requires: 'A tag named vip on VIP tickets',
    steps: ['Ticket is created', 'Tagged vip?', 'Set priority to high', 'Assign to the support team (least busy)', 'Notify the assignee'],
    specs: [
      trigger('t', 'Ticket created', { triggerType: 'ticket_created' }),
      when('c1', 'Tagged vip?', 'tags', 'contains', 'vip'),
      act('a1', 'Set priority high', 'update_ticket', { field: 'priority', value: 'high' }),
      act('a2', 'Assign to the support team', 'assign_team', { team: 'Support', strategy: 'least_busy' }),
      act('a3', 'Notify the assignee', 'send_notification', { channel: 'in_app', recipients: 'assignee', message: 'VIP ticket {{ticket.id}} needs a quick response.' })
    ],
    edges: [['t', 'c1'], ['c1', 'a1', 'true'], ['a1', 'a2'], ['a2', 'a3']]
  }),
  template({
    id: 'access-approval', name: 'Access request approval', category: 'Approvals', complexity: 'medium', builder: 'enterprise-canvas',
    description: 'Access requests wait for an approver. Approved ones move on, rejected ones are closed with a note.',
    tags: ['approval', 'access'], requires: 'Tickets with the category Access request',
    steps: ['Ticket is created', 'Category is Access request?', 'Wait for approval (48 hours, then treated as rejected)', 'Approved: set in progress and note it'],
    specs: [
      trigger('t', 'Ticket created', { triggerType: 'ticket_created' }),
      when('c1', 'Is it an access request?', 'category', 'equals', 'Access request'),
      act('a1', 'Ask for approval', 'approval_request', { approvers: '', message: 'Approve access for {{ticket.title}}?', timeoutHours: 48, onTimeout: 'reject', onReject: 'stop' }),
      act('a2', 'Start the work', 'update_ticket', { field: 'status', value: 'in_progress' }),
      act('a3', 'Note the approval', 'add_comment', { commentType: 'public', comment: 'Your request was approved and work has started.' })
    ],
    edges: [['t', 'c1'], ['c1', 'a1', 'true'], ['a1', 'a2'], ['a2', 'a3']]
  }),
  template({
    id: 'csat-after-resolve', name: 'Satisfaction survey after resolve', category: 'Customer experience', complexity: 'low', builder: 'unified',
    description: 'A day after a ticket is resolved, email the requester a one-click satisfaction survey.',
    tags: ['csat', 'survey'],
    steps: ['Status changes', 'Status is resolved?', 'Send the CSAT survey after 24 hours'],
    specs: [
      trigger('t', 'Status changes', { triggerType: 'status_changed' }),
      when('c1', 'Is it resolved?', 'status', 'equals', 'resolved'),
      act('a1', 'Send the survey', 'send_survey', { template: 'csat', recipient: 'reporter', delay: '24h', subject: 'How did we do on {{ticket.title}}?' })
    ],
    edges: [['t', 'c1'], ['c1', 'a1', 'true']]
  }),
  template({
    id: 'stale-ticket-follow-up', name: 'Stale ticket follow-up', category: 'Communication', complexity: 'low', builder: 'enterprise-canvas',
    description: 'Hourly, find tickets waiting on the customer for 2 days, post a reply and email a reminder.',
    tags: ['follow-up', 'schedule', 'waiting'],
    steps: ['Every hour, waiting tickets idle for 48 hours', 'Add a public reply asking for an update', 'Email the requester'],
    specs: [
      trigger('t', 'Every hour', { triggerType: 'schedule', scheduleType: 'interval', intervalMinutes: 60, ticketFilter: { statuses: ['waiting'], notUpdatedForHours: 48, cooldownHours: 48 } }),
      act('a1', 'Ask for an update', 'add_comment', { commentType: 'public', comment: 'We have not heard from you in 2 days. Please reply if you still need help, otherwise we will close this ticket.' }),
      act('a2', 'Email the requester', 'send_email', { to: 'reporter', subject: 'Still need help with {{ticket.title}}?', body: 'Ticket {{ticket.id}} has been waiting for your reply for 2 days.' })
    ],
    edges: [['t', 'a1'], ['a1', 'a2']]
  }),
  template({
    id: 'new-hire-onboarding', name: 'New hire onboarding', category: 'IT operations', complexity: 'medium', builder: 'unified',
    description: 'Run on an onboarding ticket to create the sub-tasks for laptop, accounts and building access.',
    tags: ['onboarding', 'hr', 'subtasks'],
    steps: ['Run manually on a ticket', 'Create a sub-task for the laptop', 'Create a sub-task for accounts', 'Create a sub-task for building access', 'Note it on the ticket'],
    specs: [
      trigger('t', 'Run manually', { triggerType: 'manual' }),
      act('a1', 'Laptop', 'create_subtask', { title: 'Prepare a laptop for {{ticket.title}}', priority: 'medium', assignee: 'inherit', dueDate: '+3d' }),
      act('a2', 'Accounts', 'create_subtask', { title: 'Create accounts for {{ticket.title}}', priority: 'medium', assignee: 'inherit', dueDate: '+2d' }),
      act('a3', 'Building access', 'create_subtask', { title: 'Issue a badge for {{ticket.title}}', priority: 'low', assignee: 'inherit', dueDate: '+5d' }),
      act('a4', 'Note it', 'add_comment', { commentType: 'internal', comment: 'Onboarding sub-tasks created.' })
    ],
    edges: [['t', 'a1'], ['a1', 'a2'], ['a2', 'a3'], ['a3', 'a4']]
  }),
  template({
    id: 'webhook-intake', name: 'Webhook ticket intake', category: 'Integrations', complexity: 'medium', builder: 'enterprise-canvas',
    description: 'Another system posts a signed JSON request and a ticket is created, critical when payload.severity is critical.',
    tags: ['webhook', 'intake', 'integration'], requires: 'Copy the address and signing secret from Settings after saving',
    steps: ['A signed webhook arrives', 'payload.severity is critical?', 'Yes: create a critical ticket', 'No: create a medium ticket'],
    specs: [
      trigger('t', 'Webhook received', { triggerType: 'webhook' }),
      when('c1', 'Is it critical?', 'payload.severity', 'equals', 'critical'),
      act('a1', 'Create a critical ticket', 'create_ticket', { title: '{{payload.title}}', description: '{{payload.description}}', category: 'Integration', priority: 'critical' }),
      act('a2', 'Create a ticket', 'create_ticket', { title: '{{payload.title}}', description: '{{payload.description}}', category: 'Integration', priority: 'medium' })
    ],
    edges: [['t', 'c1'], ['c1', 'a1', 'true'], ['c1', 'a2', 'false']]
  }),
  template({
    id: 'ai-triage', name: 'AI triage', category: 'AI and knowledge', complexity: 'medium', builder: 'enterprise-canvas',
    description: 'Classify every new ticket, draft a reply for the agent and attach matching knowledge articles.',
    tags: ['ai', 'triage', 'knowledge'], requires: 'Works without an AI key using keyword rules',
    steps: ['Ticket is created', 'AI classification (applied when 70% sure)', 'AI drafts a reply as an internal note', 'Suggest knowledge articles'],
    specs: [
      trigger('t', 'Ticket created', { triggerType: 'ticket_created' }),
      act('a1', 'Classify', 'ai_classify', { confidenceThreshold: 70, autoApply: true, targetVariable: 'ai_classify' }),
      act('a2', 'Draft a reply', 'ai_suggest', { suggestionType: 'reply', attach: true, targetVariable: 'ai_suggest' }),
      act('a3', 'Find articles', 'kb_search', { query: '{{ticket.title}}', limit: 3, attach: true })
    ],
    edges: [['t', 'a1'], ['a1', 'a2'], ['a2', 'a3']]
  }),
  template({
    id: 'major-incident-channel', name: 'Major incident channel', category: 'IT operations', complexity: 'high', builder: 'enterprise-canvas',
    description: 'For critical tickets, open a Slack channel, tell the ticket where it is, and archive it with the chat history when the ticket closes.',
    tags: ['incident', 'slack', 'channel'], requires: 'Slack connected in Settings, Integrations',
    steps: ['Ticket is created', 'Priority is critical?', 'Create a Slack channel named inc-<ticket id>', 'Add the channel link to the ticket'],
    specs: [
      trigger('t', 'Ticket created', { triggerType: 'ticket_created' }),
      when('c1', 'Is it critical?', 'priority', 'equals', 'critical'),
      act('a1', 'Open the channel', 'create_channel', { channelType: 'slack', namePattern: 'inc-{{ticket.id}}', members: 'assignee', announce: true, targetVariable: 'channel' }),
      act('a2', 'Tell the assignee', 'send_notification', { channel: 'in_app', recipients: 'assignee', message: 'A channel was opened for {{ticket.title}}. Open the ticket for the link.' })
    ],
    edges: [['t', 'c1'], ['c1', 'a1', 'true'], ['a1', 'a2']]
  }),
  template({
    id: 'close-incident-channel', name: 'Archive the incident channel', category: 'IT operations', complexity: 'low', builder: 'unified',
    description: 'When a ticket is closed, archive its Slack channel and copy the conversation to the ticket.',
    tags: ['incident', 'slack', 'archive'], requires: 'Slack connected in Settings, Integrations',
    steps: ['Ticket is closed', 'Archive the channel and keep its history on the ticket'],
    specs: [
      trigger('t', 'Ticket closed', { triggerType: 'ticket_closed' }),
      act('a1', 'Archive the channel', 'archive_channel', { channelType: 'slack', channelId: 'inc-{{ticket.id}}', exportHistory: true })
    ],
    edges: [['t', 'a1']]
  }),
  template({
    id: 'transform-and-notify', name: 'Format a headline and notify', category: 'Communication', complexity: 'low', builder: 'unified',
    description: 'Build a one-line headline from the ticket with a safe data transform, then notify the assignee with it.',
    tags: ['data transform', 'notification'],
    steps: ['Ticket is created', 'Format "[priority] title" into a variable', 'Notify the assignee with the headline'],
    specs: [
      trigger('t', 'Ticket created', { triggerType: 'ticket_created' }),
      act('a1', 'Build the headline', 'data_transform', { transformType: 'format', template: '[{{ticket.priority}}] {{ticket.title}}', targetVariable: 'headline' }),
      act('a2', 'Notify the assignee', 'send_notification', { channel: 'in_app', recipients: 'assignee', title: 'New ticket', message: '{{headline}}' })
    ],
    edges: [['t', 'a1'], ['a1', 'a2']]
  }),
  template({
    id: 'api-run-metrics', name: 'API triggered run with metrics', category: 'Integrations', complexity: 'low', builder: 'enterprise-canvas',
    description: 'Start a workflow from a script with an API key (scope workflows:run) and count every run as a metric.',
    tags: ['api', 'metrics'], requires: 'An API key with the workflows:run scope (Settings, API keys)',
    steps: ['POST /api/workflows/{id}/trigger', 'Add 1 to the metric workflow_api_runs'],
    specs: [
      trigger('t', 'API call', { triggerType: 'api_call' }),
      act('a1', 'Count the run', 'update_metrics', { metricType: 'counter', metricName: 'workflow_api_runs', value: '1' })
    ],
    edges: [['t', 'a1']]
  }),
  template({
    id: 'postmortem-draft', name: 'Post-mortem draft for critical tickets', category: 'IT operations', complexity: 'medium', builder: 'enterprise-canvas',
    description: 'When a critical ticket is closed, generate a post-mortem as a draft knowledge article for the team to finish.',
    tags: ['postmortem', 'document', 'knowledge'],
    steps: ['Ticket is closed', 'Priority was critical?', 'Generate the post-mortem as a draft article'],
    specs: [
      trigger('t', 'Ticket closed', { triggerType: 'ticket_closed' }),
      when('c1', 'Was it critical?', 'priority', 'equals', 'critical'),
      act('a1', 'Write the post-mortem', 'create_document', { docType: 'postmortem', title: 'Post-mortem: {{ticket.title}}', storage: 'kb', targetVariable: 'document' })
    ],
    edges: [['t', 'c1'], ['c1', 'a1', 'true']]
  }),
  template({
    id: 'maintenance-ci-note', name: 'Record maintenance on a configuration item', category: 'IT operations', complexity: 'low', builder: 'unified',
    description: 'Run on a change ticket to put the affected item into maintenance and note it in the CMDB.',
    tags: ['cmdb', 'maintenance', 'change'], requires: 'A configuration item named like the ticket affected service',
    steps: ['Run manually on a ticket', 'Set the item status to maintenance', 'Write a note on the item'],
    specs: [
      trigger('t', 'Run manually', { triggerType: 'manual' }),
      act('a1', 'Start maintenance', 'cmdb_update', { itemType: 'server', itemId: '{{ticket.affected_service}}', field: 'status', value: 'maintenance' }),
      act('a2', 'Write a note', 'cmdb_update', { itemType: 'server', itemId: '{{ticket.affected_service}}', field: 'notes', value: 'Maintenance started from ticket {{ticket.id}}' })
    ],
    edges: [['t', 'a1'], ['a1', 'a2']]
  }),
  template({
    id: 'scripted-priority-score', name: 'Scripted priority score', category: 'Integrations', complexity: 'high', builder: 'enterprise-canvas',
    description: 'Run a small sandboxed script on each new ticket and keep its result as a variable for later steps.',
    tags: ['script', 'advanced'], requires: 'A workspace admin must enable custom scripts in the Settings tab',
    steps: ['Ticket is created', 'Run the script (1 second limit, no network)', 'Add the result as an internal note'],
    specs: [
      trigger('t', 'Ticket created', { triggerType: 'ticket_created' }),
      act('a1', 'Score the ticket', 'custom_script', { script: "const long = String(ticket.title || '').length > 60;\nreturn { score: long ? 2 : 1, long };", timeoutMs: 1000, targetVariable: 'script_result' }),
      act('a2', 'Note the score', 'add_comment', { commentType: 'internal', comment: 'Script result: {{script_result}}' })
    ],
    edges: [['t', 'a1'], ['a1', 'a2']]
  }),
  template({
    id: 'wait-then-check', name: 'Check back after a day', category: 'Communication', complexity: 'low', builder: 'enterprise-canvas',
    description: 'Wait 24 hours after a ticket is created and, if nobody has been assigned, escalate it.',
    tags: ['wait', 'unassigned', 'escalation'],
    steps: ['Ticket is created', 'Wait 24 hours', 'Still unassigned?', 'Escalate to the manager'],
    specs: [
      trigger('t', 'Ticket created', { triggerType: 'ticket_created' }),
      wait('d1', 'Wait one day', 24, 'hours'),
      when('c1', 'Still unassigned?', 'assigned_to', 'is_empty', ''),
      act('a1', 'Escalate', 'escalate', { escalateTo: 'manager', raisePriority: true, reason: 'No assignee after 24 hours', notify: true })
    ],
    edges: [['t', 'd1'], ['d1', 'c1'], ['c1', 'a1', 'true']]
  })
];

export const TEMPLATE_CATEGORIES: TemplateCategory[] = Array.from(new Set(WORKFLOW_TEMPLATES.map((t) => t.category))) as TemplateCategory[];

export const getTemplate = (id: string) => WORKFLOW_TEMPLATES.find((t) => t.id === id);

/** Deep copy with fresh references so editing the draft never touches the catalog. */
export const cloneDefinition = (t: WorkflowTemplateDef) => JSON.parse(JSON.stringify(t.definition)) as WorkflowTemplateDef['definition'];
