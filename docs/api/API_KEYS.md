# API keys

An API key lets a script or another system call the **tickets API** of one organization without a user session.

## What a key can do

- Scopes: `tickets:read` (GET/HEAD on `/api/tickets...`), `tickets:write` (POST, PUT, PATCH, DELETE on `/api/tickets...`; implies read) and `workflows:run` (only `POST /api/workflows/<workflow id>/trigger`, the "API call" workflow trigger, see `docs/guides/WORKFLOW_INBOUND_TRIGGERS.md`). There are no other scopes.
- A key can only reach `/api/tickets` (tickets, and the comments, attachments and custom fields under a ticket, see [Attachments](#attachments)) and, with `workflows:run`, that one workflow route. Everything else (users, settings, reports, SLA, webhooks, API key management) answers `403 API_KEY_SCOPE`.
- The same keys also work on the **MCP server** (`/mcp`, [MCP guide](../guides/MCP_SERVER.md)), which adds the scopes `kb:read`, `users:read` and `metrics:read`. Those three mean nothing on the REST routes above.
- A key can be made to **act as a specific member** (`acts_as_user_id`, tenant admins only), typically a customer: it then uses that member's role and only sees what they see, also on `/api/tickets`.
- A key belongs to one organization and always acts inside it; the `x-tenant-id` header is ignored.
- Requests run as an **agent** of that organization (never an admin). Tickets created or changed with a key are attributed to **the admin who created the key**.
- The organization's IP allow-list applies, and so does an optional per-key list of allowed IP addresses.
- Optional expiry date.
- A **rate limit per key**: 600 requests per minute unless a tenant admin sets another value (1 to 100,000; there is no unlimited). See [Rate limit](#rate-limit).

## Creating and revoking keys

Tenant admins use **Settings, API keys**. The full key (`ft_` + 64 hex characters) is shown **once**; FlowTicket stores only its SHA-256 hash and the first characters (`ft_1a2b3c4d`) for display. **Revoke** takes effect on the next request. The list shows when each key was last used.

Through the API (tenant admin session token; gateway paths):

```bash
# create
curl -X POST https://your-host/api/api-keys \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"CI pipeline","scopes":["tickets:read","tickets:write"],"expires_at":"2027-06-30T00:00:00Z","ip_whitelist":["203.0.113.10"]}'
# -> { "id": "...", "key_prefix": "ft_1a2b3c4d", "api_key": "ft_...", ... }   (api_key only in this response)

curl https://your-host/api/api-keys -H "Authorization: Bearer $ADMIN_TOKEN"          # list (never includes the key)
curl -X DELETE https://your-host/api/api-keys/$KEY_ID -H "Authorization: Bearer $ADMIN_TOKEN"   # revoke
```

## Using a key

Send it in `X-API-Key`, or as `Authorization: Bearer ft_...`:

```bash
# list tickets
curl https://your-host/api/tickets -H "X-API-Key: ft_your_key_here"

# create a ticket (needs tickets:write). title, description and category are required; the 400 answer lists what is missing.
curl -X POST https://your-host/api/tickets \
  -H "X-API-Key: ft_your_key_here" -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-1042" \
  -d '{"title":"Printer on fire","description":"Third floor","priority":"high","category":"general"}'

# change only some fields of a ticket (PATCH is the same as PUT)
curl -X PATCH https://your-host/api/tickets/TICK-123 -H "X-API-Key: ft_your_key_here" -H "Content-Type: application/json" -d '{"status":"resolved"}'
```

**Retries without duplicates:** send an `Idempotency-Key` header (or `external_id` in the body). The first call creates the ticket (`201`); a repeat with the same value returns that ticket with `200` and `"idempotent_replay": true`. The value is scoped to the person the key acts as, so one key can never read another's tickets this way. Priority must be `low`, `medium`, `high` or `critical`.

## Attachments

```bash
# attach files (needs tickets:write; the ticket must be one the key can change)
curl -X POST https://your-host/api/tickets/TICK-123/attachments -H "X-API-Key: ft_your_key_here" -F "files=@screenshot.png" -F "files=@server.log"
# -> { "success": true, "files": [{ "id": "...", "originalName": "screenshot.png", "size": 1234, "mimeType": "image/png", "url": "/api/tickets/TICK-123/attachments/<id>" }] }

curl https://your-host/api/tickets/TICK-123/attachments -H "X-API-Key: ft_your_key_here"                 # list metadata (tickets:read)
curl -OJ https://your-host/api/tickets/TICK-123/attachments/$FILE_ID -H "X-API-Key: ft_your_key_here"    # download (tickets:read), always as a file
```

* The same upload policy as the rest of the app: allowed types by extension **and** content (images, PDF, text and logs, CSV, JSON, Office documents, ZIP; no programs, scripts, HTML or SVG), at most `MAX_FILES` files (10) of `MAX_FILE_SIZE` (25 MB) per request, plus a safety check of the content and the optional virus scan. Refused files are listed with a plain reason (`errors`, `415` / `413` / `400`); the tenant's plan storage limit applies (`429`).
* Tenant isolation: a key only reaches tickets of its own organization; another organization's ticket answers `404`. A key made to act as a customer only reaches that customer's own tickets and never sees the attachments of internal notes.
* Without `tickets:write` the upload answers `403 API_KEY_SCOPE`. No other file route (`/api/files/...`) is available to keys.

## Rate limit

Each key has its own limit, counted per key (not per IP address) in one-minute windows. New and existing keys use **600 requests per minute** (`API_KEY_RATE_LIMIT_PER_MINUTE` on the server changes that default). Tenant admins see the limit in the key list and change it with **Rate limit** (or `rate_limit_per_minute` when creating a key, `PATCH /api/api-keys/<id>` with `{"rate_limit_per_minute": 120}`; `null` returns to the default). The change applies to the next request and is written to the audit log.

Every answer carries `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` (seconds until the window ends) and `RateLimit-Policy` (`600;w=60`). Above the limit:

```
HTTP/1.1 429 Too Many Requests
Retry-After: 21
{"success":false,"code":"API_KEY_RATE_LIMITED","message":"This API key has used all 600 requests it may make per minute. Wait 21 seconds and try again.","retry_after_seconds":21}
```

With several gateway workers the counters are shared through Redis (`REDIS_URL`, or `REDIS_HOST`/`REDIS_PORT`/`REDIS_PASSWORD`) when it is reachable; without Redis each worker counts for itself, so the effective limit is per worker. Redis being down never blocks requests. The limit also applies to the same key on `/mcp`.

Errors: `401 INVALID_API_KEY` (unknown, revoked, expired or malformed), `403 API_KEY_SCOPE` (missing scope or a path outside `/api/tickets`), `403 IP_NOT_ALLOWED`, `403 API_KEY_NO_OWNER` (legacy key without an owner; create a new one), `429 API_KEY_RATE_LIMITED`.

## How it works

The gateway looks the key up in the `api_keys` table on every request (so revocation and expiry are immediate), updates `last_used_at` and `usage_count`, and forwards the request with a signed token that lives for 2 minutes. The services behind the gateway never see the key. Because the check lives in the gateway, service ports must not be exposed directly to clients.

The older `tenant-service` key endpoints (`/api/tenant/api-keys`) were removed: they stored keys in clear text and nothing authenticated with them. Existing rows in that table were deactivated and wiped by migration 202.
