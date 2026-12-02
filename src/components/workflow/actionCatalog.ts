/**
 * The actions the workflow engine can run, with the settings each one needs.
 *
 * Source of truth for every builder: each action offered here has an executor in
 * backend-ex/microservices/workflow-service (workflowActions.js, workflowActionsAdvanced.js,
 * workflowActionsExtra.js for the service-backed ones, workflowActionsSafe.js for data transforms and scripts) and
 * uses the same config keys, so what a form saves is exactly what the engine reads. Nothing is hidden: AI
 * classification and suggestions, documents, surveys, metrics, Slack/Teams/bridge channels, data transforms,
 * custom scripts (off until a tenant admin enables them) and CMDB updates are all here.
 */

import { validateSavedArguments } from '@/components/settings/integrations/mcp-client/schemaForm';
import { checkCustomFieldKey, checkCustomFieldStep, knownCustomFields } from '@/lib/workflowCustomFields';

/** custom_field / custom_field_value: pick one of the tenant's custom fields, then a value the field accepts (CustomFieldStepFields.tsx). mcp_* kinds are pickers that need the tenant's MCP servers; ActionConfigFields renders them (mcp-client/McpWorkflowFields.tsx). */
export type FieldKind = 'text' | 'textarea' | 'code' | 'select' | 'number' | 'boolean' | 'mcp_server' | 'mcp_tool' | 'mcp_arguments' | 'custom_field' | 'custom_field_value';

export interface ActionFieldOption {
  value: string;
  label: string;
}

export interface ActionField {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean | ((cfg: ActionConfigValues) => boolean);
  placeholder?: string;
  help?: string;
  /** Value the engine uses (and the form shows) while the field was never touched. Booleans only. */
  default?: boolean;
  rows?: number;
  options?: ActionFieldOption[];
  showWhen?: (cfg: ActionConfigValues) => boolean;
  min?: number;
  max?: number;
  /** Return an error message, or null when the value is fine. Only called for non-empty values. */
  validate?: (value: any, cfg: ActionConfigValues) => string | null;
}

export type ActionConfigValues = Record<string, any>;

export type ActionCategory =
  | 'Communication'
  | 'Ticket management'
  | 'Routing and escalation'
  | 'Approvals and timing'
  | 'AI and knowledge'
  | 'Configuration items'
  | 'Analytics and documents'
  | 'Integrations'
  | 'Advanced';

export interface ActionDefinition {
  value: string;
  label: string;
  category: ActionCategory;
  description: string;
  fields: ActionField[];
  /** Cross-field checks that do not belong to one field. */
  validate?: (cfg: ActionConfigValues) => string[];
}

export const ACTION_CATEGORIES: ActionCategory[] = [
  'Communication', 'Ticket management', 'Routing and escalation', 'Approvals and timing', 'AI and knowledge',
  'Configuration items', 'Analytics and documents', 'Integrations', 'Advanced'
];

const PRIORITIES: ActionFieldOption[] = [
  { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'critical', label: 'Critical' }
];
const STATUSES: ActionFieldOption[] = [
  { value: 'open', label: 'Open' }, { value: 'in_progress', label: 'In progress' }, { value: 'waiting', label: 'Waiting' },
  { value: 'resolved', label: 'Resolved' }, { value: 'closed', label: 'Closed' }, { value: 'cancelled', label: 'Cancelled' }
];

const ESCALATION_LEVEL_OPTIONS: ActionFieldOption[] = [
  { value: 'L1', label: 'L1 - Team lead' }, { value: 'L2', label: 'L2 - Manager' }, { value: 'L3', label: 'L3 - Director' }, { value: 'L4', label: 'L4 - Executive' }
];
const ESCALATION_REASON_OPTIONS: ActionFieldOption[] = [
  { value: 'sla_breach', label: 'SLA breach risk' }, { value: 'customer_request', label: 'Customer request' }, { value: 'complexity', label: 'High complexity' },
  { value: 'vip_customer', label: 'VIP customer' }, { value: 'priority_change', label: 'Priority change' }
];
const ESCALATION_REASON_CODES = ESCALATION_REASON_OPTIONS.map((o) => o.value);

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const E164_RE = /^\+[1-9]\d{6,14}$/;
const PLACEHOLDER_RE = /\{\{[^}]+\}\}/;
const hasPlaceholder = (v: unknown) => typeof v === 'string' && PLACEHOLDER_RE.test(v);
const list = (v: unknown): string[] => (Array.isArray(v) ? v : String(v ?? '').split(/[,;\n]/)).map((s) => String(s).trim()).filter(Boolean);

const httpsUrl = (v: any) => {
  if (hasPlaceholder(v)) return null;
  try { return new URL(String(v)).protocol === 'https:' ? null : 'Use an https:// address'; } catch { return 'Enter a full https:// address'; }
};
const httpUrl = (v: any) => {
  if (hasPlaceholder(v)) return null;
  try { const p = new URL(String(v)).protocol; return p === 'https:' || p === 'http:' ? null : 'Use an http:// or https:// address'; } catch { return 'Enter a full web address'; }
};
const dateOrRelative = (v: any) => {
  if (hasPlaceholder(v)) return null;
  const s = String(v).trim();
  if (/^\+\s*\d+(\.\d+)?\s*[a-zA-Z]*$/.test(s)) return null;
  return Number.isNaN(new Date(s).getTime()) ? 'Use a date such as 2026-12-31T09:00 or an offset such as +2d' : null;
};


const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const identifier = (v: any) => (hasPlaceholder(v) || IDENT_RE.test(String(v).trim()) ? null : 'Use letters, numbers and underscores, starting with a letter (for example ai_result)');
const targetVariableField = (dflt: string, required = false): ActionField => ({
  key: 'targetVariable', label: 'Save the result as', kind: 'text', required, placeholder: dflt,
  help: `Later steps read it as {{vars.${dflt}}}. Leave empty to use "${dflt}".`, validate: (v) => identifier(v)
});
const jsonText = (v: any, shape: 'object' | 'array', what: string) => {
  if (hasPlaceholder(v)) return null;
  try {
    const parsed = JSON.parse(String(v));
    const ok = shape === 'array' ? Array.isArray(parsed) : parsed && typeof parsed === 'object' && !Array.isArray(parsed);
    return ok ? null : `${what} must be a JSON ${shape}`;
  } catch { return `${what} is not valid JSON`; }
};
const memberList = (v: any) => {
  const items = list(v);
  if (items.length > 50) return 'At most 50 members';
  return items.every((i) => !i.includes('@') || EMAIL_RE.test(i) || hasPlaceholder(i)) ? null : 'One of the email addresses is not valid';
};
const METRIC_NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const CHANNEL_TYPES: ActionFieldOption[] = [
  { value: 'slack', label: 'Slack channel' }, { value: 'teams', label: 'Microsoft Teams channel' }, { value: 'conference', label: 'Conference bridge' }
];
const AI_MODELS: ActionFieldOption[] = [
  { value: 'default', label: 'Workspace default' }, { value: 'gpt-4', label: 'High accuracy' }, { value: 'gpt-3.5', label: 'Fast' }, { value: 'custom', label: 'Custom trained model' }
];
const webhookFields = (): ActionField[] => [
  { key: 'method', label: 'Method', kind: 'select', required: true, options: ['POST', 'GET', 'PUT', 'PATCH', 'DELETE'].map((m) => ({ value: m, label: m })) },
  { key: 'url', label: 'URL', kind: 'text', required: true, placeholder: 'https://api.example.com/hooks/tickets', validate: (v) => httpUrl(v) },
  { key: 'headers', label: 'Headers (JSON)', kind: 'textarea', placeholder: '{"Authorization": "Bearer ..."}', validate: (v) => jsonText(v, 'object', 'Headers') },
  { key: 'body', label: 'Body', kind: 'textarea', placeholder: 'Leave empty to send the ticket summary', showWhen: (c) => !['GET', 'DELETE'].includes(String(c.method || 'POST')) }
];

const duration: ActionField[] = [
  { key: 'duration', label: 'Wait for', kind: 'number', required: true, min: 0, placeholder: '2' },
  {
    key: 'unit', label: 'Unit', kind: 'select', required: true,
    options: [{ value: 'seconds', label: 'Seconds' }, { value: 'minutes', label: 'Minutes' }, { value: 'hours', label: 'Hours' }, { value: 'days', label: 'Days' }]
  }
];

export const ACTION_CATALOG: ActionDefinition[] = [
  // ------------------------------------------------------------------ communication
  {
    value: 'send_notification', label: 'Send notification', category: 'Communication',
    description: 'In-app, push, email, Slack, Teams, webhook or SMS notification, or all channels at once.',
    fields: [
      {
        key: 'channel', label: 'Channel', kind: 'select', required: true,
        options: [{ value: 'in_app', label: 'In-app' }, { value: 'push', label: 'Push (in-app and live pop-up)' }, { value: 'email', label: 'Email' }, { value: 'all', label: 'All channels' }, { value: 'slack', label: 'Slack webhook' }, { value: 'teams', label: 'Microsoft Teams webhook' }, { value: 'webhook', label: 'Generic webhook' }, { value: 'sms', label: 'SMS' }]
      },
      {
        key: 'recipients', label: 'Recipients', kind: 'text', required: true,
        placeholder: 'assignee, reporter, user@example.com',
        help: 'Comma separated. In-app, push and email: user ids, emails, "assignee" or "reporter". Slack/Teams/webhook: https:// webhook addresses. SMS: +15551234567. All channels: mix people, https:// webhook addresses and phone numbers; each one gets every channel that applies to it, and channels that are not configured are skipped and reported in the run.',
        validate: (v, cfg) => {
          const items = list(v);
          if (items.length > 20) return 'At most 20 recipients';
          if (['slack', 'teams', 'webhook'].includes(cfg.channel)) return items.every((i) => httpsUrl(i) === null) ? null : 'Enter https:// webhook addresses';
          if (cfg.channel === 'sms') return items.every((i) => E164_RE.test(i) || hasPlaceholder(i)) ? null : 'Use international numbers such as +15551234567';
          return null;
        }
      },
      { key: 'title', label: 'Title', kind: 'text', placeholder: 'Ticket updated: {{ticket.title}}', showWhen: (c) => ['in_app', 'email', 'push', 'all'].includes(c.channel || 'in_app') },
      { key: 'message', label: 'Message', kind: 'textarea', required: true, placeholder: 'Ticket {{ticket.id}} is now {{ticket.status}}' }
    ]
  },
  {
    value: 'send_email', label: 'Send email', category: 'Communication', description: 'Email to people or addresses.',
    fields: [
      {
        key: 'to', label: 'To', kind: 'text', required: true, placeholder: 'user@example.com, assignee',
        help: 'Email addresses, user ids, or "assignee" / "reporter".',
        validate: (v) => (list(v).length > 20 ? 'At most 20 recipients' : list(v).every((i) => EMAIL_RE.test(i) || !i.includes('@') || hasPlaceholder(i)) ? null : 'One of the email addresses is not valid')
      },
      { key: 'subject', label: 'Subject', kind: 'text', required: true, placeholder: 'Ticket updated: {{ticket.title}}' },
      { key: 'body', label: 'Body', kind: 'textarea', required: true, placeholder: 'Hello, ticket {{ticket.id}} was updated.' }
    ]
  },
  {
    value: 'send_sms', label: 'Send SMS', category: 'Communication', description: 'Text message through the workspace Twilio integration.',
    fields: [
      {
        key: 'to', label: 'Phone numbers', kind: 'text', required: true, placeholder: '+15551234567, +4915112345678',
        help: 'International format, up to 5 numbers. Needs the Twilio integration (Settings, Integrations).',
        validate: (v) => (list(v).length > 5 ? 'At most 5 numbers' : list(v).every((n) => E164_RE.test(n) || hasPlaceholder(n)) ? null : 'Use international numbers such as +15551234567')
      },
      { key: 'message', label: 'Message', kind: 'textarea', required: true, placeholder: 'Ticket {{ticket.id}} needs attention', max: 1500 }
    ]
  },
  {
    value: 'send_slack', label: 'Send Slack message', category: 'Communication', description: 'Post to a Slack incoming webhook.',
    fields: [
      { key: 'channel', label: 'Incoming webhook URL', kind: 'text', required: true, placeholder: 'https://hooks.slack.com/services/...', validate: (v) => httpsUrl(v) },
      { key: 'message', label: 'Message', kind: 'textarea', required: true, placeholder: 'New ticket: {{ticket.title}}' }
    ]
  },
  {
    value: 'send_teams', label: 'Send Teams message', category: 'Communication', description: 'Post to a Microsoft Teams incoming webhook.',
    fields: [
      { key: 'channel', label: 'Incoming webhook URL', kind: 'text', required: true, placeholder: 'https://example.webhook.office.com/...', validate: (v) => httpsUrl(v) },
      { key: 'message', label: 'Message', kind: 'textarea', required: true, placeholder: 'New ticket: {{ticket.title}}' }
    ]
  },

  // ------------------------------------------------------------------ ticket management
  {
    value: 'update_ticket', label: 'Update ticket field', category: 'Ticket management', description: 'Change status, priority, assignee, category, tags or due date.',
    fields: [
      {
        key: 'field', label: 'Field', kind: 'select', required: true,
        options: [{ value: 'status', label: 'Status' }, { value: 'priority', label: 'Priority' }, { value: 'assignee', label: 'Assignee' }, { value: 'category', label: 'Category' }, { value: 'tags', label: 'Tags' }, { value: 'due_date', label: 'Due date' }]
      },
      {
        key: 'value', label: 'New value', kind: 'text', required: true,
        help: 'Status: open, in_progress, waiting, resolved, closed, cancelled. Priority: low, medium, high, critical. Due date: a date or an offset like +48h.',
        validate: (v, cfg) => {
          if (hasPlaceholder(v)) return null;
          const s = String(v).trim().toLowerCase().replace(/[\s-]+/g, '_');
          if (cfg.field === 'status') return STATUSES.some((o) => o.value === s || (s === 'inprogress')) ? null : 'Use open, in_progress, waiting, resolved, closed or cancelled';
          if (cfg.field === 'priority') return PRIORITIES.some((o) => o.value === s) || s === 'urgent' ? null : 'Use low, medium, high or critical';
          if (cfg.field === 'due_date') return dateOrRelative(v);
          return null;
        }
      }
    ]
  },
  {
    value: 'update_custom_field', label: 'Update custom field', category: 'Ticket management', description: 'Set a custom field value on the ticket.',
    fields: [
      {
        key: 'customFieldKey', label: 'Custom field', kind: 'custom_field', required: true, placeholder: 'Field name or id',
        validate: (v) => checkCustomFieldKey(knownCustomFields(), v)
      },
      {
        key: 'value', label: 'New value', kind: 'custom_field_value', required: true,
        validate: (v, cfg) => checkCustomFieldStep(knownCustomFields(), cfg.customFieldKey, v)
      }
    ]
  },
  {
    value: 'add_tags', label: 'Add tags', category: 'Ticket management', description: 'Add (or replace) tags on the ticket.',
    fields: [
      { key: 'tags', label: 'Tags', kind: 'text', required: true, placeholder: 'vip, hardware', help: 'Comma separated, up to 20 tags per ticket.', validate: (v) => (list(v).length > 20 ? 'At most 20 tags' : null) },
      { key: 'replaceExisting', label: 'Replace existing tags', kind: 'boolean' }
    ]
  },
  {
    value: 'remove_tags', label: 'Remove tags', category: 'Ticket management', description: 'Remove tags from the ticket.',
    fields: [
      { key: 'tags', label: 'Tags to remove', kind: 'text', required: true, placeholder: 'waiting-on-customer, new', help: 'Comma separated. Tags the ticket does not have are ignored.', validate: (v) => (list(v).length > 20 ? 'At most 20 tags' : null) }
    ]
  },
  {
    value: 'add_comment', label: 'Add comment', category: 'Ticket management', description: 'Write a comment on the ticket.',
    fields: [
      { key: 'commentType', label: 'Visibility', kind: 'select', options: [{ value: 'internal', label: 'Internal note' }, { value: 'public', label: 'Public reply' }] },
      { key: 'comment', label: 'Comment', kind: 'textarea', required: true, placeholder: 'Escalated automatically after 4 hours without a reply', max: 10000 }
    ]
  },
  {
    value: 'create_ticket', label: 'Create ticket', category: 'Ticket management', description: 'Create a new ticket in this workspace.',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', required: true, placeholder: 'Follow up: {{ticket.title}}' },
      { key: 'description', label: 'Description', kind: 'textarea', placeholder: 'Defaults to the title' },
      { key: 'category', label: 'Category', kind: 'text', placeholder: 'General' },
      { key: 'priority', label: 'Priority', kind: 'select', options: PRIORITIES },
      { key: 'assignee', label: 'Assignee', kind: 'text', placeholder: 'user id or email (optional)' },
      { key: 'team', label: 'Team', kind: 'text', placeholder: 'team name or id (optional)' },
      { key: 'tags', label: 'Tags', kind: 'text', placeholder: 'comma separated' },
      { key: 'dueDate', label: 'Due', kind: 'text', placeholder: '+2d or 2026-12-31T09:00', validate: (v) => dateOrRelative(v) }
    ]
  },
  {
    value: 'create_subtask', label: 'Create sub-task', category: 'Ticket management', description: 'Create a ticket linked as a child of the current ticket.',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', required: true, placeholder: 'Replace the faulty cable' },
      { key: 'description', label: 'Description', kind: 'textarea' },
      { key: 'priority', label: 'Priority', kind: 'select', options: PRIORITIES, help: 'Defaults to the parent ticket priority.' },
      { key: 'assignee', label: 'Assignee', kind: 'text', placeholder: 'user id, email or "inherit"', help: '"inherit" uses the parent ticket assignee.' },
      { key: 'tags', label: 'Tags', kind: 'text' },
      { key: 'dueDate', label: 'Due', kind: 'text', placeholder: '+2d', validate: (v) => dateOrRelative(v) }
    ]
  },

  // ------------------------------------------------------------------ routing and escalation
  {
    value: 'assign_ticket', label: 'Assign ticket', category: 'Routing and escalation', description: 'Assign to a person, or pick an agent automatically.',
    fields: [
      {
        key: 'assignmentType', label: 'How', kind: 'select', required: true,
        options: [{ value: 'specific', label: 'A specific person' }, { value: 'least_busy', label: 'Least busy agent' }, { value: 'round_robin', label: 'Round robin' }, { value: 'skill_based', label: 'Best skill match' }, { value: 'team', label: 'Team (least busy member)' }]
      },
      { key: 'assignee', label: 'Assignee', kind: 'text', required: (c) => (c.assignmentType || 'specific') === 'specific', placeholder: 'user id, email, "reporter" or "unassigned"', showWhen: (c) => (c.assignmentType || 'specific') === 'specific' },
      { key: 'team', label: 'Team', kind: 'text', required: (c) => c.assignmentType === 'team', placeholder: 'team name or id', help: 'Optional for least busy, round robin and skill match: limits the choice to this team.', showWhen: (c) => (c.assignmentType || 'specific') !== 'specific' },
      { key: 'skills', label: 'Required skills', kind: 'text', placeholder: 'network, vpn', help: 'Defaults to the ticket category and tags.', showWhen: (c) => c.assignmentType === 'skill_based' }
    ]
  },
  {
    value: 'assign_team', label: 'Assign to team', category: 'Routing and escalation', description: 'Route the ticket to a team and pick the agent.',
    fields: [
      { key: 'team', label: 'Team', kind: 'text', required: true, placeholder: 'team name or id' },
      {
        key: 'strategy', label: 'Pick the agent by', kind: 'select', required: true,
        options: [{ value: 'least_busy', label: 'Least busy' }, { value: 'round_robin', label: 'Round robin' }, { value: 'skill_based', label: 'Skill match' }, { value: 'manager', label: 'Team manager' }, { value: 'queue', label: 'Team queue (no agent)' }]
      },
      { key: 'skills', label: 'Required skills', kind: 'text', placeholder: 'network, vpn', showWhen: (c) => c.strategy === 'skill_based' }
    ]
  },
  {
    value: 'escalate', label: 'Escalate ticket', category: 'Routing and escalation', description: 'Raise priority, reassign and notify.',
    fields: [
      { key: 'escalateTo', label: 'Escalate to', kind: 'text', placeholder: 'user id, email or "manager"', help: '"manager" uses the manager of the assignee team.' },
      { key: 'team', label: 'Or team manager of', kind: 'text', placeholder: 'team name or id' },
      { key: 'raisePriority', label: 'Raise priority one step', kind: 'boolean', default: true },
      { key: 'priority', label: 'Or set priority to', kind: 'select', options: PRIORITIES },
      {
        key: 'level', label: 'Escalation level', kind: 'select', options: ESCALATION_LEVEL_OPTIONS,
        help: 'Picks who the ticket goes to when no person or team is chosen above: a user with a matching job title (or the one set in the workspace escalation settings), otherwise the team manager (L1, L2) or a workspace admin (L3, L4). The level is saved on the ticket history.'
      },
      { key: 'reasonCode', label: 'Escalation reason', kind: 'select', options: ESCALATION_REASON_OPTIONS },
      { key: 'reason', label: 'Additional notes', kind: 'textarea', placeholder: 'Shown in the ticket history and the notification', max: 500 },
      { key: 'notify', label: 'Notify the new and previous assignee', kind: 'boolean', default: true },
      { key: 'notifyAll', label: 'Notify all stakeholders', kind: 'boolean', help: 'Also tells the requester and everyone watching the ticket, by in-app notification and email.' }
    ],
    validate: (cfg) => {
      const raise = cfg.raisePriority !== false;
      return !raise && !cfg.priority && !cfg.level && !String(cfg.escalateTo || '').trim() && !String(cfg.team || '').trim() ? ['Choose who to escalate to, an escalation level, or a priority change'] : [];
    }
  },
  {
    value: 'set_sla', label: 'Apply SLA policy', category: 'Routing and escalation', description: 'Link an SLA policy and set the due times.',
    fields: [
      { key: 'selection', label: 'Policy', kind: 'select', required: true, options: [{ value: 'auto', label: 'Automatic (matching priority and category)' }, { value: 'named', label: 'A specific policy' }] },
      { key: 'policyName', label: 'Policy name or id', kind: 'text', required: (c) => c.selection === 'named', showWhen: (c) => c.selection === 'named', placeholder: 'Gold support', help: 'The SLA service selects policies by priority and category, so the policy must apply to the ticket.' }
    ]
  },

  // ------------------------------------------------------------------ approvals and timing
  {
    value: 'approval_request', label: 'Request approval', category: 'Approvals and timing', description: 'Pause until someone approves or rejects.',
    fields: [
      { key: 'approvers', label: 'Approvers', kind: 'text', placeholder: 'user ids or emails (empty = tenant admins)', help: 'Any one of them can decide.' },
      { key: 'message', label: 'Message', kind: 'textarea', placeholder: 'What is being approved and why' },
      { key: 'timeoutHours', label: 'Time limit (hours)', kind: 'number', min: 1, max: 2160, placeholder: 'No limit' },
      { key: 'onTimeout', label: 'When it times out', kind: 'select', options: [{ value: 'reject', label: 'Treat as rejected' }, { value: 'approve', label: 'Treat as approved' }, { value: 'fail', label: 'Fail the workflow' }], showWhen: (c) => Boolean(c.timeoutHours) },
      { key: 'onReject', label: 'When rejected', kind: 'select', options: [{ value: 'stop', label: 'Stop this branch' }, { value: 'continue', label: 'Continue anyway' }, { value: 'fail', label: 'Fail the workflow' }] }
    ]
  },
  {
    value: 'wait', label: 'Wait', category: 'Approvals and timing', description: 'Pause for a while. Waits over one minute survive restarts.',
    fields: duration
  },
  {
    value: 'schedule_task', label: 'Wait until', category: 'Approvals and timing', description: 'Pause until a date and time (or an offset).',
    fields: [
      { key: 'runAt', label: 'Continue at', kind: 'text', required: true, placeholder: '2026-12-31T09:00 or +3d', validate: (v) => dateOrRelative(v), help: 'A date and time, or an offset from now such as +90m, +6h or +3d (up to a year).' }
    ]
  },

  // ------------------------------------------------------------------ knowledge and CMDB
  {
    value: 'kb_search', label: 'Suggest knowledge articles', category: 'AI and knowledge', description: 'Find published articles and attach them as an internal note.',
    fields: [
      { key: 'query', label: 'Search for', kind: 'text', placeholder: '{{ticket.title}}', help: 'Defaults to the ticket title.' },
      { key: 'limit', label: 'Articles', kind: 'number', min: 1, max: 10, placeholder: '3' },
      { key: 'attach', label: 'Attach as an internal comment', kind: 'boolean', default: true },
      { key: 'failIfNone', label: 'Fail when nothing matches', kind: 'boolean' }
    ]
  },
  {
    value: 'cmdb_link', label: 'Link configuration item', category: 'Configuration items', description: 'Link a CMDB item to the ticket.',
    fields: [
      { key: 'ciName', label: 'Item name or id', kind: 'text', required: true, placeholder: 'srv-web-01 or {{ticket.affected_service}}' },
      { key: 'linkType', label: 'Relation', kind: 'select', options: [{ value: 'affected', label: 'Affected' }, { value: 'related', label: 'Related' }, { value: 'caused_by', label: 'Caused by' }, { value: 'impacted', label: 'Impacted' }] }
    ]
  },

  // ------------------------------------------------------------------ integrations
  {
    value: 'webhook', label: 'Call a webhook', category: 'Integrations', description: 'Send an HTTP request to an external service.',
    fields: webhookFields()
  },
  {
    value: 'api_call', label: 'API call', category: 'Integrations', description: 'Call a REST API. Runs exactly like a webhook, with headers and a JSON body.',
    fields: webhookFields()
  },
  {
    value: 'data_transform', label: 'Transform data', category: 'Integrations',
    description: 'Extract, format, calculate, look up or map values into a variable. No code runs: it is a fixed set of operations.',
    fields: [
      {
        key: 'transformType', label: 'Transformation', kind: 'select', required: true,
        options: [
          { value: 'extract', label: 'Extract a field' }, { value: 'format', label: 'Format text' }, { value: 'calculate', label: 'Calculate a value' },
          { value: 'lookup', label: 'Look up a reference' }, { value: 'map', label: 'Map several values' }
        ]
      },
      {
        key: 'sourceField', label: 'Source field', kind: 'text', placeholder: '{{ticket.description}} or ticket.custom_fields.region',
        required: (c) => ['extract', 'lookup'].includes(c.transformType || 'extract'), showWhen: (c) => ['extract', 'lookup'].includes(c.transformType || 'extract'),
        help: 'A path into the ticket, trigger payload or earlier variables.'
      },
      { key: 'template', label: 'Template', kind: 'textarea', required: (c) => c.transformType === 'format', showWhen: (c) => c.transformType === 'format', placeholder: '[{{ticket.priority}}] {{ticket.title}}', max: 5000 },
      {
        key: 'expression', label: 'Expression', kind: 'text', required: (c) => c.transformType === 'calculate', showWhen: (c) => c.transformType === 'calculate', placeholder: 'ticket.custom_fields.hours * 60 + 15',
        help: 'Numbers, field paths and + - * / % with parentheses.',
        validate: (v) => (hasPlaceholder(v) || /^[A-Za-z0-9_.\s+\-*/%()]+$/.test(String(v)) ? null : 'Only numbers, field paths and + - * / % ( ) are allowed')
      },
      {
        key: 'lookupTable', label: 'Lookup table (JSON)', kind: 'code', required: (c) => c.transformType === 'lookup', showWhen: (c) => c.transformType === 'lookup', placeholder: '{"high": "P2", "critical": "P1"}',
        validate: (v) => jsonText(v, 'object', 'The lookup table')
      },
      { key: 'defaultValue', label: 'Value when nothing matches', kind: 'text', showWhen: (c) => c.transformType === 'lookup' },
      {
        key: 'mappings', label: 'Mappings (JSON)', kind: 'code', required: (c) => c.transformType === 'map', showWhen: (c) => c.transformType === 'map',
        placeholder: '[{"to": "summary", "template": "{{ticket.title}}"}, {"to": "owner", "from": "ticket.assigned_to"}]',
        help: 'Each entry has "to" and one of "from" (a path), "value" or "template".',
        validate: (v) => {
          const base = jsonText(v, 'array', 'Mappings');
          if (base || hasPlaceholder(v)) return base;
          const arr = JSON.parse(String(v));
          if (arr.length === 0) return 'Add at least one mapping';
          return arr.every((m: any) => m && typeof m === 'object' && typeof m.to === 'string' && m.to.trim() && ['from', 'value', 'template'].some((k) => k in m)) ? null : 'Every mapping needs "to" and one of "from", "value" or "template"';
        }
      },
      targetVariableField('transformed', true)
    ]
  },

  // ------------------------------------------------------------------ AI
  {
    value: 'ai_classify', label: 'AI classification', category: 'AI and knowledge',
    description: 'Predict the category, priority and tags of the ticket. Falls back to keyword rules when no AI model is configured.',
    fields: [
      { key: 'categories', label: 'Categories to choose from', kind: 'text', placeholder: 'Network, Hardware, Access', help: 'Comma separated. Empty uses your workspace categories.', validate: (v) => (list(v).length > 20 ? 'At most 20 categories' : list(v).some((c) => c.length > 50) ? 'A category can be at most 50 characters' : null) },
      { key: 'confidenceThreshold', label: 'Confidence needed (%)', kind: 'number', min: 0, max: 100, placeholder: '70', help: 'Below this the result is only saved as a variable, never applied.' },
      { key: 'autoApply', label: 'Apply the result to the ticket', kind: 'boolean', default: false },
      { key: 'model', label: 'Model', kind: 'select', options: AI_MODELS, help: 'The AI service picks the provider; this is a hint.' },
      targetVariableField('ai_classify')
    ]
  },
  {
    value: 'ai_suggest', label: 'AI suggestions', category: 'AI and knowledge',
    description: 'Draft a reply, a summary or next steps for the ticket. Falls back to templates when no AI model is configured.',
    fields: [
      {
        key: 'suggestionType', label: 'Suggest', kind: 'select', required: true,
        options: [{ value: 'reply', label: 'A reply to the customer' }, { value: 'summary', label: 'A summary of the ticket' }, { value: 'next_steps', label: 'Next steps for the agent' }, { value: 'categorize', label: 'A category and tags' }]
      },
      { key: 'attach', label: 'Add the suggestion as an internal comment', kind: 'boolean', default: true },
      targetVariableField('ai_suggest')
    ]
  },

  // ------------------------------------------------------------------ configuration items
  {
    value: 'cmdb_update', label: 'Update configuration item', category: 'Configuration items', description: 'Change the status, owner, maintenance window or notes of a CMDB item.',
    fields: [
      { key: 'itemType', label: 'Item type', kind: 'select', options: [{ value: 'server', label: 'Server' }, { value: 'application', label: 'Application' }, { value: 'database', label: 'Database' }, { value: 'network', label: 'Network device' }, { value: 'service', label: 'Business service' }] },
      { key: 'itemId', label: 'Item name or id', kind: 'text', required: true, placeholder: 'srv-web-01 or {{ticket.affected_service}}' },
      { key: 'field', label: 'Field to update', kind: 'select', required: true, options: [{ value: 'status', label: 'Status' }, { value: 'owner', label: 'Owner' }, { value: 'maintenance_window', label: 'Maintenance window' }, { value: 'notes', label: 'Notes' }] },
      { key: 'value', label: 'New value', kind: 'text', required: true, help: 'Status such as active, maintenance or retired. Owner: a user id or email. Maintenance window: a date such as 2026-12-31T22:00 or an offset like +2d.',
        validate: (v, cfg) => (cfg.field === 'maintenance_window' ? dateOrRelative(v) : null) }
    ]
  },

  // ------------------------------------------------------------------ analytics and documents
  {
    value: 'update_metrics', label: 'Update metrics', category: 'Analytics and documents', description: 'Record a counter, gauge or timer in workspace analytics.',
    fields: [
      { key: 'metricType', label: 'Metric type', kind: 'select', required: true, options: [{ value: 'counter', label: 'Counter (add to a total)' }, { value: 'gauge', label: 'Gauge (set a value)' }, { value: 'timer', label: 'Timer (record a duration in seconds)' }] },
      { key: 'metricName', label: 'Metric name', kind: 'text', required: true, placeholder: 'escalations_total', help: 'Letters, numbers, dots, dashes and underscores, up to 64 characters.', validate: (v) => (hasPlaceholder(v) || METRIC_NAME_RE.test(String(v).trim()) ? null : 'Use letters, numbers, dots, dashes and underscores (up to 64 characters)') },
      {
        key: 'value', label: 'Value', kind: 'text', required: (c) => (c.metricType || 'counter') !== 'counter', placeholder: '1',
        help: 'A number. A counter adds 1 when this is empty.',
        validate: (v) => (hasPlaceholder(v) || Number.isFinite(Number(v)) ? null : 'Enter a number')
      },
      {
        key: 'labels', label: 'Labels', kind: 'text', placeholder: 'queue=network, region={{ticket.category}}', help: 'key=value pairs, comma separated, up to 5.',
        validate: (v) => {
          const pairs = list(v);
          if (pairs.length > 5) return 'At most 5 labels';
          return pairs.every((p) => /^[A-Za-z0-9_.-]{1,32}=.{1,64}$/.test(p) || hasPlaceholder(p)) ? null : 'Write labels as key=value, for example queue=network';
        }
      }
    ]
  },
  {
    value: 'create_document', label: 'Generate document', category: 'Analytics and documents', description: 'Write an incident report, post-mortem, summary or timeline from the ticket and store it.',
    fields: [
      { key: 'docType', label: 'Document type', kind: 'select', required: true, options: [{ value: 'report', label: 'Incident report' }, { value: 'postmortem', label: 'Post-mortem' }, { value: 'summary', label: 'Resolution summary' }, { value: 'timeline', label: 'Timeline' }] },
      { key: 'title', label: 'Title', kind: 'text', placeholder: 'Incident report: {{ticket.title}}', max: 200 },
      { key: 'template', label: 'Template', kind: 'textarea', rows: 6, placeholder: 'Leave empty to generate the document from the ticket and its history', help: 'Optional body text. {{placeholders}} are filled in.', max: 20000 },
      {
        key: 'storage', label: 'Store in', kind: 'select', required: true,
        options: [
          { value: 'ticket', label: 'The ticket (internal comment)' },
          { value: 'kb', label: 'Knowledge base (draft article)' },
          { value: 'docs', label: 'Documentation service (workspace documents)' },
          { value: 'confluence', label: 'Confluence page' },
          { value: 'sharepoint', label: 'SharePoint file' }
        ],
        help: 'Confluence and SharePoint work once you connect them in Settings, Integrations. If one is not connected, the run fails and tells you to connect it first.'
      },
      { key: 'spaceKey', label: 'Confluence space key', kind: 'text', placeholder: 'Uses the default space of the integration', max: 255, showWhen: (c) => c.storage === 'confluence', help: 'Connect Confluence in Settings, Integrations first.' },
      { key: 'folder', label: 'SharePoint folder', kind: 'text', placeholder: 'Uses the folder of the integration', max: 255, showWhen: (c) => c.storage === 'sharepoint', help: 'Connect SharePoint in Settings, Integrations first. Saved as a Markdown file.' },
      targetVariableField('document')
    ]
  },
  {
    value: 'send_survey', label: 'Send survey', category: 'Analytics and documents', description: 'Email a satisfaction survey with a secure response link.',
    fields: [
      { key: 'template', label: 'Survey', kind: 'select', required: true, options: [{ value: 'csat', label: 'CSAT (customer satisfaction)' }, { value: 'nps', label: 'NPS (net promoter score)' }, { value: 'ces', label: 'CES (customer effort score)' }, { value: 'custom', label: 'Custom survey' }] },
      {
        key: 'recipient', label: 'Send to', kind: 'text', placeholder: 'reporter', help: 'Empty or "reporter" sends to the ticket requester. Otherwise an email address or user id.',
        validate: (v) => { const s = String(v).trim(); return !s.includes('@') || EMAIL_RE.test(s) || hasPlaceholder(s) ? null : 'The email address is not valid'; }
      },
      { key: 'delay', label: 'Send', kind: 'select', options: [{ value: '0', label: 'Immediately' }, { value: '1h', label: 'After 1 hour' }, { value: '24h', label: 'After 24 hours' }, { value: '48h', label: 'After 48 hours' }, { value: '7d', label: 'After 7 days' }], help: 'Delays survive restarts.' },
      { key: 'subject', label: 'Email subject', kind: 'text', placeholder: 'How did we do on {{ticket.title}}?', max: 200 },
      { key: 'question', label: 'Question', kind: 'textarea', required: (c) => c.template === 'custom', placeholder: 'How easy was it to get your problem solved?', max: 500, help: 'Wording shown above the answer buttons.' }
    ]
  },

  // ------------------------------------------------------------------ channels
  {
    value: 'create_channel', label: 'Create communication channel', category: 'Communication', description: 'Open a Slack channel, Teams channel or conference bridge for the ticket.',
    fields: [
      { key: 'channelType', label: 'Channel type', kind: 'select', required: true, options: CHANNEL_TYPES },
      { key: 'namePattern', label: 'Channel name', kind: 'text', required: true, placeholder: 'inc-{{ticket.id}}', max: 80, help: 'Placeholders are filled in. The name is adjusted to the rules of the platform (lowercase, no spaces).' },
      { key: 'members', label: 'Initial members', kind: 'text', placeholder: 'assignee, ops@example.com', help: 'Comma separated emails or user ids, up to 50.', validate: (v) => memberList(v) },
      { key: 'announce', label: 'Add the channel link to the ticket as an internal comment', kind: 'boolean', default: true },
      targetVariableField('channel')
    ]
  },
  {
    value: 'archive_channel', label: 'Archive channel', category: 'Communication', description: 'Archive a channel opened earlier, and optionally copy its messages to the ticket.',
    fields: [
      { key: 'channelType', label: 'Channel type', kind: 'select', required: true, options: CHANNEL_TYPES },
      { key: 'channelId', label: 'Channel id or name', kind: 'text', placeholder: 'Empty = the channel created earlier in this run', help: 'Slack channel id such as C0123456 or the channel name.' },
      { key: 'exportHistory', label: 'Copy the chat history to the ticket', kind: 'boolean', default: true }
    ]
  },

  // ------------------------------------------------------------------ integrations
  {
    value: 'mcp_call_tool', label: 'Call MCP tool', category: 'Integrations',
    description: 'Run a tool on a connected MCP server and use the result in this workflow. Servers are added under Integrations, MCP servers.',
    fields: [
      { key: 'serverId', label: 'MCP server', kind: 'mcp_server', required: true },
      { key: 'toolName', label: 'Tool', kind: 'mcp_tool', required: true },
      { key: 'arguments', label: 'Tool arguments', kind: 'mcp_arguments' },
      { key: 'saveToNote', label: 'Add the result to the ticket as an internal note', kind: 'boolean', default: false },
      {
        key: 'targetVariable', label: 'Also save the result as', kind: 'text', placeholder: 'order_info',
        help: 'Optional. Later steps read {{vars.order_info.text}}. Leave empty to keep the result only in the note.', validate: (v) => identifier(v)
      }
    ],
    // required tool arguments are known once the form has loaded the tool's schema
    validate: (cfg) => { const msg = validateSavedArguments(cfg.serverId, cfg.toolName, cfg.arguments); return msg ? [msg] : []; }
  },

  // ------------------------------------------------------------------ advanced
  {
    value: 'custom_script', label: 'Run custom script', category: 'Advanced',
    description: 'Run a short JavaScript snippet in a locked-down sandbox. A workspace admin must enable scripts first.',
    fields: [
      {
        key: 'script', label: 'Script', kind: 'code', required: true, rows: 10, max: 20000,
        placeholder: "// ticket, vars, trigger and payload are available (read-only copies)\nreturn { urgent: ticket.priority === 'critical' };",
        help: 'No require, process, network or timers. Return a value to save it as a variable.'
      },
      { key: 'timeoutMs', label: 'Time limit (milliseconds)', kind: 'number', min: 50, max: 5000, placeholder: '1000' },
      targetVariableField('script_result')
    ]
  }
];

/** Older workflows saved the same implementation under other names. */
const ALIASES: Record<string, string> = { delay: 'wait', assign_to: 'assign_ticket', assign: 'assign_ticket', add_tag: 'add_tags', remove_tag: 'remove_tags' };
/**
 * Actions the older drag-and-drop builders and templates saved with a single "value": they open (and run) as the
 * full action that does the same thing.
 */
const LEGACY_ACTIONS: Record<string, { actionType: string; map: (v: ActionConfigValues) => ActionConfigValues }> = {
  update_status: { actionType: 'update_ticket', map: ({ value, ...r }) => ({ ...r, field: 'status', value }) },
  set_status: { actionType: 'update_ticket', map: ({ value, ...r }) => ({ ...r, field: 'status', value }) },
  change_priority: { actionType: 'update_ticket', map: ({ value, ...r }) => ({ ...r, field: 'priority', value }) },
  set_priority: { actionType: 'update_ticket', map: ({ value, ...r }) => ({ ...r, field: 'priority', value }) },
  assign: { actionType: 'assign_ticket', map: ({ value, ...r }) => ({ assignmentType: 'specific', ...r, ...(r.assignee || value === undefined ? {} : { assignee: value }) }) },
  assign_to: { actionType: 'assign_ticket', map: ({ value, ...r }) => ({ assignmentType: 'specific', ...r, ...(r.assignee || value === undefined ? {} : { assignee: value }) }) },
  send_email: { actionType: 'send_email', map: ({ value, ...r }) => ({ ...r, ...(r.to || value === undefined ? {} : { to: value }) }) },
  add_tag: { actionType: 'add_tags', map: ({ value, ...r }) => ({ ...r, ...(r.tags || value === undefined ? {} : { tags: value }) }) }
};

export const canonicalActionType = (value?: string): string => (value ? ALIASES[value] || value : '');

export const getActionDefinition = (value?: string): ActionDefinition | undefined => ACTION_CATALOG.find((a) => a.value === canonicalActionType(value));

/** Defaults the engine applies when a field is empty, so the form shows what will really happen. */
export const defaultActionConfig = (value: string): ActionConfigValues => {
  switch (value) {
    case 'send_notification': return { channel: 'in_app' };
    case 'add_comment': return { commentType: 'internal' };
    case 'assign_ticket': return { assignmentType: 'specific' };
    case 'assign_team': return { strategy: 'least_busy' };
    case 'escalate': return { raisePriority: true, notify: true, level: 'L2', reasonCode: 'sla_breach', notifyAll: true };
    case 'set_sla': return { selection: 'auto' };
    case 'approval_request': return { onReject: 'stop' };
    case 'wait': return { duration: 5, unit: 'minutes' };
    case 'kb_search': return { attach: true, limit: 3 };
    case 'cmdb_link': return { linkType: 'affected' };
    case 'webhook': case 'api_call': return { method: 'POST' };
    case 'data_transform': return { transformType: 'extract' };
    case 'ai_classify': return { confidenceThreshold: 70, autoApply: false, model: 'default' };
    case 'ai_suggest': return { suggestionType: 'reply', attach: true };
    case 'cmdb_update': return { itemType: 'server', field: 'status' };
    case 'update_metrics': return { metricType: 'counter' };
    case 'create_document': return { docType: 'report', storage: 'ticket' };
    case 'send_survey': return { template: 'csat', delay: '0' };
    case 'create_channel': return { channelType: 'slack', announce: true };
    case 'archive_channel': return { channelType: 'slack', exportHistory: true };
    case 'custom_script': return { timeoutMs: 1000 };
    case 'mcp_call_tool': return { saveToNote: false };
    default: return {};
  }
};

const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

/** Validation errors by field key (and `_form` for cross-field problems). Empty object = valid. */
export function validateActionConfig(actionType: string | undefined, cfg: ActionConfigValues | undefined): Record<string, string> {
  const def = getActionDefinition(actionType);
  if (!def) return { _form: actionType ? `"${actionType}" is not an action the workflow engine can run` : 'Choose an action type' };
  const values = cfg || {};
  const errors: Record<string, string> = {};
  for (const f of def.fields) {
    if (f.showWhen && !f.showWhen(values)) continue;
    const required = typeof f.required === 'function' ? f.required(values) : Boolean(f.required);
    const v = values[f.key];
    if (isEmpty(v)) {
      if (required) errors[f.key] = `${f.label} is required`;
      continue;
    }
    if (f.kind === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n)) { errors[f.key] = `${f.label} must be a number`; continue; }
      if (f.min !== undefined && n < f.min) { errors[f.key] = `${f.label} must be at least ${f.min}`; continue; }
      if (f.max !== undefined && n > f.max) { errors[f.key] = `${f.label} must be at most ${f.max}`; continue; }
    }
    if ((f.kind === 'text' || f.kind === 'textarea' || f.kind === 'code') && f.max && String(v).length > f.max) { errors[f.key] = `${f.label} can be at most ${f.max} characters`; continue; }
    if (f.kind === 'select' && f.options && !f.options.some((o) => o.value === String(v))) { errors[f.key] = `Choose a valid ${f.label.toLowerCase()}`; continue; }
    const msg = f.validate ? f.validate(v, values) : null;
    if (msg) errors[f.key] = msg;
  }
  const extra = def.validate ? def.validate(values) : [];
  if (extra.length) errors._form = extra[0];
  return errors;
}

/** One line for the node card. */
export function summarizeAction(actionType: string | undefined, cfg: ActionConfigValues | undefined): string {
  const c = cfg || {};
  const t = canonicalActionType(actionType);
  const clip = (s: unknown, n = 36) => { const x = String(s ?? '').trim(); return x.length > n ? `${x.slice(0, n - 1)}...` : x; };
  switch (t) {
    case 'send_notification': return c.recipients ? `${c.channel || 'in_app'} to ${clip(c.recipients)}` : '';
    case 'send_email': case 'send_sms': return c.to ? `To ${clip(c.to)}` : '';
    case 'send_slack': case 'send_teams': return c.message ? clip(c.message) : '';
    case 'update_ticket': return c.field && c.value ? `${c.field} = ${clip(c.value)}` : '';
    case 'add_tags': return clip(c.tags);
    case 'remove_tags': return clip(c.tags);
    case 'add_comment': return clip(c.comment);
    case 'create_ticket': case 'create_subtask': return clip(c.title);
    case 'assign_ticket': return `${(c.assignmentType || 'specific').replace('_', ' ')}${c.assignee ? `: ${clip(c.assignee, 24)}` : c.team ? `: ${clip(c.team, 24)}` : ''}`;
    case 'assign_team': return c.team ? `${clip(c.team, 24)} (${String(c.strategy || 'least_busy').replace('_', ' ')})` : '';
    case 'escalate': {
      const lvl = c.level ? `${c.level}: ` : '';
      return c.escalateTo ? `${lvl}To ${clip(c.escalateTo)}` : c.team ? `${lvl}Manager of ${clip(c.team)}` : c.level ? `${c.level} ${ESCALATION_LEVEL_OPTIONS.find((o) => o.value === c.level)?.label.split(' - ')[1]?.toLowerCase() || ''}`.trim() : 'Raise priority';
    }
    case 'set_sla': return c.selection === 'named' ? clip(c.policyName) : 'Automatic policy';
    case 'approval_request': return c.timeoutHours ? `Within ${c.timeoutHours}h` : 'Waits for a decision';
    case 'wait': return c.duration ? `${c.duration} ${c.unit || 'minutes'}` : '';
    case 'schedule_task': return clip(c.runAt);
    case 'kb_search': return clip(c.query || 'ticket title');
    case 'cmdb_link': return clip(c.ciName);
    case 'webhook': case 'api_call': return c.url ? `${c.method || 'POST'} ${clip(c.url, 28)}` : '';
    case 'data_transform': return c.targetVariable ? `${c.transformType || 'extract'} to ${clip(c.targetVariable, 20)}` : '';
    case 'ai_classify': return `Confidence ${c.confidenceThreshold ?? 70}%${c.autoApply ? ', applied' : ''}`;
    case 'ai_suggest': return String(c.suggestionType || 'reply').replace('_', ' ');
    case 'cmdb_update': return c.itemId ? `${clip(c.itemId, 18)}: ${c.field || 'status'} = ${clip(c.value, 14)}` : '';
    case 'update_metrics': return c.metricName ? `${c.metricType || 'counter'} ${clip(c.metricName, 28)}` : '';
    case 'create_document': return `${String(c.docType || 'report').replace('postmortem', 'post-mortem')} in ${c.storage || 'ticket'}`;
    case 'send_survey': return `${String(c.template || 'csat').toUpperCase()}${c.delay && c.delay !== '0' ? ` after ${c.delay}` : ''}`;
    case 'create_channel': return c.namePattern ? `${c.channelType || 'slack'}: ${clip(c.namePattern, 24)}` : '';
    case 'archive_channel': return c.channelId ? `${c.channelType || 'slack'}: ${clip(c.channelId, 24)}` : `${c.channelType || 'slack'}: channel from this run`;
    case 'custom_script': return c.script ? `${String(c.script).split('\n').length} line script` : '';
    case 'mcp_call_tool': return c.toolName ? `${clip(c.toolName, 24)}${c.saveToNote ? ', note' : ''}${c.targetVariable ? `, ${clip(c.targetVariable, 16)}` : ''}` : '';
    default: return '';
  }
}

/** Read the (possibly nested) config of an action node the way the engine does. */
export function readActionConfig(raw: any): { actionType: string; values: ActionConfigValues; name: string } {
  const r = raw && typeof raw === 'object' ? raw : {};
  const nested = r.config && typeof r.config === 'object' && !Array.isArray(r.config) ? r.config : {};
  const { actionType, name, description: _d, config: _c, ...rest } = r;
  const type = canonicalActionType(actionType || 'send_notification');
  const values = { ...rest, ...nested };
  const legacy = LEGACY_ACTIONS[String(actionType || '').trim().toLowerCase()];
  if (legacy) return { actionType: legacy.actionType, values: legacy.map(values), name: typeof name === 'string' ? name : '' };
  return { actionType: type, values, name: typeof name === 'string' ? name : '' };
}

/** For set_sla the form speaks of "selection"; the engine wants `auto` or a policy. */
export function toEngineConfig(actionType: string, values: ActionConfigValues): ActionConfigValues {
  const out: ActionConfigValues = {};
  for (const [k, v] of Object.entries(values)) if (!isEmpty(v) && v !== false || typeof v === 'boolean') out[k] = v;
  if (actionType === 'set_sla') {
    if (values.selection === 'auto') { out.auto = true; delete out.policyName; delete out.policyId; } else { delete out.auto; }
    delete out.selection;
  }
  if (actionType === 'send_notification') {
    out.notificationType = out.channel;
  }
  if (actionType === 'assign_ticket' && out.assignmentType === 'specific') delete out.team;
  return out;
}

/** Inverse of toEngineConfig for editing. */
export function fromEngineConfig(actionType: string, values: ActionConfigValues): ActionConfigValues {
  const out = { ...values };
  if (actionType === 'set_sla') {
    out.selection = out.auto === true || out.auto === 'true' ? 'auto' : (out.policyName || out.policyId || out.policy) ? 'named' : 'auto';
    if (!out.policyName && (out.policyId || out.policy)) out.policyName = out.policyId || out.policy;
  }
  if (actionType === 'send_notification' && !out.channel && out.notificationType) out.channel = out.notificationType;
  if (actionType === 'escalate') {
    // workflows saved by the old builder stored the reason code in `reason` and the free text in `notes`
    if (!out.reasonCode && ESCALATION_REASON_CODES.includes(String(out.reason))) { out.reasonCode = out.reason; out.reason = out.notes || ''; delete out.notes; }
    else if (out.notes) { out.reason = [out.reason, out.notes].filter(Boolean).join('\n'); delete out.notes; }
  }
  return out;
}

/**
 * Check every node of a canvas before it is saved or tested. Returns human readable problems
 * ("Escalate ticket: Escalate to is required"). Only actions and node settings the engine understands pass.
 */
export function validateWorkflowNodes(nodes: Array<{ id: string; type?: string; data?: any }>): string[] {
  const problems: string[] = [];
  for (const n of nodes) {
    const label = n.data?.label || n.type || n.id;
    if (n.type === 'action') {
      const { actionType, values } = readActionConfig(n.data?.config);
      const errors = validateActionConfig(actionType, fromEngineConfig(actionType, values));
      for (const msg of Object.values(errors)) problems.push(`${label}: ${msg}`);
    }
  }
  return problems;
}
