# Outbound webhooks

FlowTicket can call your system when a ticket changes. This page describes what the server does today; nothing here is aspirational.

- Manage webhooks in **Settings, Webhooks** (tenant admins only), or through the API below.
- Events: `ticket.created`, `ticket.updated`, `ticket.resolved`, `ticket.closed`, `ticket.deleted`. There are no comment, user, SLA or workflow events.
- Delivery is **at least once**: a delivery that fails is retried, so your receiver must tolerate duplicates and out-of-order events.

## How events are produced

A database trigger on the `tickets` table publishes every real change (create, update, delete) after it commits, whichever code path made it (API, workflow, bulk update, SQL). The `api-security` service listens, reads the committed ticket and creates one delivery per matching webhook. Saves that change nothing, and updates that only touch SLA bookkeeping, produce no event.

| What happened | Events sent |
|---|---|
| Ticket created | `ticket.created` |
| Any field changed | `ticket.updated` |
| Status changed to `resolved` | `ticket.updated` and `ticket.resolved` |
| Status changed to `closed` | `ticket.updated` and `ticket.closed` |
| Ticket deleted | `ticket.deleted` (the ticket is gone, so only `id`, `title`, `status`, `priority`, `category` are included) |

A ticket created through the API usually produces a `ticket.created` followed by a few `ticket.updated` events (assignment, custom fields), because those are separate writes.

## Request

`POST <your url>` with `Content-Type: application/json` and a body like:

```json
{
  "id": "8e2e72cc-8aec-4f5c-8469-039f122857d8",
  "event": "ticket.updated",
  "created_at": "2026-12-02T10:15:00.000Z",
  "tenant_id": "11111111-1111-4111-8111-111111111111",
  "data": {
    "ticket": {
      "id": "TICK-002",
      "title": "Cannot access dashboard",
      "description": "Getting a 404 on /dashboard",
      "status": "resolved",
      "priority": "high",
      "category": "technical",
      "tags": [],
      "assignee": { "id": "…", "name": "Agent A", "email": "agenta@example.com" },
      "creator": { "id": "…", "name": "Ada", "email": "ada@example.com" },
      "requester": null,
      "created_at": "2026-12-02T09:00:00.000Z",
      "updated_at": "2026-12-02T10:15:00.000Z",
      "resolved_at": "2026-12-02T10:15:00.000Z",
      "first_response_at": "2026-12-02T09:20:00.000Z",
      "sla_due_at": "2026-12-02T13:00:00.000Z",
      "sla_breached": false
    },
    "changes": { "status": { "from": "in_progress", "to": "resolved" } },
    "changed_fields": ["status"]
  }
}
```

- `id` is the event id. It is the same for every retry of that delivery: use it to de-duplicate.
- `changes` lists the old and new value for `status`, `priority`, `category`, `assigned_to` and `title`. Other changed fields appear only by name in `changed_fields`. `ticket.created` and `ticket.deleted` have no `changes`.
- Order events by `created_at` and `ticket.updated_at`; do not rely on arrival order.

Headers:

| Header | Value |
|---|---|
| `X-FlowTicket-Event` | event name |
| `X-FlowTicket-Delivery` | delivery id (stable across retries) |
| `X-FlowTicket-Attempt` | 1 for the first try, up to 6 |
| `X-Webhook-Timestamp` | Unix time in seconds when this attempt was signed |
| `X-Webhook-Signature` | `sha256=` + hex HMAC-SHA256 of `"<timestamp>.<raw body>"` using your signing secret |
| `User-Agent` | `FlowTicket-Webhooks/1.0` |

Redirects are not followed (a 3xx counts as a failure). Your endpoint must answer within **10 seconds** with a **2xx** status.

## Verifying the signature

Verify against the **raw request bytes**, compare in constant time and reject old timestamps.

```javascript
import crypto from 'node:crypto';

export function verify(rawBody, headers, secret, toleranceSeconds = 300) {
  const ts = Number(headers['x-webhook-timestamp']);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > toleranceSeconds) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`, 'utf8').digest('hex');
  const given = String(headers['x-webhook-signature'] || '');
  return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}
```

```python
import hmac, hashlib, time

def verify(raw_body: bytes, headers, secret: str, tolerance=300) -> bool:
    ts = headers.get("X-Webhook-Timestamp", "")
    if not ts.isdigit() or abs(time.time() - int(ts)) > tolerance:
        return False
    mac = hmac.new(secret.encode(), ts.encode() + b"." + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(headers.get("X-Webhook-Signature", ""), "sha256=" + mac)
```

## Retries

A delivery is attempted up to **6 times**. After a failed attempt (non-2xx, timeout, network error) the next one is scheduled after:

| After failed attempt | Wait |
|---|---|
| 1 | 1 minute |
| 2 | 5 minutes |
| 3 | 15 minutes |
| 4 | 1 hour |
| 5 | 6 hours |
| 6 | gives up (status `failed`) |

Retries survive a restart of the service (they are stored in the database). A webhook that is disabled or deleted stops receiving its pending deliveries. Deliveries and attempts are kept for 30 days. Test events are sent once and never retried.

## Destination rules (SSRF protection)

The URL must use **https** and resolve to a public address. Credentials in the URL, `localhost`, `.local`/`.internal` names and private, loopback, link-local and cloud-metadata addresses are refused when you save the webhook, and checked again on every attempt. Self-hosters can relax this for internal receivers with `OUTBOUND_ALLOW_HTTP=true` and `OUTBOUND_ALLOW_PRIVATE_HOSTS=true` (never on shared hosting).

## Secrets

Each webhook has its own signing secret (`whsec_` + 64 hex characters). It is shown **once**, when the webhook is created or when you generate a new one; afterwards only the last 4 characters are shown. Generating a new secret takes effect immediately.

Secrets are stored encrypted (AES-256-GCM). The key is `WEBHOOK_ENCRYPTION_KEY` if set, otherwise it is derived from `JWT_SECRET`. If that key changes, stored secrets become unreadable and every webhook needs a new secret.

## API

All routes need a tenant admin session token and are scoped to your organization. Through the gateway they live under `/api/webhooks`.

| Method and path | Purpose |
|---|---|
| `GET /api/webhooks` | List webhooks (never includes secrets) |
| `GET /api/webhooks/events` | Available events and the retry schedule |
| `POST /api/webhooks` | Create. Body: `{ "name", "url", "events": [...], "is_active"?: true }`. The response includes `secret` once. Up to 20 per organization |
| `PUT /api/webhooks/:id` | Update `name`, `url`, `events`, `is_active` |
| `DELETE /api/webhooks/:id` | Delete (also removes its delivery history) |
| `POST /api/webhooks/:id/rotate-secret` | Generate a new secret (returned once) |
| `POST /api/webhooks/:id/test` | Send a `webhook.test` event now and return the result (`success`, `status_code`, `error`) |
| `GET /api/webhooks/:id/deliveries?limit=50` | The last attempts (max 200), newest first, with the HTTP status your endpoint returned |

```bash
curl -X POST https://your-host/api/webhooks \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"CRM sync","url":"https://example.com/hooks/flowticket","events":["ticket.created","ticket.resolved"]}'
```

The test event body is `{ "id", "event": "webhook.test", "created_at", "tenant_id", "data": { "message", "triggered_by" } }`.

## Limits

- Order is not guaranteed and duplicates are possible: design the receiver to be idempotent.
- Events for tickets deleted before a retry are still delivered with the stored payload.
- There is no automatic disabling of a failing webhook; the settings page shows consecutive failures and the delivery log shows every attempt.
