# Workflow escalation levels and notification channels

## Escalate ticket: levels L1 to L4

The **Escalate ticket** action takes an optional `level` (`L1` team lead, `L2` manager, `L3` director, `L4` executive), a
`reasonCode` (`sla_breach`, `customer_request`, `complexity`, `vip_customer`, `priority_change`), free-text `reason` (notes)
and `notifyAll`. Workflows saved by the older builder (`reason` holding the code, `notes` holding the text) keep working.

Who a level means, when the action names no person (`escalateTo`) and no team (these always win):

1. **Workspace setting** `escalationLevels` (Workflows > Settings > Escalation levels, or `PUT /api/workflows/settings`): for each
   level a list of user e-mails / ids, `role:agent` / `role:tenant_admin`, or `team_manager`. The first entry that is an active
   member other than the current assignee wins.
2. **Job title**: an active agent or admin whose `users.job_title` contains a word of the level (L1: team lead, lead, supervisor;
   L2: manager; L3: director, head of; L4: executive, chief, CTO, CEO, COO, CIO, VP, vice president, president), least busy first.
3. **Fallback**: L1 the manager of the assignee's (or ticket's) team; L2 the team manager, then a workspace admin; L3 and L4 a workspace admin.

If nobody is found the node fails with a message saying what to configure. The ticket is reassigned to the target and the priority
is raised one step (unless `raisePriority` is off or `priority` is set).

Stored where: `ticket_escalations` (`escalation_level` 1-4, `reason`, `reason_code`, `notes`, `source = 'workflow'`),
`tickets.escalation_level` (highest level reached, migration `270_workflow_escalation_levels.sql`) and the `escalated` row in
`ticket_activities` (details: `level`, `levelLabel`, `reasonCode`, `notes`, `escalatedTo`). Without a level the old behaviour
(running escalation count in `escalation_level`) is unchanged.

`notifyAll` notifies the new assignee, the previous assignee, the requester and everyone watching the ticket (in-app and e-mail).
Without it only the new and previous assignee are notified (in-app).

## Send notification: push and all channels

- **push**: the in-app notification plus a live pop-up in the recipient's open browser sessions. The workflow service calls
  websocket-service `POST /internal/push` (X-Service-Key, only the `notification` event, one tenant-scoped user room).
- **all**: for people in the recipient list: in-app, push and e-mail. Every `https://` address in the list also gets a post
  (`hooks.slack.com` as Slack, `*.webhook.office.com` as Teams, anything else as a generic webhook) and every `+` phone number
  gets an SMS. Channels that are not configured (no Twilio integration, no real-time service) are skipped, not fatal; the run
  result lists `channels.used` and `channels.skipped` with the reason. The node fails only when nothing was delivered.
