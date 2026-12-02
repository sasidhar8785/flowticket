# Inbound webhooks and the Slack slash command

Create and update tickets from monitoring tools, CI, scripts or any system that can POST JSON, and from Slack.

Receiver URLs live under `/api/inbound/...` on the gateway. They need **no login and no `x-tenant-id` header**: the unguessable token in
the URL selects the tenant, and the request itself is authenticated by an HMAC signature (webhooks, Slack) or by that token (e-mail
providers that cannot sign). They are handled before any body parsing so signatures are verified against the exact bytes sent.

Manage them in Settings > Integrations > **Inbound** (tenant admins), or through the API below. For monitoring tools that cannot sign requests (Alertmanager, Grafana, Sentry, Datadog, Azure Monitor, AWS SNS, GitHub) choose the tool when you create the webhook: the mapping and authentication are ready-made, see [INTAKE_CHANNELS.md](INTAKE_CHANNELS.md). Public web forms are described there too. Everything below is the default "signed JSON" source.

## Inbound webhooks

Create one per sender (name it after the tool). You get a **URL** (shown whenever you open the page) and a **signing secret** (shown **once**;
**New signing secret** rotates it, **New URL** rotates the token). Both rotations take effect immediately.

### Request

```
POST https://<gateway>/api/inbound/webhooks/<token>
Content-Type: application/json
X-Webhook-Timestamp: <unix seconds>
X-Webhook-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>" with the signing secret>
```

* The signature must cover the **raw body bytes** you send, exactly (sign the string you put on the wire).
* Requests whose timestamp differs from the server clock by more than 300 seconds are rejected (`INBOUND_WEBHOOK_TOLERANCE_SECONDS`).
* An exact replay (same timestamp and body) is acknowledged with `{"success":true,"duplicate":true}` and not processed twice.
* Limit: 120 requests per minute per webhook (`INBOUND_WEBHOOK_PER_MINUTE`), body up to 256 KB.

```js
const crypto = require('node:crypto');
const body = JSON.stringify({ title: 'Disk almost full on db-1', priority: 'high', external_id: 'alert-1042' });
const ts = Math.floor(Date.now() / 1000);
const sig = 'sha256=' + crypto.createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${ts}.${body}`).digest('hex');
await fetch(URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Webhook-Timestamp': String(ts), 'X-Webhook-Signature': sig }, body });
```

### Payload mapping

| Field | Type | Notes |
| --- | --- | --- |
| `title` | string | Required to create a ticket (aliases `subject`, `summary`). Max 255. |
| `description` | string | Aliases `body`, `text`, `message`. Defaults to the title. Max 50,000. |
| `priority` | string | `low` `medium` `high` `critical`; also `urgent` (critical), `normal` (medium), `p1`..`p4`, `1`..`4`. Default: the webhook's default priority, else `medium`. |
| `category` | string | Default: the webhook's default category, else `Integration`. |
| `status` | string | `open` `in_progress` `waiting` `resolved` `closed` `cancelled`. Applied when updating. |
| `external_id` | string/number | **Idempotency key.** The first call with an id creates the ticket (`201`, `action: "created"`); later calls with the same id **update** it (`200`, `action: "updated"`) and never create a duplicate. Unique per webhook. |
| `requester_email`, `requester_name` | string | Who the ticket is for. |
| `tags` | string[] | Up to 20. |
| `custom_fields` | object | `{ "<custom field name>": value }`; unknown names are ignored. |
| `comment` | string | Appended as a comment (with the create, or on update). |

On update only the fields you send change (title, description, priority, category, status, tags, custom fields); omitted fields are left alone.

### Responses

| Status | Body | Meaning |
| --- | --- | --- |
| 201 / 200 | `{ success, action, ticket_id, external_id }` | Created / updated (or duplicate replay: `{ success, duplicate: true }`) |
| 400 | `{ success: false, errors: [...] }` | Invalid payload (all problems listed) |
| 401 | `{ success: false, error }` | Missing/invalid signature, secret, or timestamp outside tolerance |
| 402 / 422 | `{ success: false, error, code }` | Plan limit reached / refused by the ticket service. Not retried |
| 404 | | Unknown or rotated URL |
| 429 | `Retry-After: 60` | Rate limited |
| 503 | `Retry-After: 60` | Ticket service temporarily unavailable. Safe to retry, nothing was created |

## Slack slash command

1. Settings > Integrations > **Connections** > Slack: connect it and fill the **Signing secret** (Slack app > Basic Information).
2. **Inbound** > Slack > *Turn on slash command*; copy the Request URL.
3. In your Slack app create the command `/ticket` with that Request URL and reinstall the app.

Usage: `/ticket [!low|!medium|!high|!critical] <title> | <optional description>`. The reply (visible only to the author) names the new ticket.
Requests are verified with Slack's `v0` signature (`X-Slack-Signature`, `X-Slack-Request-Timestamp`, 5 minute window, constant-time compare);
without a stored signing secret the command is refused. Slack retries are idempotent per `trigger_id`. The ticket records the Slack user name as requester
and the channel in the description.

## Management API (tenant admin JWT; via the gateway)

| Method and path | Purpose |
| --- | --- |
| `GET /api/inbound-channels` | Everything for the tenant: channels with receiver paths, `publicBaseUrl`, `inboundEmailDomain`, Slack readiness |
| `POST /api/inbound-channels/email` | Enable e-mail to ticket (`409` if already on) |
| `POST /api/inbound-channels/webhooks` | `{ name, preset?, secret?, defaultCategory?, defaultPriority? }` -> channel and **secret (once)**. `preset`: `generic` (default), `simple`, `alertmanager`, `grafana`, `sentry`, `datadog`, `azure_monitor`, `aws_sns`, `github`; `secret` only for `sentry` and `github` |
| `POST /api/inbound-channels/forms` | `{ name, form?, allowedOrigins? ... }` -> public web form channel |
| `GET /api/inbound-channels/overview` | status of all seven ways (Connect your systems) |
| `GET /api/inbound-channels/form-options` | custom fields a form can ask for |
| `POST /api/inbound-channels/slack` | Enable the slash command |
| `PUT /api/inbound-channels/:id` | Settings: `defaultCategory`, `defaultPriority`, `customAddress`, `allowedSenderDomains`, `blockedSenders`, `maxPerSenderPerHour`, `mailgunSigningKey`, `isActive` |
| `POST /api/inbound-channels/:id/rotate` | `{ target: "token" \| "secret" }` |
| `POST /api/inbound-channels/:id/test` | `{ createTicket }` -> setup checks, optionally pushes a synthetic message (signed with the channel's own secret) through the real pipeline; the ticket is titled `[Test] ...` and tagged `test` |
| `GET /api/inbound-channels/:id/activity` | Last 15 messages with outcome and reason |
| `DELETE /api/inbound-channels/:id` | Remove |

## Security notes

* URL tokens are 192-bit random values stored hashed for lookup (and encrypted so the UI can show them again); signing secrets and the Mailgun key
  are only stored sealed per tenant (`shared/secret-box.js`, `INTEGRATION_ENCRYPTION_KEY`, AES-256-GCM) and never returned by list/get.
* The tenant is derived from the channel, never from the request. Inbound tickets are owned by the channel's default creator (an admin or agent).
* Per-IP and per-token rate limits apply in front of the signature check; unknown tokens answer a generic 404.
* `/internal/inbound/*` (ticket-service) and `/internal/upload` (files-service) accept only the shared `SERVICE_KEY` and are not routed through the gateway.
