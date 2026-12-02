# Connect your systems: every way to raise a ticket

Tenant administrators find everything on one page: **Settings, Integrations, Connect your systems** (the first tab of Integrations, which is also where the sidebar entry "Integrations" lands). It lists eight ways, each with its status for your organization (Ready, Needs attention, Not set up), a plain explanation, a copyable example and a link to where it is configured. Everything is configured **per tenant** by the tenant admin; nothing accepts tickets until it is turned on.

| Way | Good when | Set up under | Needs on the server |
| --- | --- | --- | --- |
| REST API | you can write code, or a tool can call an API | API keys | nothing |
| Webhooks from tools | monitoring / DevOps tools should open tickets themselves | Inbound, Webhooks | `INTEGRATION_ENCRYPTION_KEY` |
| Web request form | people without an account should ask for help on your website | Inbound, Web request forms | `INTEGRATION_ENCRYPTION_KEY` |
| E-mail | people already write to a support address | Inbound, Email | key, `SERVICE_KEY`, a mail provider ([guide](EMAIL_TO_TICKET.md)) |
| Slack `/ticket` | your team lives in Slack | Connections (Slack) + Inbound, Slack | key |
| Microsoft Teams | your team lives in Teams and you want no Azure setup | Inbound, Microsoft Teams | key |
| AI assistants (MCP) | people ask Claude, ChatGPT, Cursor to log a ticket | AI assistants ([guide](MCP_SERVER.md)) | public address for web connectors |
| Workflow triggers | an automation should run before a ticket is created | Workflows ([guide](WORKFLOW_INBOUND_TRIGGERS.md)) | `INTEGRATION_ENCRYPTION_KEY` for signed webhooks |

"Ready" means it can create tickets right now (for example an API key with *Create and update tickets*, an active webhook, an e-mail channel with an inbound address, Slack connected with its signing secret). "Needs attention" says what is missing.

Every channel (webhook, form, e-mail, Slack, Teams) has **Send a test request**: it pushes a realistic message through the real path and creates a ticket whose title starts with `[Test]` and that carries the tag `test`, so nobody mistakes it for real work. It is listed under *Recent activity* and written to the tenant audit log. Creating, changing, rotating, removing and testing a channel are audit-logged (names and flags only, never a secret).

Secrets (URL tokens, signing secrets, provider keys) are stored sealed with `shared/secret-box.js` (AES-256-GCM, key `INTEGRATION_ENCRYPTION_KEY`, the tenant id bound in as authenticated data) and shown once. Channels written by earlier versions are still read and are re-sealed the next time they are saved.

## REST API

See [API keys](../api/API_KEYS.md). Quick start (the page shows it in curl, Node.js, Python, PowerShell and PHP):

```bash
curl -X POST "$HOST/api/tickets" -H "X-API-Key: ft_..." -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-1042" \
  -d '{"title":"Printer on fire","description":"Third floor","category":"General","priority":"high"}'
```

* Required: `title`, `description`, `category` (the error names what is missing). `priority`: `low|medium|high|critical`.
* `Idempotency-Key` header or `external_id`: a retry returns the same ticket (`200`, `idempotent_replay: true`).
* `PATCH /api/tickets/:id` changes only the fields sent (same as `PUT`). Comments: `POST /api/tickets/:id/comments`.
* A key can act as a customer (`acts_as_user_id`): it then only sees that person's tickets.
* **Attachments:** a key with `tickets:write` attaches files to a ticket it can change: `curl -X POST "$HOST/api/tickets/TICK-123/attachments" -H "X-API-Key: ft_..." -F "files=@screenshot.png" -F "files=@server.log"`. Same upload policy as the rest of the app (allow-list by extension and content, size and count limits, content safety checks; the answer lists per-file errors in plain words), same tenant isolation and plan storage limit. Listing (`GET /api/tickets/<id>/attachments`) and downloading (`GET /api/tickets/<id>/attachments/<file id>`, always as a download) need `tickets:read`. A key made for one customer only reaches that customer's own tickets and never the attachments of internal notes. No other file route is open to keys.
* **Rate limit per key:** every key may make 600 requests per minute by default (`API_KEY_RATE_LIMIT_PER_MINUTE` changes the default; there is no "unlimited"). Tenant admins see and change a key's limit under API keys (1 to 100,000). Above it the gateway answers `429` with `Retry-After` and a plain JSON message; every answer carries `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` and `RateLimit-Policy`. Counters are per key (not per address) and shared by all gateway workers through Redis when it is reachable, otherwise each worker counts for itself. The plan's monthly ticket limit applies on top.

## Webhooks and ready-made sources

Create a webhook, choose **what will send the requests**, and the mapping is done for you. Sources and how they prove who they are:

| Source | Sender authentication | What happens |
| --- | --- | --- |
| Your own script (signed JSON) | `X-Webhook-Timestamp` + `X-Webhook-Signature` HMAC ([INBOUND_WEBHOOKS.md](INBOUND_WEBHOOKS.md)) | fields documented there |
| Any tool that can send a header | secret as `Authorization: Bearer`, `Basic` (user or password) or `X-Webhook-Token` | same JSON fields |
| Prometheus Alertmanager | Bearer secret (`http_config.authorization`) | one ticket per alert (key: fingerprint); resolved resolves it; firing again reopens it |
| Grafana (unified and legacy alerting) | Bearer secret (webhook contact point authorization header) | same |
| Sentry | `Sentry-Hook-Signature` (paste the integration's Client Secret) | issues, issue alerts, metric alerts; resolving in Sentry resolves the ticket |
| Datadog | Bearer secret in a custom header, payload template shown in the UI | monitor alert opens, recovery resolves |
| Azure Monitor | secret URL only (action groups cannot send a secret) | common alert schema; Fired opens, Resolved resolves; severity Sev0..Sev4 to priority |
| AWS CloudWatch / SNS | secret URL only; the SNS subscription is confirmed automatically, only to a verified `sns.<region>.amazonaws.com` address, through the SSRF guard | alarms open tickets, OK resolves, `INSUFFICIENT_DATA` ignored; other messages become a ticket per message |
| GitHub issues | `X-Hub-Signature-256` with the secret you type into GitHub | new issues and their comments; closing resolves |

Rules shared by all sources: a repeat of the identical request within a minute is acknowledged as a duplicate; an alert that is still firing never rewrites a ticket an agent is working on (only a resolved ticket is reopened); a "resolved" message for an alert FlowTicket never saw creates nothing; messages with nothing to do (pings, assignments) answer `200 {"ignored": true}`. Limit: 120 requests per minute per webhook. Priorities map from vendor words (`critical`, `page`, `Sev0`, `P1`, `error`, `warning`, `info` ...). The sources marked "secret URL only" are weaker than signed ones: treat the URL like a password and use **New URL** if it leaks.

## Web request form

A tenant creates a form (title, introduction, optional category list, urgency, name, extra questions taken from its **custom fields**, message after sending). It is available three ways, all shown with copy buttons:

1. **Link** `https://<app>/submit/<token>`: a public page that works on a phone, needs no account and shows the ticket reference after sending.
2. **iframe** `<iframe src=".../submit/<token>?embed=1">`: the page resizes itself. The all-in-one nginx lets `/submit/` (only) be framed by any site.
3. **Script** `<script src=".../embed/flowticket-form.js" data-form="<token>" data-api="...">`: draws the form inside the page (shadow DOM; `data-mode="button"` gives a floating "Get help" button). The page that hosts it must be listed under **Websites allowed to embed it** (Protection tab). Wildcards are refused. Browser requests from other websites are rejected by the server (403) and by the browser (no CORS headers). The app's own origin is always allowed.

API for your own page: `GET /api/inbound/forms/<token>` returns the form and a one-time `session`; `POST` the same URL with `session`, `email`, `subject`, `description` and optionally `name`, `category`, `priority`, `custom_fields`. The ticket gets source `form`, tag `web-form`, requester e-mail and name; **no user account is created**. Public routes, no login, no `x-tenant-id`; the token selects the tenant.

**Attachments (optional, off by default).** Under **Attachments** in the form's settings an admin switches on "Allow attachments" and sets files per request and the largest file (never above the server's upload policy: `MAX_FILE_SIZE`, `MAX_FILES`). Visitors then see an "Add files" area (keyboard operable, 44 px targets, progress while sending, remove a file, plain-language reason next to each refused file). The same upload policy as logged-in uploads applies: extension allow-list, content sniffing, no executables or scripts, image and archive checks, optional virus scan. The browser sends the files together with the answers as `multipart/form-data` (`files` fields next to the text fields; `custom_fields` as a JSON string); the server checks everything before it creates anything, and a refused file answers `400` with `fileErrors: [{ index, name, message }]` and creates no ticket. Files are stored **only after the ticket is accepted** (a double submit stores nothing twice; if storing a file fails after that, the ticket stays, the visitor is told which files were not saved and staff get a note on the ticket). Abuse limits are stricter than for signed-in users: hourly byte and file caps per visitor (default 20 MB, 10 files) and for the whole form (500 MB, 200 files), at most 30 upload attempts per visitor per hour whether accepted or not, and at most 8 uploads being read at once. There are no public download URLs: attachments are opened only by signed-in staff (and the ticket's own customer) through the normal ticket attachment routes, always as downloads. The CORS rules are unchanged: a website that is not listed under "Websites allowed to embed it" is refused (403, no CORS headers) for multipart posts too.

Protection: unguessable 192-bit token; signed form session (accepted 2 seconds to 12 hours after it was issued; its id is the idempotency key, so pressing Send twice returns the same ticket); a hidden honeypot field (a filled one gets a normal-looking answer, is logged and creates nothing); 10 requests per visitor per hour and 120 per form per hour by default (editable; visitors are counted by a one-way hash of their address); 32 KB body limit (larger only for a multipart post to a form that has attachments switched on); strict field validation; plain text only.

## Microsoft Teams

A team member writes `@FlowTicket <text>` in a channel; Teams POSTs the message to FlowTicket and the reply (`Ticket TICK-123 created: <title>`, with a link when `FRONTEND_URL` is set) appears in the channel. It uses a Teams **outgoing webhook**, so there is no Azure bot registration, but it is limited to what that feature can do.

Set up (Settings, Integrations, Inbound, Microsoft Teams shows these steps): add a Teams webhook (you get a callback URL), in Teams choose the team's *Manage team, Apps, Create an outgoing webhook*, name it `FlowTicket`, paste the callback URL, then copy the **security token** Teams shows once and paste it into FlowTicket. Each Teams team has its own webhook and token. The token is stored sealed with `shared/secret-box.js` (tenant bound in) and never shown again.

* **Verification, as Microsoft documents it:** `Authorization: HMAC <base64>` is HMAC-SHA256 over the raw request bytes with the base64-decoded security token, compared in constant time. A missing, wrong or malformed signature answers `401`. A signed message whose own `timestamp` is more than 5 minutes from the server clock (`INBOUND_TEAMS_TOLERANCE_SECONDS`) or missing is refused too.
* **What becomes a ticket:** the first line is the title (max 255), the rest the description; a leading `!high`, `!critical`, `!low` sets the priority. Source `teams`, tag `teams`, byline with the sender's name, team and channel. The requester is the sender's name; their e-mail is used only when Teams includes one (`from.email` / `userPrincipalName`), which the standard outgoing-webhook payload does not, so most tickets have a name but no linked account (like Slack).
* **Retries:** Teams re-sends a message it thinks failed; the activity id is the de-duplication key, a retry gets the same reference and creates nothing new.
* **Limits:** 30 messages per minute per webhook and 60 tickets per hour per person (`INBOUND_TEAMS_PER_MINUTE`, `INBOUND_TEAMS_PER_SENDER_PER_HOUR`). Creating, changing, rotating, testing and removing a webhook are in the tenant audit log (never the token).
* **Honest limits of the feature:** FlowTicket can only answer the person who wrote the message. Proactive messages (for example "your ticket was resolved"), adaptive cards with buttons and private chats need a Teams bot registered in Azure and are out of scope. An outgoing webhook only reacts to an @mention in a channel of the team it was created in.
* **Tested** only with locally signed requests (unit tests and a live run through the gateway); nothing was sent to or received from Microsoft.

## Not covered, honestly

* **Microsoft Teams** proactive messages, cards and bot features, see above.
* **Slack** was tested with requests signed locally with a made-up signing secret, not against slack.com.
* **Azure Monitor, AWS SNS, Sentry, Datadog, Grafana, Alertmanager, GitHub** were tested with sample payloads built from each vendor's documented format, not by the real services. SNS signature verification (the certificate-based message signature) is not implemented; the secret URL is the credential.
