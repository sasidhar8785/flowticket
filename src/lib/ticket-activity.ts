import type { TicketActivity } from '@/services/ticketService';
import { ticketPriorityLabel, ticketStatusLabel } from '@/lib/ticket-meta';
import { decodeSanitized, formatHistoryValue } from '@/lib/customFieldValues';

export type ActivityKind =
  | 'created' | 'status' | 'priority' | 'assignee' | 'category' | 'edit' | 'comment' | 'internal-note'
  | 'attachment' | 'workflow' | 'other';

export interface ActivityDescription {
  kind: ActivityKind;
  /** One sentence, sentence case, without the actor ("Status changed from Open to In progress") */
  title: string;
  /** "by Ann Agent" / "by Workflow Auto triage" / "Automatic update" */
  byline: string;
  /** Optional second line (comment excerpt, file name) */
  detail?: string;
  internal?: boolean;
}

const text = (value: unknown): string => (value === null || value === undefined || value === '' ? '' : String(value));
const person = (value: unknown): string => {
  if (value && typeof value === 'object') {
    const v = value as { name?: string | null; id?: string };
    return v.name || 'a team member';
  }
  const raw = text(value);
  return UUID.test(raw) ? 'a team member' : raw || 'nobody';
};

export function describeByline(activity: Pick<TicketActivity, 'source' | 'workflow' | 'actor'>): string {
  if (activity.source === 'workflow') {
    return activity.workflow?.name ? `by Workflow ${activity.workflow.name}` : 'by a workflow';
  }
  if (activity.source === 'system') return 'Automatic update';
  return activity.actor?.name ? `by ${activity.actor.name}` : 'by someone';
}

/** "Dec 10, 2026" for the date of a due-date event (empty when there is none or it is not a date). */
const dueDateLabel = (value: unknown): string => {
  const raw = text(value);
  if (!raw) return '';
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Turns one value of a bulk update into words: user ids become names, ticket fields keep their labels. */
function bulkValue(key: string, value: unknown, resolveUser?: (id: string) => string | undefined): string {
  if (value === null || value === undefined || value === '') return key.startsWith('assignee') ? 'nobody' : 'none';
  if (key === 'status') return ticketStatusLabel(text(value));
  if (key === 'priority') return ticketPriorityLabel(text(value));
  const raw = text(value);
  if (UUID.test(raw)) return resolveUser?.(raw) || (key.includes('assignee') || key.includes('user') ? 'a team member' : 'another record');
  return raw;
}

/** `resolveUser` maps a user id to a display name (the ticket history only stores ids for bulk changes). */
export function describeActivity(a: TicketActivity, resolveUser?: (id: string) => string | undefined): ActivityDescription {
  const byline = describeByline(a);
  const base = { byline } as const;
  const workflow = a.source === 'workflow';

  switch (a.type) {
    case 'ticket_created':
      return { ...base, kind: 'created', title: 'Ticket created' };
    case 'status_changed':
      return { ...base, kind: workflow ? 'workflow' : 'status', title: `Status changed from ${ticketStatusLabel(text(a.from))} to ${ticketStatusLabel(text(a.to))}` };
    case 'priority_changed':
      return { ...base, kind: workflow ? 'workflow' : 'priority', title: `Priority changed from ${ticketPriorityLabel(text(a.from))} to ${ticketPriorityLabel(text(a.to))}` };
    case 'assignee_changed': {
      const from = a.from ? person(a.from) : '';
      const to = a.to ? person(a.to) : '';
      let title = 'Assignment changed';
      if (to && from) title = `Reassigned from ${from} to ${to}`;
      else if (to) title = `Assigned to ${to}`;
      else if (from) title = `Unassigned (was ${from})`;
      return { ...base, kind: workflow ? 'workflow' : 'assignee', title };
    }
    case 'category_changed':
      return { ...base, kind: 'category', title: `Category changed from ${text(a.from) || 'none'} to ${text(a.to) || 'none'}` };
    case 'title_changed':
      return { ...base, kind: 'edit', title: 'Title edited' };
    case 'description_changed':
      return { ...base, kind: 'edit', title: 'Description edited' };
    case 'due_date_changed': {
      const to = dueDateLabel(a.to);
      const from = dueDateLabel(a.from);
      let title = 'Due date removed';
      if (to && from) title = `Due date changed from ${from} to ${to}`;
      else if (to) title = `Due date set to ${to}`;
      else if (!from && a.to) title = 'Due date changed';
      return { ...base, kind: 'edit', title };
    }
    case 'tags_changed':
      return { ...base, kind: 'edit', title: 'Tags changed' };
    case 'custom_field_changed': {
      const c = (a.changes || {}) as { field?: string; fieldType?: string | null; from?: unknown; to?: unknown; fromLabel?: unknown; toLabel?: unknown };
      const field = text(c.field);
      const kind = workflow ? 'workflow' : 'edit';
      // old -> new, each shown the way the field shows it (dates, yes/no, lists, labels). Older entries only know the new value.
      const hasFrom = c.from !== undefined && c.from !== null && c.from !== '' && !(Array.isArray(c.from) && c.from.length === 0);
      const to = formatHistoryValue(c.fieldType, c.to, c.toLabel);
      const from = formatHistoryValue(c.fieldType, c.from, c.fromLabel);
      const title = field ? `Changed ${decodeSanitized(field)}` : 'Custom field changed';
      if (c.to === undefined || c.to === null || c.to === '' || (Array.isArray(c.to) && c.to.length === 0)) {
        return hasFrom ? { ...base, kind, title: field ? `Cleared ${decodeSanitized(field)}` : 'Custom field cleared', detail: `${from} → empty` } : { ...base, kind, title };
      }
      return { ...base, kind, title, detail: hasFrom || c.fieldType ? `${from} → ${to}` : `Set to ${to}` };
    }
    case 'comment_added': {
      const internal = Boolean(a.comment?.isInternal);
      return {
        ...base,
        kind: internal ? 'internal-note' : 'comment',
        title: internal ? 'Added an internal note' : (a.actor ? 'Replied' : 'Comment added'),
        detail: a.comment?.excerpt || undefined,
        internal,
      };
    }
    case 'comment_deleted':
      return { ...base, kind: 'comment', title: a.comment?.isInternal ? 'Deleted an internal note' : 'Deleted a comment', internal: Boolean(a.comment?.isInternal) };
    case 'attachment_added':
      return { ...base, kind: 'attachment', title: 'Attached a file', detail: a.attachment?.name || undefined };
    case 'attachment_removed':
      return { ...base, kind: 'attachment', title: 'Removed an attachment', detail: a.attachment?.name || undefined };
    case 'ticket_updated': {
      const keys = Object.entries(a.changes || {})
        .map(([k, v]) => `${k.replace(/_id$/, '').replace(/_/g, ' ')} to ${bulkValue(k, v, resolveUser)}`)
        .join(', ');
      return { ...base, kind: 'edit', title: keys ? `Updated in bulk: ${keys}` : 'Updated in bulk' };
    }
    case 'resolved':
      return { ...base, kind: 'status', title: 'Marked as resolved' };
    default:
      return { ...base, kind: 'other', title: a.type.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) };
  }
}

/**
 * Appends the "Ticket created" event that tickets from before the history existed do not have. Call it only with
 * the LAST page (no more pages to load): the created event belongs at the end of a newest-first list.
 */
export function withCreatedEvent(
  activities: TicketActivity[],
  ticket: { id: string; createdAt?: string; created_at?: string; created_by_name?: string | null },
): TicketActivity[] {
  if (activities.some((a) => a.type === 'ticket_created')) return activities;
  const createdAt = ticket.createdAt || ticket.created_at;
  if (!createdAt) return activities;
  return [
    ...activities,
    {
      id: `synthetic-created-${ticket.id}`,
      type: 'ticket_created',
      createdAt,
      actor: ticket.created_by_name ? { id: 'creator', name: ticket.created_by_name, email: null } : null,
      source: 'user',
      workflow: null,
      field: null,
      from: null,
      to: null,
      comment: null,
      attachment: null,
      changes: null,
    },
  ];
}
