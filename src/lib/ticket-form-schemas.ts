import * as z from 'zod';

/** New-ticket form (EnterpriseNewTicket). */
export const baseTicketSchema = z.object({
  title: z.string().min(1, 'Title is required').max(200, 'Title must be under 200 characters'),
  description: z.string().min(1, 'Description is required').max(5000, 'Description must be under 5000 characters'),
  category: z.string().min(1, 'Category is required'),
  // zod 4 replaced `required_error` with an error map: custom text only for a missing value, the default for a wrong one
  priority: z.enum(['low', 'medium', 'high', 'critical'], {
    error: (issue) => (issue.input === undefined ? 'Priority is required' : undefined),
  }),
});

export type BaseTicketForm = z.infer<typeof baseTicketSchema>;

/** Edit-ticket form (EnterpriseEditTicket). */
export const ticketEditSchema = z.object({
  title: z.string().min(1, 'Title is required').max(255, 'Title must be under 255 characters'),
  description: z.string().min(10, 'Description must be at least 10 characters'),
  category: z.string().min(1, 'Category is required'),
  priority: z.enum(['low', 'medium', 'high', 'critical']),
  // every status the server accepts (ticket-service VALID_TICKET_STATUSES)
  status: z.enum(['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled']),
  assignedTo: z.string().optional(),
  dueDate: z.date().optional(),
  tags: z.array(z.string()).default([]),
});

// zod 4 keeps the schema's input (tags optional: it has a default) and output (tags always present) types apart
export type TicketEditInput = z.input<typeof ticketEditSchema>;
export type TicketEditData = z.output<typeof ticketEditSchema>;

/** "Fetch options from an API" dialog of the custom-fields manager. */
export const apiOptionsSchema = z.object({
  url: z.string().url({ message: 'Please enter a valid URL' }),
  headers: z.string().optional(),
  pathToOptions: z.string().optional(),
});

export type ApiOptionsForm = z.infer<typeof apiOptionsSchema>;
