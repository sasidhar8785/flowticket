/**
 * Ticket vocabulary shared by the list, view and edit pages.
 * Statuses are the values accepted by ticket-service (VALID_TICKET_STATUSES in ticket-service/server.js).
 */
export const TICKET_STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  waiting: 'Waiting for customer',
  resolved: 'Resolved',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

/** What a status means, for hints under selects and in filters. */
export const TICKET_STATUS_HINTS: Record<TicketStatus, string> = {
  open: 'New or reopened, nobody is working on it yet',
  in_progress: 'Someone is working on it',
  waiting: 'Waiting for a reply or information',
  resolved: 'Fixed, waiting for confirmation',
  closed: 'Done, no further work expected',
  cancelled: 'Withdrawn or no longer needed',
};

/** Theme-safe badge classes (tinted background + readable text in light and dark). */
export const TICKET_STATUS_STYLES: Record<TicketStatus, string> = {
  open: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30',
  in_progress: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30',
  waiting: 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30',
  resolved: 'bg-green-500/15 text-green-700 dark:text-green-300 border-green-500/30',
  closed: 'bg-muted text-muted-foreground border-border',
  cancelled: 'bg-muted text-muted-foreground border-border',
};

/** Statuses that count as "open work" (the quick views and the dashboard use this). */
export const OPEN_TICKET_STATUSES: TicketStatus[] = ['open', 'in_progress', 'waiting'];

export const isTicketStatus = (value: unknown): value is TicketStatus =>
  typeof value === 'string' && (TICKET_STATUSES as readonly string[]).includes(value);

export const ticketStatusLabel = (status: string | null | undefined): string => {
  if (!status) return 'Unknown';
  return isTicketStatus(status) ? TICKET_STATUS_LABELS[status] : status.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
};

export const TICKET_STATUS_OPTIONS = TICKET_STATUSES.map((value) => ({ value, label: TICKET_STATUS_LABELS[value], hint: TICKET_STATUS_HINTS[value] }));

export const TICKET_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export const TICKET_PRIORITY_LABELS: Record<TicketPriority, string> = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' };
export const ticketPriorityLabel = (priority: string | null | undefined): string => {
  if (!priority) return 'Unknown';
  return (TICKET_PRIORITY_LABELS as Record<string, string>)[priority] ?? priority;
};
