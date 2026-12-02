# Enterprise user guide

A tour of FlowTicket for everyone who signs in: what each area is for and where to find it. What you can see depends on your role. Customers see their own tickets and the knowledge base; agents see the whole service desk; admins also manage the organization. The full list of who can do what is in [Roles and permissions](../guides/ROLES.md).

## Sign in and find your way around

Sign in with your email and password, or with single sign-on if your organization has set it up. The sidebar on the left holds every area you can use, grouped as Work, Insights, Manage and Administration. Use the search box at the top of any page to find tickets, articles and people. Your name at the top right opens your profile, settings (admins) and Help & docs.

If your account belongs to more than one organization, use the organization switcher at the top to change between them.

## Tickets

Tickets are the heart of FlowTicket. Open **Tickets** to see the list.

- **Create a ticket** with Create > New ticket (or New ticket if you are a customer). Give it a title, describe the problem, choose a priority and category, and attach files if they help.
- **Find tickets** with the search box and the quick views above the list (for example your tickets, unassigned, overdue). Filter by status, priority, assignee and more, and save the view you use often.
- **Work a ticket** by opening it. Reply to the requester, add an internal note, change the status, reassign it, link related tickets, merge duplicates and watch the timeline of everything that happened.
- **Bulk actions** let agents change the status, priority or assignee of many tickets at once: tick the rows, then choose an action.
- **Kanban board** shows tickets as cards by status. Drag a card to another column to update its status.

Customers receive an email when an agent replies and can answer from the ticket page or by replying to the email. When a ticket is resolved they may be asked to rate the support they received.

## Knowledge base

Search **Knowledge base** for answers before opening a ticket. Agents and admins write articles with the editor, keep them as drafts, and publish them when they are ready. A good article answers one question and is easy to scan.

## Notifications

The bell at the top shows what needs your attention. Under Settings > Notification preferences you choose which events notify you and whether you hear about them in the app, by email, or both.

## For agents

- **Dashboard** shows the state of the queue and your own workload.
- **Reports** and **Dashboards** show ticket volumes, response and resolution times, and agent performance. Reports can be exported and shared by link.
- **Calendar** shows scheduled work and due dates.
- **Assets (CMDB)** lists the configuration items in your estate and how they relate to each other, so you can see what a ticket affects.
- **Canned responses** in Settings are reusable replies you can insert from any ticket.

## For admins

Open **Settings** for everything that shapes how your organization works:

- **Users and roles**: invite people, change roles, deactivate accounts.
- **Ticket configuration**: statuses, priorities and categories.
- **Custom fields**: extra fields on tickets, optionally filled from a data source.
- **SLA policies**: response and resolution targets, business hours and holidays. See the [SLA management guide](SLA_MANAGEMENT_GUIDE.md).
- **Workflows**: automation that reacts to tickets, with approvals and a history of every run.
- **Integrations, API keys and webhooks**: connect FlowTicket to other tools and to your own scripts. See [Outbound webhooks](../api/WEBHOOKS.md) and [API keys](../api/API_KEYS.md).
- **Security**: sign-in policy, two-factor authentication and single sign-on. See [Single sign-on](SSO.md).
- **Plan and usage**: your plan, how much of it you use, and invoices.
- **Audit logs** and **Security center** record who did what and flag unusual sign-in activity.

## Getting help

Help & docs (this section) holds the guides for your role. Each settings page links to the guide that explains it. If you cannot find an answer, ask your administrator or open a ticket.
