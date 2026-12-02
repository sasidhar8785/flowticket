# MCP server: use FlowTicket from AI assistants

FlowTicket includes a [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server. Assistants such as claude.ai, ChatGPT, Claude Code, Claude Desktop, Cursor and VS Code can search and read tickets, reply to them, update them, search the knowledge base, run workflows and read support metrics, using a key you control or by signing in with a FlowTicket account (OAuth).

- **URL:** `https://<your host>/mcp` (in development `http://localhost:3080/mcp`)
- **Transport:** MCP Streamable HTTP, stateless (one JSON `POST` per call, no sessions, any number of replicas)
- **Authentication:** OAuth 2.1 sign-in (web connectors such as claude.ai and ChatGPT, see below), or `Authorization: Bearer ft_...` with a FlowTicket API key (or `X-API-Key: ft_...`). A normal user access token also works.
- **Service:** `mcp-service` (registry key `mcp`, port 3043), reached through the API gateway; the all-in-one nginx forwards `/mcp` to the gateway.

## Connect an assistant

1. Sign in as an administrator, open **Settings, Integrations, AI assistants**.
2. **Connect an assistant**: name it, choose what it may do (read-only by default), optionally choose who it acts as, create the key. The key is shown once.
3. Paste the setup for your app (the page fills in the new key):

```bash
# Claude Code
claude mcp add --transport http flowticket https://<your host>/mcp --header "Authorization: Bearer ft_..."
```

```jsonc
// Cursor: .cursor/mcp.json
{ "mcpServers": { "flowticket": { "url": "https://<your host>/mcp", "headers": { "Authorization": "Bearer ft_..." } } } }

// VS Code: .vscode/mcp.json (asks for the key, keeps it out of the file)
{ "servers": { "flowticket": { "type": "http", "url": "https://<your host>/mcp", "headers": { "Authorization": "Bearer ${input:flowticket-key}" } } },
  "inputs": [ { "type": "promptString", "id": "flowticket-key", "description": "FlowTicket API key", "password": true } ] }

// Claude Desktop: claude_desktop_config.json (uses the mcp-remote bridge, needs Node.js)
{ "mcpServers": { "flowticket": { "command": "npx", "args": ["-y", "mcp-remote", "https://<your host>/mcp", "--header", "Authorization:${FLOWTICKET_AUTH}"], "env": { "FLOWTICKET_AUTH": "Bearer ft_..." } } } }
```

The claude.ai and ChatGPT web apps do not take a key: they sign in with OAuth. See the next section.

## Connect claude.ai or ChatGPT (OAuth sign-in)

Web connectors discover FlowTicket's authorization server by themselves, register, and send the person to a FlowTicket page to approve. No key is pasted anywhere.

**claude.ai walkthrough**

1. Make sure your FlowTicket has a public https address: set `FLOWTICKET_URL` (for example `https://help.yourcompany.com`) and restart. claude.ai connects from the internet; `http://localhost` cannot work. The settings page warns you when the address is not public.
2. As an administrator open **Settings, Integrations, AI assistants** and copy the **Server URL** (`https://<your host>/mcp`).
3. In claude.ai open **Settings, Connectors, Add custom connector**, name it FlowTicket, paste the Server URL, leave the advanced fields empty and choose **Add**.
4. Choose **Connect**. The FlowTicket consent page opens. If you are not signed in you see the normal FlowTicket login first (password, SSO and two-step verification apply). The page shows the app name, where the browser returns to and one switch per ability; choose **Allow access**.
5. In a chat, turn FlowTicket on in the connectors menu and ask for your open tickets.

**ChatGPT:** Settings, Connectors (Apps), enable Developer mode under Advanced settings, **Create**, paste the Server URL, pick **OAuth** as the authentication, then **Connect** and **Allow access**. Menu names change between ChatGPT plans and releases.

Other remote-MCP clients (the MCP Inspector, SDK based tools, Claude Code with `claude mcp add --transport http flowticket https://<your host>/mcp` followed by `/mcp`) use the same flow; desktop tools may use a `http://127.0.0.1:<port>` redirect.

### What the sign-in does

- **Discovery:** an unauthenticated `POST /mcp` answers `401` with `WWW-Authenticate: Bearer resource_metadata="https://<host>/.well-known/oauth-protected-resource/mcp"`. Both `/.well-known/oauth-protected-resource` (RFC 9728, also the `/mcp` path form) and `/.well-known/oauth-authorization-server` (RFC 8414) are served. Issuer and resource come from the configured public address (`MCP_PUBLIC_URL`, else `FLOWTICKET_URL` / `APP_URL` / `FRONTEND_URL`, which the all-in-one compose sets from `FLOWTICKET_URL`), never from request headers.
- **Registration:** `POST /oauth/register` (RFC 7591), public clients only (`token_endpoint_auth_method: none`). Redirect URIs must be `https`, or `http` on `localhost`, `127.0.0.1` or `[::1]`; no fragments, no other schemes. Redirects later require an exact match. Rate limited per IP address.
- **Authorization:** `GET /oauth/authorize` with PKCE **S256 only** (`plain` is refused), `state`, `scope` and the `resource` parameter (RFC 8707, must be this server's `/mcp` URL). Requests that cannot be trusted (unknown client, unregistered redirect URI) get an error page and are never redirected. Otherwise the browser goes to the consent page, the React route `/connect-assistant`, which uses the person's normal FlowTicket session. The decision POST also needs an anti-forgery value issued when the page loaded, and the request belongs to the first account that opens it.
- **Tokens:** `POST /oauth/token` handles `authorization_code` and `refresh_token`. Codes live 60 seconds, work once and are bound to client, redirect URI and challenge; presenting one twice revokes what was issued from it. Access tokens (`fto_...`) last 1 hour (`MCP_OAUTH_ACCESS_TTL_SECONDS`). Refresh tokens (`ftr_...`) last 30 days (`MCP_OAUTH_REFRESH_TTL_DAYS`), rotate on every use, and presenting an old one revokes the whole connection. `POST /oauth/revoke` (RFC 7009) lets a client sign itself out. Token responses carry `Cache-Control: no-store`.
- **Using the token:** `Authorization: Bearer fto_...` on `/mcp`. The gateway looks the token up on every request (so revoking works at once), checks it was issued for this server's `/mcp` resource, and forwards the same 2 minute signed token it makes for API keys (`authType: oauth`), so the MCP server and its tools are unchanged. An OAuth token is not accepted on `/api`.
- **Access = the person, same rules as keys:** the tenant is the one the person approved in; the role is re-read on every request (customers stay customers, every staff role is capped at agent, a deactivated or removed person fails); scopes are those of the grant narrowed to what the current role may hold. **Customers can only grant `tickets:read` and `kb:read`**; write and staff scopes (`tickets:write`, `workflows:run`, `metrics:read`, `users:read`) are not available to them, and the consent page says so. A client that asks for no scope gets read-only access. The person can switch abilities off on the consent page, never on.
- **Stored data:** only SHA-256 hashes of codes, tokens and consent request ids (tables `mcp_oauth_*`, migration `391_mcp_oauth.sql`). Nothing logs a token. Approvals, revocations and app blocks are written to the audit log.
- **Managing connections:** in **Integrations, AI assistants**, administrators see every assistant that signed in (app, person, abilities, last used) with **Disconnect**, and the apps behind them with **Block app** (ends all of that app's connections in the organization and stops anyone approving it again until **Allow again**). Everyone can see and disconnect their own under **Profile, Security, Connected assistants**. Registered apps nobody approved are removed after a day.
- **Rate limits:** per IP address at the gateway and at the MCP service, and per client id (`MCP_OAUTH_*` variables, see `lib/oauth/handlers.js`). The MCP service's own limits are in memory per replica.
- **Reverse proxy:** `/mcp`, `/.well-known/oauth-*` and `/oauth/*` must reach the gateway. `docker/web/nginx.conf` does this for the all-in-one setup; behind your own proxy forward the same paths unchanged (query string included) and keep `FLOWTICKET_URL` equal to the public address.

## What an assistant can do

| Tool | Needs scope | Role | What it does |
| --- | --- | --- | --- |
| `search_tickets` | `tickets:read` | any | Filter by text, status, priority, category, assignee; paged |
| `get_ticket` | `tickets:read` | any | One ticket in full with its recent comments (internal notes marked, staff only) |
| `create_ticket` | `tickets:write` | any | Open a ticket as the key's member |
| `update_ticket` | `tickets:write` | staff | Status, priority, assignee (`me`, user id, name/e-mail, `unassigned`), category |
| `add_comment` | `tickets:write` | any | Public reply, or `internal: true` note (staff only; the ticket service refuses it for customers) |
| `search_knowledge_base` | `kb:read` | any | Published articles, with excerpts |
| `get_article` | `kb:read` | any | One article as plain text |
| `list_workflows` | `workflows:run` | staff | Workflows, with the ones `run_workflow` can start marked `RUNNABLE` |
| `run_workflow` | `workflows:run` | staff | Start an active workflow with the "API call" trigger (payload, optional ticket) |
| `get_metrics` | `metrics:read` | staff | Core metrics (`/api/analytics/metrics/core`): volume, response and resolution times, SLA, satisfaction |
| `find_users` | `users:read` | staff | Look up people by name or e-mail for assignment |

Also exposed: resources `flowticket://tickets/{ticket_id}` and `flowticket://kb/{article_id}`, and the prompts `triage_ticket` and `draft_reply` (staff). Prompts and tools never post anything by themselves.

`tickets:write` implies `tickets:read`. Scopes `kb:read`, `users:read` and `metrics:read` only exist on the MCP server; the REST routes keep their original three (see [API keys](../api/API_KEYS.md)).

## How access is decided

- **Tenant:** always the key's organization. Tool arguments and an `x-tenant-id` header cannot change it, and every service call carries the caller's own token, so another tenant's data is unreachable.
- **Person and role:** a key acts as its creator, or as the member chosen with *Acts as* (`acts_as_user_id`, tenant admins only). The role is read from that person on every request: a **customer** (viewer) stays a customer, every staff role is capped at **agent**; a key never becomes an administrator. If the person is deactivated or leaves the organization, the key stops working at once.
- **A customer key** only sees tickets that customer requested and published knowledge base articles, never sees internal notes, cannot post them, and is not offered staff tools.
- **Scopes and role together:** the server lists only the tools the key's scopes and role allow, and checks again on every call. The services behind the calls (ticket, knowledge base, workflow, analytics, user) remain the authority for role rules; the MCP server never reads the database for data.
- **Gateway rules apply:** revoked or expired keys, the key's own IP list, the organization's IP allow-list, maintenance mode and the monthly API quota all apply to `/mcp` exactly as to `/api`.
- **Input:** tool arguments are sanitised like gateway input before they reach a service. Keys are stored hashed; the server shows the prefix and last-used time only.
- **Rate limit:** per signed-in user, 600 requests per minute (`MCP_RATE_LIMIT`).
- **OAuth connections** follow the same rules as keys; see "What the sign-in does".

## Create a key through the API

```bash
curl -X POST https://<your host>/api/api-keys -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Support copilot","scopes":["tickets:read","tickets:write","kb:read"],"description":"AI assistant (MCP)"}'
# a key that sees only one customer's tickets
  -d '{"name":"Olivia portal assistant","scopes":["tickets:read","tickets:write","kb:read"],"acts_as_user_id":"<customer user id>"}'
```

## Run and check it

- Part of `npm run dev:all`, the PM2 config, `backend-ex/docker-compose.yml` and the all-in-one container (`install.sh`); nothing extra to enable. Restart alone with `npm run dev:service -- mcp`.
- Health: `GET http://localhost:3043/health`. Public check: `POST /mcp` with a user token and `{"jsonrpc":"2.0","id":1,"method":"ping"}` returns `{"result":{}}` (the AI assistants page does exactly this).
- End-to-end test against a running stack, with the official SDK client, real keys and cleanup: `SMOKE_ADMIN_PASSWORD=... npm run smoke:mcp` (in `backend-ex`). It creates keys, tickets and comments, calls every tool, proves customer and cross-tenant isolation and removes what it created.
- Unit tests: `backend-ex/tests/unit/mcp-service.test.js` (scope and role enforcement, tenant isolation, key to principal at the gateway).
- End-to-end test of the OAuth sign-in against a running stack (headless browser login and consent, the SDK client's own OAuth support, refresh, reuse detection, revocation, the customer limits, cleanup): `SMOKE_ADMIN_PASSWORD=... npm run smoke:mcp-oauth` (in `backend-ex`; needs Vite on the public address, the Playwright browser of `tests/`).
- OAuth unit tests: `backend-ex/tests/unit/mcp-oauth.test.js` (PKCE, code reuse and expiry, redirect URIs, scope narrowing by role, refresh rotation and reuse, revocation, tenant isolation, the gateway step); UI tests next to the components in `src/components/settings/integrations/mcp/`.
- Try it interactively: `npx @modelcontextprotocol/inspector` (not installed by FlowTicket), transport "Streamable HTTP", URL `.../mcp`, either the OAuth sign-in or header `Authorization: Bearer ft_...`.

## Limits

- OAuth uses dynamic client registration; client ID metadata documents (CIMD) and confidential clients are not supported. Scope step-up after a `403 insufficient_scope` is not implemented: an assistant gets the abilities approved on the consent page and must be connected again for more.
- Stateless mode means no server-initiated notifications or progress streams; every tool answers in a single response.
- Deleting tickets, managing users, settings and API keys are not exposed to assistants.
