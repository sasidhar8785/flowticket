/**
 * The trigger types a workflow can start from (definition.triggerType / the trigger node's config.triggerType).
 * One list for the engine, the REST API (GET /workflows/trigger-types) and the builders' validation.
 *
 *  kind 'event'    fired by ticket events (triggerSystem.js handleTicketCreatedEvent / handleTicketUpdatedEvent)
 *  kind 'domain'   fired by domain events: comment_added, assignee_changed, customer_tier_changed (ticket-service) and
 *                  sla_breach, escalation_due (sla-service) - workflowEvents.js, POST /internal/events
 *  kind 'schedule' fired by workflowScheduler.js (durable, survives restarts)
 *  kind 'manual'   Run button / POST /workflows/:id/execute
 *  kind 'inbound'  started by an outside caller: webhook (signed URL) and api_call (API key / staff token)
 */
export const TRIGGER_TYPES = Object.freeze([
  { value: 'ticket_created', label: 'Ticket created', kind: 'event' },
  { value: 'ticket_updated', label: 'Ticket updated', kind: 'event' },
  { value: 'status_changed', label: 'Status changed', kind: 'event' },
  { value: 'priority_changed', label: 'Priority changed', kind: 'event' },
  { value: 'user_assigned', label: 'Ticket assigned', kind: 'event' },
  { value: 'ticket_closed', label: 'Ticket closed', kind: 'event' },
  { value: 'assignee_changed', label: 'Assignee changed', kind: 'domain' },
  { value: 'comment_added', label: 'Comment added', kind: 'domain' },
  { value: 'customer_tier_changed', label: 'Customer tier changed', kind: 'domain' },
  { value: 'sla_breach', label: 'SLA breach', kind: 'domain' },
  { value: 'escalation_due', label: 'Escalation due', kind: 'domain' },
  { value: 'schedule', label: 'On a schedule', kind: 'schedule' },
  { value: 'manual', label: 'Run manually', kind: 'manual' },
  { value: 'webhook', label: 'Incoming webhook', kind: 'inbound', needs: 'A signing secret (Workflow settings > Webhook)' },
  { value: 'api_call', label: 'API call', kind: 'inbound', needs: 'An API key with the workflows:run scope, or a signed-in staff token' }
].map((t) => Object.freeze(t)));

export const TRIGGER_TYPE_VALUES = Object.freeze(TRIGGER_TYPES.map((t) => t.value));
export const isKnownTriggerType = (v) => TRIGGER_TYPE_VALUES.includes(v);

/** Trigger types raised by comment / assignment / tier changes and SLA breaches or escalations. */
export const DOMAIN_EVENT_TYPES = Object.freeze(TRIGGER_TYPES.filter((t) => t.kind === 'domain').map((t) => t.value));
export const CUSTOMER_TIERS = Object.freeze(['enterprise', 'premium', 'standard', 'basic', 'trial']);
