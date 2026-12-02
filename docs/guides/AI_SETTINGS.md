# AI settings per organization

Tenant admins choose the AI model behind FlowTicket's AI features in **Settings > AI assistant** (`/settings/ai`). Customers and agents cannot see or change these settings (the API answers 403).

## What the admin sets

| Setting | Notes |
| --- | --- |
| Provider | Anthropic (Claude), OpenAI, or an OpenAI-compatible server (vLLM, Ollama, LiteLLM, ...) |
| Model | Free text with suggestions. Defaults: `claude-sonnet-5-5`, `gpt-4o-mini`. Required for an OpenAI-compatible server |
| Server address | Only for an OpenAI-compatible server, for example `https://models.example.com/v1`. Checked by the SSRF guard |
| API key | Stored encrypted for this organization and never shown again. The page only says a key is saved. Enter a new key to rotate it, use **Remove key** to delete it. Optional for OpenAI-compatible servers |
| Requests per hour | Whole organization. Default 100. `0` switches AI off for the organization |
| Monthly token cap | Optional, input and output tokens together per calendar month (UTC) |

**Test connection** makes a tiny real call (16 output tokens at most) with the active key and shows the real result or the provider's error. Changing the provider or the server address discards the saved key, because a key must not travel to a place its owner did not choose.

## Which key answers

For every AI call of an organization, in this order:

1. **Your key**: the organization's own key from this page.
2. **Shared server key**: the key the operator put in the server environment (`ANTHROPIC_API_KEY` / `OPENAI_API_KEY`), only while the operator allows sharing (`AI_ALLOW_SHARED_KEY`, default `true`).
3. **Built-in rule-based assistant**: no model, no cost. Everything keeps working, with simpler answers.

The page shows the active one: "Using your key", "Using the shared server key" or "Built-in rule-based assistant". A tenant that has its own key never falls back to the shared key when its own key fails: that call is answered by the rule-based path and the failure is recorded. One tenant's key is never used for another tenant.

AI never blocks a ticket action. A provider error, an unreadable key, an exhausted hourly limit or a reached monthly cap makes the call fall back to the rule-based path, and the reply says why (`fallback_reason`, `note`).

The features that call a model are reply drafts (smart replies), ticket summaries, the workflow actions `ai_classify` and `ai_suggest` (categories, priority, next steps), and the AI help panel on a ticket. The in-app help assistant (`/api/assistant/*`) is rule-based and calls no model.

## Usage and metering

Every model call writes one row to `ai_request_logs`: organization, user (empty for workflow runs), feature, provider, model, input and output tokens exactly as the provider reports them, latency, status (`ok`, `error`, `refused`), and which key answered (`tenant` or `shared`). **Prompts and responses are never stored**, and neither are provider error texts (only a code such as `http_401`). If a provider does not report token counts (some self-hosted servers), the tokens are 0.

The page shows requests and tokens for the last 7 and 30 days by feature and by day, plus this hour's and this month's meters. Connection tests are metered as feature "test" but do not count against the hourly limit.

## Limits

- The hourly limit (`max_ai_requests_per_hour`) applies to every call of the organization, whichever key answers.
- The monthly token cap set by the admin applies to either key.
- The operator can additionally cap the shared key per organization with `AI_SHARED_MONTHLY_TOKEN_CAP` (tokens per month); it does not apply to an organization's own key.

A limit is checked before the call. Concurrent calls can overshoot a limit by a few requests.

## Operator settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `INTEGRATION_ENCRYPTION_KEY` (or `SSO_ENCRYPTION_KEY`) | none | Required to store keys. Without it the page says keys cannot be stored |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AI_PROVIDER`, `AI_MODEL` | none | The shared server key |
| `AI_ALLOW_SHARED_KEY` | `true` | `false` on hosted installs: organizations without their own key get the rule-based assistant |
| `AI_SHARED_MONTHLY_TOKEN_CAP` | none | Tokens per organization per month on the shared key |
| `AI_DEFAULT_REQUESTS_PER_HOUR` | `100` | Hourly limit of organizations that did not set one |
| `AI_ALLOW_PRIVATE_HOSTS` | `false` | Allow private, loopback and plain `http://` addresses for an OpenAI-compatible server. For self-hosted models only; never enable it on shared hosting |

## Security notes

- Keys are sealed with AES-256-GCM (`shared/secret-box.js`) with the tenant id as additional authenticated data (`ai-key:<tenant id>`), so a value copied to another organization's row does not decrypt.
- The tenant always comes from the signed-in token, never from a header or the request body.
- The server address is validated when saved and again on every call; connections re-check the resolved address (DNS rebinding) and never follow redirects.
- Settings changes are written to the audit log (`ai_settings.updated`, `ai_settings.key_removed`) with names and flags only, never a key.
- Routes: `GET/PUT /api/ai/settings`, `DELETE /api/ai/settings/key`, `POST /api/ai/settings/test` (6 per minute and user), `GET /api/ai/usage?days=7|30`. All are admin level in `backend-ex/shared/service-permissions.cjs`.
