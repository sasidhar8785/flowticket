# MCP servers: use outside tools in workflows and on tickets

FlowTicket can connect to **remote MCP (Model Context Protocol) servers** and use their tools in two places:

* the workflow action **Call MCP tool**, and
* **Run tool** in the Integrations menu of a ticket (staff only).

An MCP server is any service that speaks the [Model Context Protocol](https://modelcontextprotocol.io): an order system, a
runbook search, a knowledge tool. FlowTicket is the *client* here. (FlowTicket's own MCP *server*, which lets AI assistants use
FlowTicket, is a separate feature.)

> **Remote servers only.** FlowTicket connects over the network (Streamable HTTP, or the older SSE transport). **Local command
> ("stdio") servers are not supported**: starting a program named by a workspace administrator would let that administrator run
> arbitrary commands on the FlowTicket server. If you have a stdio-only server, put it behind an MCP gateway or proxy that exposes
> it over HTTP.

## Add a server (tenant administrators)

Settings > Integrations > **MCP servers** > **Add server**.

| Field | Meaning |
| --- | --- |
| Name | Shown in workflows and on tickets. Unique per workspace. |
| Server URL | The MCP endpoint, for example `https://mcp.example.com/mcp`. Must be `https://` (see the server settings below for internal servers). |
| Transport | *Automatic* tries Streamable HTTP first and falls back to SSE for older servers. Pick one to force it. |
| Authentication | None, **Bearer token** (`Authorization: Bearer ...`), or a **custom header** (name and value, for example `X-Api-Key`). |
| Server enabled | Off stops every workflow and ticket from using this server. |

Saving a server immediately **tests the connection**: FlowTicket connects, lists the tools with their input schemas and caches the
list. Use **Test connection** or **Refresh list** whenever the server changes its tools. Status is only ever "Connected" after a
real successful test.

The token or header value is **write-only**: it is stored encrypted (AES-256-GCM, bound to your workspace and the server) and is
never sent back to the browser, not even to administrators. Leave the field empty when editing to keep the saved value.

### Choose the tools

Open **Manage > Tools**. Newly discovered tools start **disabled**; switch on only the ones your team should use. Disabled tools
cannot be called from workflows or tickets, even by an administrator. Tools that advertise `destructiveHint` are flagged.
If the server later removes a tool, workflows that use it fail with a clear message; refreshing the list keeps your choices for
tools that still exist.

## Use a tool in a workflow

Add the action **Call MCP tool** (category *Integrations*):

1. **MCP server**, then **Tool**: only enabled tools are offered.
2. **Tool arguments** is a form generated from the tool's JSON input schema (required fields are marked, numbers, switches, choices
   and JSON fields are validated). Any text value can use ticket fields: click **Insert ticket field** or type
   `{{ticket.title}}`, `{{ticket.id}}`, `{{ticket.description}}`, `{{ticket.priority}}` ... Obvious arguments (a `title` or
   `ticket_id` argument) start with the matching placeholder. Values are converted to the types the schema asks for when the tool
   runs.
3. **Add the result to the ticket as an internal note** posts the tool's text result as an internal note (staff only, never visible
   to the customer). It needs a ticket trigger.
4. **Also save the result as** stores it in a workflow variable. Later steps read `{{vars.order_info.text}}` (`text` is the result
   text, `structured` the structured output when the tool provides it).

How it runs:

* The workflow engine calls integration-engine with the shared service key and the workflow's tenant. The server must belong to
  that tenant, the tool must be enabled, and the arguments are validated against the schema before anything is sent.
* A tool that reports an error (`isError`) **fails the step** with the tool's message.
* **Test runs never call the tool** (a tool can have side effects). A test run checks that the server and tool are available and
  that the arguments are valid, and reports what would happen.
* The step output keeps only the first 2,000 characters of the result.

Example: look up an order when a ticket arrives and leave a note.

```
Trigger: ticket created
Action:  Call MCP tool  server "Orders", tool lookup_order
         order_id = {{ticket.title}}
         [x] Add the result to the ticket as an internal note
```

## Run a tool from a ticket (staff)

On a ticket, **Integrations > MCP tools > Run tool**. Pick a server and tool; arguments whose names match ticket fields (title,
description, ticket id, priority, requester ...) are prefilled and can be edited. **Run tool** shows the result;
**Add as internal note** posts it to the ticket. The menu entry only appears for staff and only when at least one tool is enabled.
Customers never see it, and the server refuses the call for customer accounts.

## Security model

| Concern | What FlowTicket does |
| --- | --- |
| Who manages servers | Tenant administrators only. The service key used by the workflow engine can call enabled tools but cannot add, change or delete servers. |
| Who runs tools | Staff (agents and administrators) and workflows of the same workspace. Customers and viewers cannot. |
| Tenant isolation | Every query is scoped to the tenant of the signed-in user (or of the service call). Another workspace's server id answers "not found". The tenant is never read from the request body. |
| SSRF | Every request of the MCP client (initialize, tool calls, the SSE stream, session shutdown) goes through the shared SSRF guard: only `https://` (unless allowed), no embedded credentials, loopback / private / link-local / cloud-metadata / carrier-grade NAT ranges refused, the DNS answer is checked again when the socket connects (DNS rebinding), redirects are never followed to another origin. |
| Secrets | Encrypted at rest with `shared/secret-box.js`; only "a secret is set" is ever returned. Error messages, tool results and the audit log are scrubbed of the credential. |
| Limits | Connect timeout, call timeout (default 30 s, max 120 s), cap on one HTTP response (5 MB), cap on the result text (100,000 characters), and a per-tenant call rate limit (60 per minute). |
| No local commands | stdio servers cannot be configured: transport is `auto`, `http` or `sse`, and the URL must be http(s). |
| Prompt injection | Tool results are plain text data. They are shown to people and written to notes or variables; they are never treated as instructions by FlowTicket. Treat a result like any other external data. |

### Audit log

Every tool call and every connection test writes one row to `mcp_client_call_log`: workspace, server, tool, who triggered it
(user or workflow owner), where from (`ticket`, `workflow`, `test`, `api`), ticket and workflow id, outcome, duration and the
**names** of the arguments and the size of the result. **Argument values and results are not stored.** The log has no foreign key to
the server, so removing a server does not remove its history. Administrators see the latest calls of a server under
**Manage > Calls**.

## Server settings (environment)

Set in the environment of the integration-engine service (`backend-ex/.env.example` lists them):

| Variable | Default | Meaning |
| --- | --- | --- |
| `INTEGRATION_ENCRYPTION_KEY` | - | Required to store a token or header (the same key as the other integrations). Servers without credentials work without it. |
| `MCP_CLIENT_ALLOW_PRIVATE_HOSTS` | off | **`true` allows private, loopback and internal addresses and plain `http://`.** For self-hosted installs that run an MCP server inside the network. Never enable on shared hosting: every workspace administrator could then make the server call internal addresses. It does not change the webhook SSRF settings (`OUTBOUND_ALLOW_PRIVATE_HOSTS`). |
| `MCP_CLIENT_ALLOW_HTTP` | off | `true` allows plain `http://` to public hosts. |
| `MCP_CLIENT_CONNECT_TIMEOUT_MS` | 15000 | Connecting and waiting for response headers. |
| `MCP_CLIENT_CALL_TIMEOUT_MS` | 30000 | One tool call (capped at 120000). |
| `MCP_CLIENT_MAX_RESPONSE_BYTES` | 5242880 | Largest HTTP response accepted from a server. |
| `MCP_CLIENT_MAX_RESULT_CHARS` | 100000 | Longer tool results are cut off and marked as truncated. |
| `MCP_CLIENT_CALLS_PER_MINUTE` | 60 | Per-workspace limit on tool calls. |

Apply the migration `380_mcp_client_servers.sql` (`npm run migrate` in `backend-ex`).

## API

Through the gateway, with a user token (`/api/integrations/mcp-servers/...` is forwarded to `/api/v2/integrations/mcp-servers/...`):

| Method and path | Who | Purpose |
| --- | --- | --- |
| `GET /api/integrations/mcp-servers` | admin | Servers with status, tool counts and the last call. Never a secret. |
| `POST /api/integrations/mcp-servers` | admin | Add `{ name, url, transport, authType, authHeaderName?, secret?, enabled? }`. |
| `PUT /api/integrations/mcp-servers/:id` | admin | Change fields; an empty `secret` keeps the stored one. |
| `DELETE /api/integrations/mcp-servers/:id` | admin | Remove the server and its stored secret. |
| `POST /api/integrations/mcp-servers/:id/test` | admin | Connect, list and cache the tools. |
| `GET` / `PUT /api/integrations/mcp-servers/:id/tools` | admin | Cached tools with schemas; `PUT { enabled: [names] }` chooses the enabled tools. |
| `GET /api/integrations/mcp-servers/:id/activity` | admin | Latest audit rows of this server. |
| `GET /api/integrations/mcp-servers/tools` | staff | Enabled tools of enabled servers (for forms). |
| `POST /api/integrations/mcp-servers/:id/call` | staff, workflow engine | `{ tool, arguments, ticketId? }` runs an enabled tool. |

Role rules for these routes are checked by `backend-ex/tests/unit/service-route-permissions.test.js`.

## Troubleshooting

| Message | Cause |
| --- | --- |
| "This address is not allowed ... Private and local addresses need MCP_CLIENT_ALLOW_PRIVATE_HOSTS=true" | The URL points to a private, loopback or internal address (or `http://`). Use a public https URL, or have the server administrator set the flag. |
| "The MCP server rejected the credentials (HTTP 401)" | The token or header is wrong or expired. Edit the server and enter it again. |
| "The MCP server did not answer in time" | The server is slow or unreachable from the FlowTicket server. |
| "The stored credential cannot be decrypted" | `INTEGRATION_ENCRYPTION_KEY` changed. Edit the server and enter the token again. |
| "The tool ... is not enabled" | An administrator has not enabled it under Manage > Tools. |
| "The server has no tool ..." | The server removed or renamed it. Refresh the list and update the workflow. |
