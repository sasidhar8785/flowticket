# Workflow inbound triggers: webhook and API call

Two trigger types let an outside system start a workflow. Both start the real durable engine (same execution history,
approvals, waits and retries as any other run), are scoped to one organization, and only fire for **active** workflows
whose trigger node is of the matching type.

The payload (a JSON object) is available to every node as `payload` (`{{payload.customer.email}}`) and in
`data_transform` / `custom_script`. `{{trigger}}` is `webhook` or `api_call`. If the body has a `ticketId`
(`ticket_id` also works) that ticket (of the same organization) is loaded as the workflow ticket; otherwise the run has no ticket
and ticket actions fail with "This action needs a ticket".

## Webhook trigger (signed URL)

1. Give the workflow a trigger node with type **Incoming webhook** and make it active.
2. An admin creates the signing secret: `POST /api/workflows/<id>/webhook/rotate` (the builder's trigger panel does this).
   The secret (`whsec_...`) is shown **once**; it is stored encrypted (AES-256-GCM, `INTEGRATION_ENCRYPTION_KEY`).
   Rotating invalidates the previous secret immediately.
3. The sender POSTs JSON to `https://<your host>/api/workflow-hooks/<workflow id>` (no login) with

```
X-Webhook-Timestamp: <unix seconds>
X-Webhook-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw request body>" with the secret>
```

```bash
BODY='{"event":"deploy","ticketId":"TICK-1"}'; TS=$(date +%s)
SIG=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')
curl -X POST "$HOST/api/workflow-hooks/$WORKFLOW_ID" -H 'Content-Type: application/json' \
  -H "X-Webhook-Timestamp: $TS" -H "X-Webhook-Signature: sha256=$SIG" -d "$BODY"
```

Rules: timestamp within 5 minutes, signature over the exact bytes sent, an identical delivery is refused (409 `REPLAY`),
body at most 256 KB, rate limited. Every authentication failure (unknown workflow, no secret, wrong signature, stale
timestamp) answers the same `401 INVALID_SIGNATURE`. After authentication: `409 WORKFLOW_INACTIVE`, `409 WRONG_TRIGGER`,
`404 TICKET_NOT_FOUND`, `422 WORKFLOW_FAILED` (with the `executionId`), or `200 {executionId, status}` where status is
`completed` or `waiting`.

`GET /api/workflows/<id>/webhook` shows the URL, secret preview, last delivery and delivery count (never the secret).

## API call trigger

`POST /api/workflows/<id>/trigger` with body `{"ticketId": "TICK-1", "payload": {...}}` (both optional), authenticated by

* an **API key** with the `workflows:run` scope (`X-API-Key: ft_...`; create it with `POST /api/api-keys`, see `docs/api/API_KEYS.md`), or
* a signed-in staff member's token (agent, admin).

The workflow's trigger must be **API call**. Responses are the same as for the webhook (without the signature errors).
A key with only ticket scopes cannot call it, and a `workflows:run` key cannot reach anything else.
