# Roles and permissions

FlowTicket has four roles per tenant. The role is stored in `tenant_memberships.role` and carried in the access token.

| Role | Who | In one sentence |
| --- | --- | --- |
| `global_admin` | Platform operator | Everything, in every tenant (selects a tenant with `x-tenant-id`). |
| `tenant_admin` | Tenant administrator (legacy alias `admin`) | Everything inside their tenant, including configuration. |
| `agent` | Support staff | Works the ticket queue; no administration. |
| `viewer` | **Customer** / requester (legacy alias `customer`) | Sees and answers their own tickets only. |

Anything unknown, or a missing role, is treated as `viewer` (least privilege). The aliases are normalised in
`backend-ex/shared/roles.cjs` (server) and `src/lib/permissions.ts` (UI); keep both in sync.

Access levels used below: **any** = every signed-in member, **staff** = agent and above, **admin** = tenant_admin and above,
**global** = global_admin only.

## Who owns a ticket

A customer *requested* a ticket when `tickets.created_by` is their user id **or** `tickets.requester_email` equals the e-mail
address in their (verified) token. The second rule covers tickets created from e-mail by people who had no account at that
time. Staff are not subject to ownership: they see every ticket of the tenant. A ticket a customer may not access answers
**404**, exactly like a ticket that does not exist, so ids do not leak.

## Matrix

| Capability | Customer | Agent | Tenant admin |
| --- | --- | --- | --- |
| **Tickets** | | | |
| List / search / count tickets | own tickets only | all | all |
| Open a ticket | own only | all | all |
| Create a ticket | yes (cannot choose an assignee) | yes | yes |
| Edit fields, change status / priority, assign | no | yes | yes |
| Delete a ticket | no | no | yes |
| Bulk update, bulk comment, export to CSV | no | yes | yes |
| Bulk delete | no | no | yes |
| Merge tickets, link tickets, use canned responses | no | yes | yes |
| Rate a resolved ticket (CSAT) | requester only | no (reads results) | no (reads results) |
| Custom field values on a ticket (read) | own only | yes | yes |
| Custom field values on a ticket (write) | no | yes | yes |
| SLA data of a ticket, SLA breaches and dashboard | no | yes | yes |
| Configuration items (CMDB links) of a ticket | no | yes | yes |
| Suggested agents for a new ticket | no | yes | yes |
| **Conversation** | | | |
| Read public replies | own tickets | all | all |
| Read internal notes | **never** | yes | yes |
| Reply publicly | own tickets | yes | yes |
| Add an internal note | no | yes | yes |
| Edit / delete a comment | own public comments | own comments | any comment |
| **History** (`GET /tickets/:id/activities`) | own tickets, customer-safe events only | all events | all events |
| **Attachments** | | | |
| List / download / preview | own tickets, never those of an internal note | all | all |
| Attach files (also to a reply or note) | own tickets | any ticket (assigned or not) | any ticket |
| Remove a file | own uploads | own uploads | any file |
| **Configuration** | | | |
| SLA policies: create, change, delete | no | no | yes |
| SLA policies: read | no | yes | yes |
| Custom field definitions: create, change, delete | no | no | yes |
| Custom field definitions: read (the ticket form needs them) | yes | yes | yes |
| Custom field data sources (may hold credentials) | no | no | yes |
| **Boards (Kanban)** | | | |
| Use boards, move and assign cards | no | yes | yes |
| Create / edit / delete boards and columns | no | no | yes |
| **Knowledge base** | | | |
| Read **published** articles | yes | yes | yes |
| See drafts, review and archived articles | no | yes | yes |
| Create / edit own articles | no | yes | yes |
| Edit / delete any article | no | no | yes |
| Manage categories | no | no | yes |

### Analytics, operations and administration (every other service)

Customers have no access to tenant-wide data: nothing below is reachable with a viewer token, even when the route is
called directly (the UI hides it as well). Agents get the operational reads and runs, tenant admins the configuration.

| Capability | Customer | Agent | Tenant admin |
| --- | --- | --- | --- |
| **Analytics and reports** | | | |
| Agent dashboard, analytics pro, advanced analytics (charts, predictions, anomalies, stream) | no | yes | yes |
| Tenant analytics overview (`/api/analytics/dashboard`), analytics cache refresh / invalidate / status | no | no | yes |
| Reports (build, save, run, share, export) and dashboards | no | yes | yes |
| Open a shared report by its link | anybody with the secret link | anybody with the link | anybody with the link |
| **AI** | | | |
| AI assistant, routing, sentiment, SLA prediction, reply suggestions, categorisation | no | yes | yes |
| **Operations** | | | |
| Ops center, performance tools (optimise, cache, load test, CDN), docs engine | no | no | yes |
| Security center: scans, threats, compliance, incident reports | no | incident reports only | yes |
| **CMDB** | | | |
| Read configuration items, assets, relationships, business services; link an asset to a ticket | no | yes | yes |
| Change the CMDB, cloud discovery and providers (hold cloud credentials), CMDB settings, audit log | no | no | yes |
| **SLA** | | | |
| Read policies, holidays, breaches, dashboard, SLA of a ticket | no | yes | yes |
| Create / change / delete policies and holidays | no | no | yes |
| **Workflows** | | | |
| Read workflows, executions, schedules, templates | no | yes | yes |
| Run, dry-run or cancel a workflow; decide an approval | no | yes | yes |
| Create, change, delete workflows, triggers and workflow custom fields | no | no | yes |
| **Assignment rules** | | | |
| Read assignments, targets, conflicts; look up eligible agents; validate an assignment | no | yes | yes |
| Create / change assignments and targets, resolve conflicts, API keys, audit log | no | no | yes |
| **Integrations** | | | |
| Integrations, inbound e-mail / webhook / Slack channels, API keys, OAuth applications, outbound webhooks | no | no | yes |
| AI assistant settings (provider, key, limits, usage) and e-mail settings (SMTP / SendGrid, sender) | no | no | yes |
| **Notifications** | | | |
| Own notifications (list, read, dismiss), own preferences and history | yes | yes | yes |
| Preferences of another user | no | no | yes (same tenant) |
| Push a notification to another user | no | yes | yes |
| Templates, rules, analytics, channel status, e-mail tests, notification admin | no | no | yes |
| **People and organisation** | | | |
| Own profile (`/users/me`), password, two-factor | yes | yes | yes |
| List users (`GET /users`) | **no** | yes (name, e-mail, role, status) | yes (full record) |
| Read one user, create / edit / delete users, approvals | no | no | yes |
| List members of the tenant (`/tenant/members`) | **no** | yes | yes |
| Invite, change role, remove members, invitations | no | no | yes |
| Organisation name and logo, ticket categories, feature list | yes | yes | yes |
| Tenant statistics, usage, limits, billing, subscription, audit log, security settings, analytics | no | no | yes |
| Create tenants, list all tenants, change the plan | no | no | global admin only |
| **Configuration service** | | | |
| Read configuration (priority levels, status workflow, ...) | yes | yes | yes |
| Validate a status transition | no | yes | yes |
| Change tenant configuration | no | no | yes |
| **Search** | | | |
| Search (tickets, comments, articles), saved searches, history | own scope (see above); own saved searches only | all | all |
| Search users / assets / workflows, rebuild the search index | no | search yes, index no | yes |
| **Real-time** | | | |
| Receive tenant-wide events (tickets, comments, SLA, workflows, who is online) | **no** (only their own notifications) | yes | yes |
| Publish events through the relay (websocket-service) | no | yes | yes |

"Customer" results of a route that exists but is not listed here are `403`. Existence is only hidden (`404`) for tickets and
their files, where an id could otherwise be probed.

### Customer-safe history

Customers see: ticket created, status / priority / category changes, public replies, and attachments of public replies or of
the ticket. They never see: internal notes, assignments, workflow details (a workflow action shows as "Automatic update"),
custom field changes, bulk updates, e-mail addresses of staff.

### What the customer experience looks like

The sidebar shows *My tickets*, *New ticket*, *Knowledge base* and *Profile*; every other page redirects to *My tickets*.
On a ticket a customer sees the conversation with a single reply box (no internal-note tab), attachments, and the customer-safe
history, but no edit, delete, status or assignee controls. Actions a user cannot perform are hidden rather than left to fail;
the server still enforces every rule.

## Where it is enforced

| Layer | File |
| --- | --- |
| Role model (server, shared) | `backend-ex/shared/roles.cjs` |
| Ticket routes: access level and ownership per route | `backend-ex/microservices/ticket-service/lib/permissions.js` (`RULES`, mounted once with `createRoleGuard`) |
| Customer scoping of the ticket list (counts, pagination, search) | `ticket-service/server.js`, `ticketOwnerCondition()` |
| Internal notes, comment edit / delete | `ticket-service/routes/comments.js` (`comments.is_internal`, migration `160_*`) |
| Role-filtered history | `ticket-service/routes/activities.js`, `ticket-service/lib/activity.js` |
| Attachments | `backend-ex/microservices/files-service/ticket-access.js` |
| Boards | `board-service/server.js` (`requireStaff` / `requireAdminRole` on every route) |
| Knowledge base | `knowledge-base-service/server.js` (`requireStaff`; customers only receive published articles) |
| Every other service | one table per service in `backend-ex/shared/service-permissions.cjs`, enforced by `createRouteGuard()` from `backend-ex/shared/route-rules.cjs`, mounted once before the routes of the service (`app.use(guardFor('<service>', { authenticate }))`) |
| Handlers that scope data | notifications, preferences, search, saved searches, `GET /users`, `GET /tenant`, `GET /tenant/subscription-info` filter or trim what a caller may see |
| Route-per-route middleware | api-security, security-hardening (also guarded by the table), sso, zero-trust, cloud-monitoring, integration-engine, auth, files, boards and the knowledge base keep their own `requireStaff` / `requireTenantAdmin` / `requireAdmin` per route |
| Real-time events | `backend-ex/shared/socket-auth.js` never puts customers in the tenant-wide Socket.IO room (only their own user room); websocket-service additionally ignores everything a customer publishes |
| UI | `src/lib/permissions.ts` (abilities, route levels), `RoleGate` in `src/App.tsx`, the sidebar, and each page |

### Adding a route to ticket-service

`createRoleGuard` only acts on routes listed in `RULES`; a route that is not listed is not protected by it (the merge, link,
canned-response and CSAT routers apply `requireStaff` / requester checks themselves with the same shared role model). Add every new
`/tickets/...`, `/sla/...` or `/custom-fields/...` route to `RULES` with the minimum level (and the name of the `:param` that
holds the ticket id when customers may reach it for their own tickets). A unit test fails when `server.js` declares a route
under those prefixes that has no rule. Routes under `/sla/*`, `/custom-fields/*` and `/api/tickets/*` that are not listed
default to the strict level (admin, admin and staff respectively).

### Adding a route to any other service

1. Add the route to that service's entry in `backend-ex/shared/service-permissions.cjs` with the minimum level
   (`public` only when the route authenticates itself: API key, signed link, OAuth flow, service key). Put literal paths
   before `:param` paths; the first match wins.
2. If customers may call it, the handler must scope the data to the caller (their own rows) and the route has to be added to
   the customer allow-list in `tests/unit/service-route-permissions.test.js` on purpose.
3. `npm run test:unit` fails when a route declared in a service has no rule. A route that slips through anyway is not open:
   the guard applies the service's default level (`admin`, or `staff` for reports) and authenticates it.

A new service mounts the guard before its first route: `app.use(guardFor('my-service', { authenticate: authenticateToken }))`;
`/health` and `/metrics` are public in every service.

## Known limits

- The role is read from the access token, so a role change applies after the user's next token refresh.
- A customer's e-mail comes from the token. If tenants allow self sign-up with unverified e-mail addresses, enable e-mail
  verification before relying on the `requester_email` rule.
- Services that call each other with the shared `SERVICE_KEY` (ticket events, e-mail, notifications) bypass the role matrix by
  design; the key must stay secret and out of the browser.
- A few legacy duplicate routes of workflow-service (`/workflows` is declared twice in `server.js`) share one table entry.
