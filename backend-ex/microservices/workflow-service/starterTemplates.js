/**
 * Starter workflow templates shipped with the platform. Each one is a ready-to-run definition in the same
 * node/edge format the visual builder saves and the engine runs (see src/components/workflow/canvasDefinition.ts),
 * so a workflow created from a template opens in the builder like any other.
 * Templates are added as drafts: nothing runs until an admin reviews and activates the workflow.
 */

const trigger = (triggerType, label) => ({
  id: 'trigger-1',
  type: 'trigger',
  data: { label, config: { triggerType } }
});

const condition = (id, label, field, value, operator = 'equals') => ({
  id,
  type: 'condition',
  data: { label, config: { conditionType: 'field_comparison', field, operator, value, trueLabel: 'Yes', falseLabel: 'No' } }
});

const action = (id, label, actionType, config) => ({
  id,
  type: 'action',
  data: { label, config: { actionType, config } }
});

/** Lay the steps out top to bottom and connect them in order; a condition continues on its "true" branch. */
function chain(triggerType, triggerLabel, steps, meta = {}) {
  const nodes = [trigger(triggerType, triggerLabel), ...steps].map((node, index) => ({
    ...node,
    position: { x: 100, y: 100 + index * 100 }
  }));
  const edges = [];
  for (let i = 0; i < nodes.length - 1; i += 1) {
    const from = nodes[i];
    edges.push({
      id: `${from.id}-${nodes[i + 1].id}`,
      source: from.id,
      target: nodes[i + 1].id,
      ...(from.type === 'condition' ? { sourceHandle: 'true' } : {})
    });
  }
  return {
    triggerType,
    nodes,
    edges,
    version: '1.0.0',
    metadata: {
      nodeCount: nodes.length,
      edgeCount: edges.length,
      triggerCount: 1,
      actionCount: nodes.filter((n) => n.type === 'action').length,
      conditionCount: nodes.filter((n) => n.type === 'condition').length,
      starterTemplate: true,
      ...meta
    }
  };
}

const STARTER_TEMPLATES = [
  {
    id: 'starter:escalate-critical',
    name: 'Escalate critical tickets',
    description: 'When a critical ticket arrives, escalate it to the team manager and tag it so it stands out in queues.',
    category: 'Escalation',
    tags: ['priority', 'escalation'],
    definition: chain('ticket_created', 'Ticket created', [
      condition('condition-1', 'Priority is critical', 'priority', 'critical'),
      action('action-1', 'Escalate to manager', 'escalate', {
        escalateTo: 'manager', raisePriority: false, notify: true, reason: 'Critical ticket escalated automatically'
      }),
      action('action-2', 'Tag as escalated', 'add_tags', { tags: 'escalated' })
    ])
  },
  {
    id: 'starter:route-by-skill',
    name: 'Route new tickets by skill',
    description: 'Assign every new ticket to the agent whose skills best match its category and tags.',
    category: 'Routing',
    tags: ['assignment', 'routing'],
    definition: chain('ticket_created', 'Ticket created', [
      action('action-1', 'Assign by skill match', 'assign_ticket', { assignmentType: 'skill_based' })
    ])
  },
  {
    id: 'starter:balance-workload',
    name: 'Balance agent workload',
    description: 'Hand each new ticket to the least busy agent so queues stay even.',
    category: 'Routing',
    tags: ['assignment', 'workload'],
    definition: chain('ticket_created', 'Ticket created', [
      action('action-1', 'Assign to least busy agent', 'assign_ticket', { assignmentType: 'least_busy' })
    ])
  },
  {
    id: 'starter:acknowledge-requester',
    name: 'Acknowledge new tickets',
    description: 'Post a public reply as soon as a ticket is created so requesters know it was received.',
    category: 'Communication',
    tags: ['customer', 'communication'],
    definition: chain('ticket_created', 'Ticket created', [
      action('action-1', 'Reply to the requester', 'add_comment', {
        commentType: 'public',
        comment: 'Thanks for getting in touch. We received your request ({{ticket.id}}) and an agent will respond soon.'
      })
    ])
  },
  {
    id: 'starter:apply-sla',
    name: 'Apply an SLA to new tickets',
    description: 'Link the matching SLA policy to every new ticket and set its response and resolution targets.',
    category: 'SLA',
    tags: ['sla'],
    definition: chain('ticket_created', 'Ticket created', [
      action('action-1', 'Apply the matching SLA policy', 'set_sla', { selection: 'auto' })
    ])
  },
  {
    id: 'starter:suggest-articles',
    name: 'Suggest knowledge articles',
    description: 'Search the knowledge base for new tickets and attach the best matches as an internal note.',
    category: 'Knowledge',
    tags: ['knowledge base', 'deflection'],
    definition: chain('ticket_created', 'Ticket created', [
      action('action-1', 'Find related articles', 'kb_search', { query: '{{ticket.title}}', limit: 3, attach: true })
    ])
  },
  {
    id: 'starter:approve-high-impact',
    name: 'Approval for high-priority requests',
    description: 'Pause high-priority tickets until an approver decides, then move approved tickets into progress.',
    category: 'Approvals',
    tags: ['approval', 'change management'],
    definition: chain('ticket_created', 'Ticket created', [
      condition('condition-1', 'Priority is high', 'priority', 'high'),
      action('action-1', 'Request approval', 'approval_request', {
        message: 'Please review this high-priority request: {{ticket.title}}', timeoutHours: 48, onTimeout: 'reject', onReject: 'stop'
      }),
      action('action-2', 'Move to in progress', 'update_ticket', { field: 'status', value: 'in_progress' })
    ])
  }
];

export function listStarterTemplates() {
  return STARTER_TEMPLATES.map((t) => ({ ...t, isStarter: true }));
}

export function getStarterTemplate(id) {
  return STARTER_TEMPLATES.find((t) => t.id === id) || null;
}
