# SLA tracking and report numbers

How FlowTicket computes SLA due times and the figures on the Reports page. Everything below is what the code does.

## SLA policies

Policies (Settings, SLA policies) set a **first response** target and a **resolution** target per priority (and optionally category). Targets are stored in minutes; the form edits hours. The most specific active policy wins: exact priority beats `all`, exact category beats `general`.

The policy "Response" (follow-up reply) target that older versions showed is **not tracked** and is no longer offered.

### The clock

- Starts when the ticket is created.
- **Business hours policies** ("Count business hours only") count only the policy's start/end time on its business days, in the policy time zone, skipping the organization's **holidays** (Settings, SLA policies, Holidays). When the policy time zone is left at UTC and the organization has a `timezone` in its tenant settings, that zone is used.
- **Calendar hours policies** count around the clock, including weekends and holidays. The UI labels them "Calendar hours".
- The clock **pauses** while the ticket status is `waiting` (waiting on the requester) and stops once the ticket is resolved or closed (or cancelled). A re-opened ticket continues where it stopped. Pauses come from `ticket_status_history`, which a database trigger fills on every status change.
- A paused ticket cannot breach. Its due time is shown as "if work resumes now".

### First response

The first **public comment by a staff member** (agent, tenant admin, global admin) on the ticket. A comment by the person who created the ticket does not count (unless the ticket has a `requester_email`, i.e. it was filed on someone's behalf). If there is no such comment, the first move of the ticket away from `open` counts (cancelling or deleting does not). The comment tables carry no public/internal flag for `comments`; every comment in it is treated as public, `ticket_comments.is_internal = true` is excluded.

Status history does not record who changed the status, so the fallback cannot tell a requester's status change from an agent's. Customers cannot change ticket status in the UI.

### Breaches and escalation

`sla-service` evaluates tickets every 5 minutes and immediately after ticket events, writes `first_response_at`, `sla_due_at`, `sla_first_response_due_at`, `sla_paused`, `sla_breached` and `sla_policy_id` on the ticket, and records breaches in `sla_breaches`. A unique key on `(ticket_id, sla_policy_id, breach_type)` guarantees one row per ticket, policy and type (`first_response`, `resolution`, `escalation`), so repeated runs never duplicate. Only a newly recorded breach notifies: the assignee and the policy's escalation assignee are notified for first response and resolution breaches; when a policy has escalation enabled, a ticket that is still unresolved and not paused after the escalation time (also counted on the policy calendar) notifies the escalation assignee (or the tenant's managers if none is set). Breaches older than 24 hours when first seen (history backfill) are recorded without notifications. Warnings before a breach are not sent.

After a restart the service re-evaluates tickets of the last 90 days (`SLA_BACKFILL_DAYS`), so reports have SLA state for existing data. Editing a policy or holiday triggers a re-evaluation.

Ticket page: the SLA card shows due times, time left (business time for business-hours policies), overdue time and whether the clock is paused, from `GET /api/sla/tickets/:id`. Tickets no policy covers show no SLA card.

## Report figures

All Reports page figures use the same rules:

- Tickets in scope: this organization, created inside the chosen date range, excluding soft-deleted (`deleted`) tickets.
- Open = `open`, `in_progress`, `waiting`. Closed = `resolved`, `closed`. Cancelled tickets count in the total only.
- **Resolution time** = `resolved_at - created_at` for resolved/closed tickets (`resolved_at` is set by a database trigger when the status becomes resolved/closed and cleared when a ticket is re-opened). It used to be `updated_at - created_at`, which grew whenever someone touched a closed ticket.
- **First response time** = `first_response_at - created_at` (see above); shown as "Not available" until sla-service has evaluated tickets.
- **SLA compliance** = tickets with an SLA policy that did not breach / tickets with an SLA policy. Tickets no policy covers are left out (the old chart compared against fixed 4/24/72/168 hour limits).
- Time series buckets are UTC (weeks start on Monday). Tickets created and resolved are bucketed separately (resolved by `resolved_at`).
- Per agent: tickets created in the range that are assigned to the agent (excluding cancelled and deleted), how many are resolved/closed, and their average resolution time.
- Date ranges: `endDate` may be a date (`2026-11-30`, meaning through the end of that day) or a timestamp; ranges over a year or inverted ranges answer `400`.
