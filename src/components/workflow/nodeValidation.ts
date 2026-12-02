/**
 * Settings checks for the non-action nodes (trigger, condition, delay), plus a whole-canvas check that also
 * runs the action catalog validation. Messages are written for the person editing the workflow.
 */

import { readActionConfig, fromEngineConfig, validateActionConfig } from './actionCatalog';

type Cfg = Record<string, any>;

export const SUPPORTED_TRIGGER_TYPES = [
  { value: 'ticket_created', label: 'Ticket created' },
  { value: 'ticket_updated', label: 'Ticket updated' },
  { value: 'status_changed', label: 'Status changed' },
  { value: 'priority_changed', label: 'Priority changed' },
  { value: 'user_assigned', label: 'Ticket assigned' },
  { value: 'ticket_closed', label: 'Ticket closed' },
  { value: 'assignee_changed', label: 'Assignee changed' },
  { value: 'comment_added', label: 'Comment added' },
  { value: 'customer_tier_changed', label: 'Customer tier changed' },
  { value: 'sla_breach', label: 'SLA breach' },
  { value: 'escalation_due', label: 'Escalation due' },
  { value: 'schedule', label: 'On a schedule' },
  { value: 'webhook', label: 'Incoming webhook' },
  { value: 'api_call', label: 'API call' },
  { value: 'manual', label: 'Run manually' }
];

/** Triggers raised by comments, assignment and tier changes (ticket-service) and by SLA breaches and escalations (sla-service). */
export const DOMAIN_TRIGGER_TYPES = ['comment_added', 'assignee_changed', 'customer_tier_changed', 'sla_breach', 'escalation_due'] as const;
export const isDomainTrigger = (type: unknown): boolean => (DOMAIN_TRIGGER_TYPES as readonly string[]).includes(String(type));

export const CUSTOMER_TIER_OPTIONS = [
  { value: 'enterprise', label: 'Enterprise' },
  { value: 'premium', label: 'Premium' },
  { value: 'standard', label: 'Standard' },
  { value: 'basic', label: 'Basic' },
  { value: 'trial', label: 'Trial' }
];
export const SLA_BREACH_TYPE_OPTIONS = [
  { value: 'first_response', label: 'First response missed' },
  { value: 'resolution', label: 'Resolution missed' }
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TICKET_STATUS_VALUES = ['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled'];
const TICKET_PRIORITY_VALUES = ['low', 'medium', 'high', 'critical'];

/** Settings of comment / assignee / tier / SLA triggers. Empty or "any" means no restriction. */
export function validateDomainTriggerConfig(c: Cfg): string | null {
  const type = c.triggerType;
  const any = (v: unknown) => blank(v) || String(v).toLowerCase() === 'any';
  const f = c.ticketFilter && typeof c.ticketFilter === 'object' ? c.ticketFilter : {};
  const statuses = Array.isArray(f.statuses) ? f.statuses : [];
  if (statuses.some((s: string) => !TICKET_STATUS_VALUES.includes(s))) return 'Choose valid ticket statuses';
  const priorities = Array.isArray(f.priorities) ? f.priorities : [];
  if (priorities.some((p: string) => !TICKET_PRIORITY_VALUES.includes(p))) return 'Choose valid ticket priorities';
  const tiers = Array.isArray(f.customerTiers) ? f.customerTiers : [];
  if (tiers.some((t: string) => !CUSTOMER_TIER_OPTIONS.some((o) => o.value === t))) return 'Choose valid customer tiers';
  if (!blank(f.category) && String(f.category).length > 100) return 'The category can be at most 100 characters';

  switch (type) {
    case 'comment_added':
      if (!any(c.commentVisibility) && !['public', 'internal'].includes(c.commentVisibility)) return 'Choose public replies, internal notes or both';
      if (!any(c.commentAuthor) && !['requester', 'staff'].includes(c.commentAuthor)) return 'Choose who wrote the comment';
      if (!blank(c.containsText) && String(c.containsText).length > 200) return 'The text to look for can be at most 200 characters';
      return null;
    case 'assignee_changed':
      for (const [key, label] of [['toAssignee', 'new'], ['fromAssignee', 'previous']] as const) {
        const v = c[key];
        if (any(v) || ['unassigned', 'assigned'].includes(String(v))) continue;
        if (!UUID.test(String(v))) return `Choose the ${label} assignee from the list`;
      }
      return null;
    case 'customer_tier_changed':
      for (const [key, label] of [['toTier', 'new'], ['fromTier', 'previous']] as const) {
        const v = c[key];
        if (!any(v) && !CUSTOMER_TIER_OPTIONS.some((o) => o.value === v)) return `Choose a valid ${label} tier`;
      }
      return null;
    case 'sla_breach': {
      const types = Array.isArray(c.breachTypes) ? c.breachTypes : [];
      if (types.some((t: string) => !SLA_BREACH_TYPE_OPTIONS.some((o) => o.value === t))) return 'Choose which SLA targets to react to';
      return null;
    }
    default:
      return null;
  }
}

/** Only the settings that belong to the chosen domain trigger, without empty or "any" values (what gets saved). */
export function cleanDomainTriggerConfig(c: Cfg): Cfg {
  const out: Cfg = { triggerType: c.triggerType };
  const any = (v: unknown) => blank(v) || String(v).toLowerCase() === 'any';
  const put = (k: string) => { if (!any(c[k])) out[k] = typeof c[k] === 'string' ? c[k].trim() : c[k]; };
  switch (c.triggerType) {
    case 'comment_added': put('commentVisibility'); put('commentAuthor'); if (!blank(c.containsText)) out.containsText = String(c.containsText).trim(); break;
    case 'assignee_changed': put('toAssignee'); put('fromAssignee'); break;
    case 'customer_tier_changed': put('toTier'); put('fromTier'); break;
    case 'sla_breach': if (Array.isArray(c.breachTypes) && c.breachTypes.length) out.breachTypes = c.breachTypes; break;
    default: break;
  }
  const f = c.ticketFilter || {};
  const filter: Cfg = {};
  if (f.statuses?.length) filter.statuses = f.statuses;
  if (f.priorities?.length) filter.priorities = f.priorities;
  if (f.customerTiers?.length) filter.customerTiers = f.customerTiers;
  if (f.unassigned) filter.unassigned = true;
  if (!blank(f.category)) filter.category = String(f.category).trim();
  if (Object.keys(filter).length) out.ticketFilter = filter;
  return out;
}

export const VALIDATION_RULE_OPTIONS = [
  { value: 'required', label: 'Is filled in' },
  { value: 'email', label: 'Is an email address' },
  { value: 'url', label: 'Is a web address' },
  { value: 'phone', label: 'Is a phone number' },
  { value: 'number', label: 'Is a number' },
  { value: 'integer', label: 'Is a whole number' },
  { value: 'date', label: 'Is a date' },
  { value: 'uuid', label: 'Is a UUID' },
  { value: 'regex', label: 'Matches a pattern' },
  { value: 'min_length', label: 'Has at least N characters' },
  { value: 'max_length', label: 'Has at most N characters' },
  { value: 'min', label: 'Is at least (number)' },
  { value: 'max', label: 'Is at most (number)' },
  { value: 'one_of', label: 'Is one of a list' }
];

const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;
const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

export function validateConditionConfig(cfg: Cfg | undefined): string | null {
  const c = cfg || {};
  const type = c.conditionType || 'simple';
  switch (type) {
    case 'simple':
    case 'advanced':
      if (c.field && c.operator) return null;
      return blank(c.condition) ? 'Enter the condition to check' : null;
    case 'field_comparison':
      if (blank(c.field)) return 'Choose the field to compare';
      if (blank(c.operator)) return 'Choose how to compare it';
      if (!['is_empty', 'is_not_empty'].includes(c.operator) && blank(c.value)) return 'Enter the value to compare with';
      return null;
    case 'list_check':
      if (blank(c.field)) return 'Choose the field to check';
      if ((!Array.isArray(c.listItems) || c.listItems.length === 0) && blank(c.listSourceUrl)) return 'Add list items or a web address that returns a list';
      return null;
    case 'api_check':
      if (blank(c.apiUrl)) return 'Enter the web address to call';
      if (!/^https?:\/\//i.test(String(c.apiUrl)) && !/\{\{/.test(String(c.apiUrl))) return 'The address must start with http:// or https://';
      return null;
    case 'data_validation': {
      const rules = Array.isArray(c.validationRules) ? c.validationRules : [];
      if (rules.length === 0) return 'Add at least one rule';
      for (const [i, r] of rules.entries()) {
        if (blank(r?.field)) return `Rule ${i + 1}: choose a field`;
        if (blank(r?.rule)) return `Rule ${i + 1}: choose a check`;
        if (['regex', 'min_length', 'max_length', 'min', 'max', 'one_of'].includes(r.rule) && blank(r.value)) return `Rule ${i + 1}: enter a value`;
        if (['min_length', 'max_length', 'min', 'max'].includes(r.rule) && !Number.isFinite(Number(r.value))) return `Rule ${i + 1}: the value must be a number`;
      }
      return null;
    }
    case 'time_based': {
      const mode = c.timeMode || 'business_hours';
      if (mode === 'business_hours') {
        const start = c.businessHoursStart || '09:00';
        const end = c.businessHoursEnd || '17:00';
        if (!HHMM.test(start) || !HHMM.test(end)) return 'Enter the opening and closing time';
        if (start.padStart(5, '0') >= end.padStart(5, '0')) return 'Closing time must be after opening time';
        if (Array.isArray(c.businessDays) && c.businessDays.length === 0) return 'Choose at least one business day';
        return null;
      }
      if (mode === 'ticket_age') return Number(c.duration) > 0 ? null : 'Enter how old the ticket must be';
      if (mode === 'date_compare') return null;
      return 'Choose what to check';
    }
    default:
      return `"${type}" is not a condition the workflow engine can evaluate`;
  }
}

export function validateDelayConfig(cfg: Cfg | undefined): string | null {
  const c = cfg || {};
  const n = Number(c.duration);
  if (!Number.isFinite(n) || n < 0) return 'Enter how long to wait';
  const unit = c.unit || 'seconds';
  const ms = n * ({ ms: 1, seconds: 1000, minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000 } as Record<string, number>)[unit];
  if (!ms && ms !== 0) return 'Choose a unit';
  if (ms > 366 * 86_400_000) return 'Waits can be at most one year';
  return null;
}

export function validateTriggerConfig(cfg: Cfg | undefined): string | null {
  const c = cfg || {};
  const type = c.triggerType || 'ticket_created';
  if (!SUPPORTED_TRIGGER_TYPES.some((t) => t.value === type)) return `"${type}" is not a trigger the workflow engine fires`;
  if (isDomainTrigger(type)) return validateDomainTriggerConfig(c);
  if (type !== 'schedule') return null;
  return validateScheduleConfig(c);
}

const CRON_FIELD = /^(\*|\d+(-\d+)?|[a-zA-Z]{3}(-[a-zA-Z]{3})?)(\/\d+)?(,(\*|\d+(-\d+)?|[a-zA-Z]{3}(-[a-zA-Z]{3})?)(\/\d+)?)*$/;

export function validateScheduleConfig(c: Cfg): string | null {
  const kind = c.scheduleType || (c.schedule ? 'cron' : 'interval');
  if (kind === 'interval') {
    const n = Number(c.intervalMinutes);
    return Number.isInteger(n) && n >= 1 && n <= 10080 ? null : 'Enter a whole number of minutes between 1 and 10080';
  }
  if (kind === 'daily') return HHMM.test(String(c.dailyTime || '')) ? null : 'Enter the time of day as HH:MM';
  const expr = String(c.cronExpression ?? c.schedule ?? '').trim();
  if (!expr) return 'Enter a cron expression';
  const parts = expr.split(/\s+/);
  if (parts.length !== 5) return 'A cron expression has 5 fields: minute hour day-of-month month day-of-week';
  if (!parts.every((p) => CRON_FIELD.test(p))) return 'One of the cron fields is not valid';
  if (c.timezone && !isKnownTimeZone(String(c.timezone))) return `Unknown time zone "${c.timezone}"`;
  return null;
}

function isKnownTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

/**
 * Everything wrong with a canvas, as readable sentences. Empty array = good to save / test.
 * (Structure rules such as "one trigger" live in the canvas itself.)
 */
export function validateCanvasSettings(nodes: Array<{ id: string; type?: string; data?: any }>): string[] {
  const problems: string[] = [];
  for (const n of nodes) {
    const label = n.data?.label || n.type || n.id;
    const cfg = n.data?.config;
    if (n.type === 'action') {
      const { actionType, values } = readActionConfig(cfg);
      for (const msg of Object.values(validateActionConfig(actionType, fromEngineConfig(actionType, values)))) problems.push(`${label}: ${msg}`);
    } else if (n.type === 'condition') {
      const m = validateConditionConfig(cfg);
      if (m) problems.push(`${label}: ${m}`);
    } else if (n.type === 'delay') {
      const m = validateDelayConfig(cfg);
      if (m) problems.push(`${label}: ${m}`);
    } else if (n.type === 'trigger') {
      const m = validateTriggerConfig(cfg);
      if (m) problems.push(`${label}: ${m}`);
    }
  }
  return problems;
}
