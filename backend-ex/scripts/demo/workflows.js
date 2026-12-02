/**
 * Workflows (node/edge definitions the visual builder and the engine use) + execution history.
 * Active workflows really run on new tickets in the dev stack, so definitions use the engine's own action names.
 */
import { TENANT_ID, uid, upsert, insert, J, DAY, HOUR, MIN } from './lib.js';

const trigger = (triggerType, label, extra = {}) => ({ id: 'trigger-1', type: 'trigger', data: { label, config: { triggerType, ...extra } } });
const condition = (id, label, field, value, operator = 'equals') => ({ id, type: 'condition', data: { label, config: { conditionType: 'field_comparison', field, operator, value, trueLabel: 'Yes', falseLabel: 'No' } } });
const action = (id, label, actionType, config) => ({ id, type: 'action', data: { label, config: { actionType, config } } });

function chain(triggerType, triggerLabel, steps, { triggerExtra = {}, meta = {} } = {}) {
  const nodes = [trigger(triggerType, triggerLabel, triggerExtra), ...steps].map((n, i) => ({ ...n, position: { x: 100, y: 100 + i * 110 } }));
  const edges = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    edges.push({ id: `${nodes[i].id}-${nodes[i + 1].id}`, source: nodes[i].id, target: nodes[i + 1].id, ...(nodes[i].type === 'condition' ? { sourceHandle: 'true' } : {}) });
  }
  return {
    triggerType, nodes, edges, version: '1.0.0',
    metadata: { nodeCount: nodes.length, edgeCount: edges.length, triggerCount: 1, actionCount: nodes.filter((n) => n.type === 'action').length, conditionCount: nodes.filter((n) => n.type === 'condition').length, ...meta },
  };
}

export async function seedWorkflows(client, { users, now, tickets }) {
  const defs = [
    {
      key: 'oncall', name: 'Route critical tickets to the on-call engineer', status: 'active', tags: ['priority', 'routing', 'on-call'],
      description: 'Critical tickets go straight to the infrastructure on-call engineer, are tagged and announced to the managers.',
      definition: chain('ticket_created', 'Ticket created', [
        condition('condition-1', 'Priority is critical', 'priority', 'critical'),
        action('action-1', 'Assign to on-call engineer', 'assign_ticket', { assignmentType: 'specific', assigneeId: users.daniel }),
        action('action-2', 'Tag as major incident candidate', 'add_tags', { tags: 'on-call,major-incident' }),
        action('action-3', 'Notify service managers', 'send_notification', { notificationType: 'in_app', title: 'Critical ticket: {{ticket.id}}', message: '{{ticket.title}} was assigned to the on-call engineer.', recipients: `${users.priya},${users.marcus}` }),
      ]),
      trig: 'ticket_created', runs: { ids: (t) => t.prio === 'critical', n: 14, fail: 0 },
    },
    {
      key: 'sla', name: 'Escalate tickets that breach their SLA', status: 'active', tags: ['sla', 'escalation'],
      description: 'When a ticket breaches its SLA the team manager is notified, the ticket is escalated and tagged for the daily review.',
      definition: chain('sla_breached', 'SLA breached', [
        action('action-1', 'Escalate to manager', 'escalate', { escalateTo: 'manager', raisePriority: false, notify: true, reason: 'SLA breached' }),
        action('action-2', 'Tag as breached', 'add_tags', { tags: 'sla-breach' }),
        action('action-3', 'Internal note', 'add_comment', { commentType: 'internal', comment: 'SLA breach detected automatically. Escalated to the team manager.' }),
      ]),
      trig: 'sla_breached', runs: { ids: (t) => t.r?.firstResponseBreached || t.r?.resolutionBreached, n: 22, fail: 2, failMsg: 'Escalation target has no manager configured for this team' },
    },
    {
      key: 'vip', name: 'VIP requester alert', status: 'active', tags: ['vip', 'communication'],
      description: 'Tickets from VIP requesters are bumped to high priority and the service desk lead is alerted.',
      definition: chain('ticket_created', 'Ticket created', [
        condition('condition-1', 'Ticket is tagged VIP', 'tags', 'vip', 'contains'),
        action('action-1', 'Raise priority to high', 'set_priority', { priority: 'high' }),
        action('action-2', 'Alert the service desk lead', 'send_notification', { notificationType: 'in_app', title: 'VIP ticket: {{ticket.id}}', message: 'A VIP requester opened "{{ticket.title}}".', recipients: `${users.priya}` }),
      ]),
      trig: 'ticket_created', runs: { ids: (t) => t.requester?.key === 'olivia', n: 9, fail: 1, failMsg: 'Notification recipient not found in this tenant' },
    },
    {
      key: 'autoclose', name: 'Close resolved tickets after 3 days', status: 'active', tags: ['housekeeping', 'scheduler'],
      description: 'A daily housekeeping run closes tickets that have been resolved for three days without a reply.',
      definition: chain('schedule', 'Every day at 02:00', [
        action('action-1', 'Close the ticket', 'close_ticket', {}),
        action('action-2', 'Tell the requester', 'add_comment', { commentType: 'public', comment: 'This ticket was closed automatically 3 days after it was resolved. Reply here if you still need help.' }),
      ], { triggerExtra: { scheduleType: 'daily', dailyTime: '02:00', timezone: 'UTC', ticketFilter: { statuses: ['resolved'], notUpdatedForHours: 72, limit: 50 } } }),
      trig: 'scheduled', runs: { ids: (t) => t.status === 'closed', n: 26, fail: 0, trigger: 'schedule' },
    },
    {
      key: 'ack', name: 'Acknowledge new tickets', status: 'active', tags: ['customer', 'communication'],
      description: 'Posts a public reply as soon as a ticket is created so requesters know it was received.',
      definition: chain('ticket_created', 'Ticket created', [
        action('action-1', 'Reply to the requester', 'add_comment', { commentType: 'public', comment: 'Thanks for getting in touch. We received your request ({{ticket.id}}) and an agent will respond soon.' }),
      ]),
      trig: 'ticket_created', runs: { ids: () => true, n: 30, fail: 0 },
    },
    {
      key: 'security-route', name: 'Route security and account tickets by skill', status: 'active', tags: ['routing', 'security'],
      description: 'Security and identity tickets are assigned to the agent whose skills (IAM, MFA, phishing) fit best.',
      definition: chain('ticket_created', 'Ticket created', [
        condition('condition-1', 'Category is Security', 'category', 'Security'),
        action('action-1', 'Assign by skill match', 'assign_ticket', { assignmentType: 'skill_based' }),
      ]),
      trig: 'ticket_created', runs: { ids: (t) => t.category === 'Security', n: 8, fail: 0 },
    },
    {
      key: 'approval', name: 'Approval for high-priority requests', status: 'draft', tags: ['approval', 'change management'],
      description: 'Draft: pauses high-priority requests until an approver decides.',
      definition: chain('ticket_created', 'Ticket created', [
        condition('condition-1', 'Priority is high', 'priority', 'high'),
        action('action-1', 'Request approval', 'approval_request', { message: 'Please review this high-priority request: {{ticket.title}}', timeoutHours: 48, onTimeout: 'reject', onReject: 'stop' }),
        action('action-2', 'Move to in progress', 'update_ticket', { field: 'status', value: 'in_progress' }),
      ]),
      trig: null, runs: null,
    },
  ];

  const allTickets = Object.entries(tickets.byId).map(([id, t]) => ({ id, ...t }));
  let execCount = 0; let failed = 0; let logs = 0;
  for (const [wi, d] of defs.entries()) {
    const id = uid(`wf:${d.key}`);
    const created = new Date(now - (88 - wi * 4) * DAY);
    await upsert(client, 'workflows', {
      id, tenant_id: TENANT_ID, name: d.name, description: d.description, definition: J(d.definition), status: d.status, version: 1 + (wi % 3), tags: d.tags,
      is_active: d.status === 'active', created_by: users.priya, updated_by: users.priya, created_at: created, updated_at: new Date(now - (wi + 1) * 2 * DAY),
      trigger_event: d.trig, priority: 100 - wi * 10,
    });
    if (d.trig && d.status === 'active') {
      await upsert(client, 'workflow_triggers', {
        id: uid(`wf:trigger:${d.key}`), workflow_id: id, tenant_id: TENANT_ID, trigger_type: d.trig, trigger_name: `${d.name} - ${d.trig.replace('_', ' ')} trigger`,
        configuration: J({ conditions: [], metadata: d.definition.metadata }), status: 'active', last_triggered: new Date(now - (wi + 1) * 3 * HOUR), trigger_count: d.runs?.n ?? 0, error_count: d.runs?.fail ?? 0,
        created_at: created, updated_at: created,
      });
    }
    if (!d.runs) continue;
    // executions: pick matching tickets, newest first
    const pool = allTickets.filter((t) => d.runs.ids(t)).sort((a, b) => b.created - a.created).slice(0, d.runs.n);
    for (const [i, t] of pool.entries()) {
      const startedMs = d.runs.trigger === 'schedule' ? (t.resAt + 3 * DAY) : t.created + 20_000 + (i % 5) * 7000;
      if (startedMs > now - MIN) continue;
      const started = new Date(startedMs);
      const dur = 180 + ((i * 97) % 900);
      const isFail = i >= pool.length - (d.runs.fail ?? 0);
      const steps = d.definition.nodes.filter((n) => n.type !== 'trigger');
      const results = {};
      let failedAt = isFail ? steps.length - 1 : -1;
      steps.forEach((n, si) => {
        if (failedAt >= 0 && si > failedAt) return;
        const failedHere = si === failedAt;
        results[n.id] = failedHere
          ? { success: false, error: d.runs.failMsg, durationMs: 40 + si * 30 }
          : { success: true, message: n.type === 'condition' ? 'Condition matched' : `${n.data.label} - done`, data: { ticketId: t.id }, durationMs: 30 + si * 25 };
      });
      const eid = uid(`wf:exec:${d.key}:${t.id}`);
      await upsert(client, 'workflow_executions', {
        id: eid, workflow_id: id, ticket_id: t.id, context: J({ trigger: d.runs.trigger || d.trig, ticket: { id: t.id, title: t.title, priority: t.prio, category: t.category } }), results: J(results),
        status: isFail ? 'failed' : 'completed', error_message: isFail ? d.runs.failMsg : null, triggered_by: d.runs.trigger || d.trig, trigger_type: d.runs.trigger || d.trig, tenant_id: TENANT_ID,
        executed_at: started, started_at: started, completed_at: new Date(startedMs + dur), duration_ms: dur, last_activity_at: new Date(startedMs + dur), entity_type: 'ticket', entity_id: t.id, test_mode: false,
      });
      execCount++; if (isFail) failed++;
      for (const [si, n] of steps.entries()) {
        if (failedAt >= 0 && si > failedAt) break;
        const r = results[n.id];
        await client.query(
          `INSERT INTO workflow_execution_logs (id, execution_id, node_id, node_type, status, output_data, error_message, message, duration_ms, timestamp, level)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
          [uid(`wf:log:${eid}:${n.id}`), eid, n.id, n.type, r.success ? 'completed' : 'failed', JSON.stringify(r.data || {}), r.error || null, r.message || r.error, r.durationMs, new Date(startedMs + 20 * (si + 1)), r.success ? 'info' : 'error']);
        logs++;
      }
    }
  }
  return `${defs.length} workflows (${defs.filter((d) => d.status === 'active').length} active), ${execCount} executions (${failed} failed), ${logs} step logs`;
}
