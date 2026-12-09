# FlowTicket

An open-source, multi-tenant ticketing and ITSM platform: a React single-page app on top of a set of Node.js microservices, backed by PostgreSQL and Redis.

> **Status:** under active development. It runs locally and the pieces are in place, but it has not been hardened or load-tested for production. Read [SECURITY.md](SECURITY.md) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) before exposing an instance to the internet.

<!-- TODO: add screenshots, e.g. docs/images/dashboard.png and docs/images/ticket-view.png -->

## Features

What exists in the codebase today (see the linked guides for details):

- **Tickets**: create, edit, assign, comment, attach files, custom fields and field templates.
- **Multi-tenancy**: tenant-scoped data, per-tenant configuration and tenant management for admins.
- **Roles and access control**: role-based permissions, user approvals, audit logs.
- **Workflows and SLAs**: rule-based workflow automation and SLA policies with breach tracking ([SLA guide](docs/guides/SLA_MANAGEMENT_GUIDE.md)).
- **Kanban boards** and **zone/region based agent assignment**.
- **Knowledge base** with full-text search (MeiliSearch).
- **CMDB**: configuration items, relationships and a service map / impact view.
- **Analytics and reports**: dashboards, a dashboard builder, saved and shared reports.
- **Notifications**: email, Slack, Teams and in-app via WebSocket ([notification guide](docs/guides/NOTIFICATION_SYSTEM_GUIDE.md)).
- **Raise tickets from other systems**: REST API with API keys, signed inbound webhooks with ready-made mappings for Prometheus Alertmanager, Grafana, Sentry, Datadog, Azure Monitor, AWS SNS/CloudWatch and GitHub issues, e-mail to ticket (SendGrid, Mailgun, Postmark), a public web request form with embed code (optional attachments, off by default), a Slack `/ticket` command, a Microsoft Teams entry (`@FlowTicket` through a Teams outgoing webhook, no Azure bot), AI assistants (MCP) and workflow triggers, all set up per tenant under Settings, Integrations, Connect your systems. API keys have their own per-minute rate limit and can attach files to tickets ([guide](docs/guides/INTAKE_CHANNELS.md); Slack, Teams and the cloud monitors have only been tested with locally generated requests, not against the real services).
- **Integrations and SSO**: webhooks, Google sign-in and per-tenant OpenID Connect SSO for Entra ID, Okta and Keycloak ([SSO guide](docs/guides/SSO.md), [API docs](docs/api/)). SAML is not supported.
- **Per-organization AI and email**: tenant admins bring their own AI provider key (Anthropic, OpenAI or an OpenAI-compatible server) with limits and usage, and their own SMTP server or SendGrid account, under Settings > AI assistant and Settings > Email ([AI guide](docs/guides/AI_SETTINGS.md), [email guide](docs/guides/EMAIL_SETTINGS.md)).
- **MCP server for AI assistants**: Claude, Cursor, VS Code and other MCP clients can search and read tickets, reply, update, search the knowledge base, run workflows and read metrics at `https://<your host>/mcp`, with a scoped API key or, for the claude.ai and ChatGPT web connectors, by signing in with OAuth (no key to paste) ([MCP guide](docs/guides/MCP_SERVER.md)).
- **Observability** (optional): Prometheus, Grafana, Loki, Jaeger and an Elastic APM stack under `backend-ex/monitoring/` ([guide](docs/guides/OBSERVABILITY_MONITORING_GUIDE.md)).

Some services (AI assistant, advanced analytics, zero-trust gateway, intelligent ops center) are experimental.

## Architecture

```
Browser (React + Vite, :8080)
        |  /api/*
        v
API Gateway (:3080) ---> auth, user, ticket, tenant, workflow, sla, reports,
        |                 knowledge-base, notification, files, cmdb, board, ...
        |                 (about 30 Express services in backend-ex/microservices)
        v
PostgreSQL  +  Redis  +  MeiliSearch
```

- **Frontend** (`src/`): React 18, TypeScript, Vite, Tailwind CSS, shadcn/ui, TanStack Query. In development the Vite dev server proxies `/api` to the gateway (see `vite.config.ts`).
- **Backend** (`backend-ex/`): independent Node.js services behind an API gateway, started with PM2 (`ecosystem.config.cjs`). Each service has its own port; see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [backend-ex/README-MICROSERVICES.md](backend-ex/README-MICROSERVICES.md).
- **Data**: PostgreSQL schema and seed data in `backend-ex/database/`.
- **Deployment**: one-command all-in-one Docker Compose stack (`./install.sh`), Kubernetes manifests in `k8s/`.

## Quick start

You need Docker (with the Compose plugin) and about 4 GB of free memory. Nothing else is installed on your machine.

```bash
git clone https://github.com/sasidhar8785/flowticket.git
cd flowticket
./install.sh
```

`install.sh` creates `.env` with freshly generated secrets, builds the images, starts everything and waits until it is healthy. Then open the URL it prints (default <http://localhost:8080>). **The first account you create becomes the administrator**; after that, public sign-up is closed and the administrator adds everyone else. A setup wizard opens on first sign-in: organization details, ticket categories and response targets, then e-mail, AI and your tools (Slack, Teams, Jira and more, each with a Test button), then inviting the team. Every step can be skipped, and everything stays under Settings afterwards.

What runs: `web` (nginx: the React app plus a same-origin proxy for `/api`, `/auth/*` and WebSockets), `app` (the API gateway and all backend services in one container), `postgres` and `redis` (internal network only, not published). Only one port, `8080`, is exposed.

| Task | Command |
| --- | --- |
| Use another address or port | `./install.sh --url https://tickets.example.com --port 8080` |
| Upgrade | `./install.sh --upgrade` |
| Logs | `docker compose logs -f app` |
| Stop (data is kept) | `docker compose down` |
| Back up the database | `docker compose exec -T postgres pg_dump -U flowticket flowticket \| gzip > flowticket-$(date +%F).sql.gz` |

HTTPS, backup and restore, memory tuning and optional integrations (e-mail, Google sign-in) are covered in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#all-in-one-docker-deployment-recommended). Never expose an instance to the internet over plain HTTP.

Prefer one container per service (for debugging or scaling a single service)? See "Advanced: one container per service" in the deployment guide.

## Run from source (development)

Prerequisites: Node.js 20 or newer and npm, plus Docker for PostgreSQL and Redis. The development setup runs the services as local Node processes and the frontend with the Vite dev server (hot reload).

```bash
git clone https://github.com/sasidhar8785/flowticket.git
cd flowticket

cp backend-ex/.env.example backend-ex/.env      # local-development defaults; see the file for every setting
cp .env.development.example .env.local          # optional frontend (VITE_*) overrides
```

Never commit `.env` files. See the [configuration reference](#configuration).

### 1. Start the database and Redis

```bash
cd backend-ex
npm run compose:up          # PostgreSQL and Redis in Docker, bound to 127.0.0.1
```

### 2. Create the schema and seed data

```bash
npm run setup               # npm ci here, plus npm ci in each microservice that has its own package.json
npm run migrate             # applies backend-ex/database/migrations in order
npm run seed                # a demo tenant, an admin and an agent; PRINTS the generated passwords once
```

`npm run migrate:status` shows what is applied. The seed refuses to run when `NODE_ENV=production`.

#### Demo data (`npm run seed -- --demo`)

An empty install shows empty screens. To fill the **FlowTicket Demo** tenant with a realistic IT service desk, run from `backend-ex/` (after `npm run migrate`):

```bash
npm run seed -- --demo
```

It loads, into the real tables the services read: 14 users (admins, agents in 3 teams, customers), about 180 tickets over the last 90 days with history, replies, internal notes, links, a merged pair, custom fields, attachments and CSAT, SLA policies and holidays (breaches computed with the SLA engine), a synced Kanban board plus two custom boards, ~23 knowledge-base articles, a 40-item CMDB with relationships and business services, 7 workflows with execution history, canned responses, notifications, audit and security events, saved reports and dashboards, agent assignments, and a second tenant **Globex** (login `hank.scorpio@globex.flowticket.local`).

- Safe to re-run: ids are deterministic and every section upserts, so it never duplicates; timestamps are re-anchored to "now" on each run. It never changes the password of the two base accounts (`admin@demo.flowticket.local`, `agent@demo.flowticket.local`).
- New demo users share one password: `SEED_DEMO_PASSWORD` (default `Demo-6db2c469-Flow9`), e.g. `priya.raman@demo.flowticket.local` (tenant admin), `tom.nguyen@demo.flowticket.local` (agent), `olivia.bennett@demo.flowticket.local` (customer). Set `SEED_DEMO_PASSWORD` to your own value before seeding anything that other people can reach.
- Development/test only: it refuses to run when `NODE_ENV=production` (or the database is flagged production). Analytics pages cache for up to 30 minutes, so some charts update a little later.

### 3. Run the backend

```bash
npm run dev:all             # the API gateway and every service, as local processes
```

The API gateway listens on http://localhost:3080.

### 4. Run the frontend

```bash
# from the repository root, in a second terminal
npm ci
npm run dev
```

Open http://localhost:8080.

### Development logins

`npm run seed` prints the admin and agent credentials it created (passwords are random per run; pin them with `SEED_ADMIN_PASSWORD` and `SEED_AGENT_PASSWORD`). With `--demo` the accounts listed above exist too. These accounts are for local development only: never seed a server that other people can reach.

## Configuration

- Deployment (Docker): [`.env.example`](.env.example), copied to `.env` by `./install.sh` (ports, URL, generated secrets, optional integrations).
- Frontend development: [`.env.development.example`](.env.development.example) (`VITE_*` variables only; they are public in the browser bundle).
- Backend: [`backend-ex/.env.example`](backend-ex/.env.example) (database, Redis, JWT secrets, service ports, SMTP and optional integrations).
- Monitoring stack: [`backend-ex/monitoring/.env.example`](backend-ex/monitoring/.env.example).
- Kubernetes secrets: [docs/guides/SECRETS_MANAGEMENT_GUIDE.md](docs/guides/SECRETS_MANAGEMENT_GUIDE.md).

## Project structure

```
src/                 React frontend (pages, components, services, contexts)
public/              Static assets
backend-ex/          Backend
  microservices/     One folder per service
  shared/            Shared auth, logging and tracing helpers
  database/          init SQL, migrations, seed data
  monitoring/        Prometheus, Grafana, Loki, Elastic APM configs
k8s/                 Kubernetes manifests (infrastructure, services, monitoring, backup, security)
docs/                Architecture, deployment, development, API and feature guides
load-tests/          k6 load tests
qa-testing/          Scripted end-to-end API checks
scripts/             Database and verification helpers
tests/               Frontend and integration test scaffolding
```

## Development

```bash
npm run dev        # frontend dev server
npm run lint       # ESLint
npm run typecheck  # TypeScript
npm run build      # production build

cd backend-ex && npm test   # backend tests
```

More detail in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## What is tested, and what is not

Tested in this repository: the backend unit suite, the frontend unit suite, type checks, lint, the production build, and the smoke suites in `backend-ex` (`npm run smoke`, `smoke:metrics`, `smoke:mcp`, `smoke:mcp-oauth`, `smoke:workflow-activation`) against a locally running stack. Inbound channels (API keys, the public form, e-mail and webhook intake) and the outgoing webhooks are exercised against local receivers.

Not tested against real services, because they need accounts that the project does not have:

- Slack, Jira, Microsoft Teams, SendGrid, AI providers and cloud-monitoring connectors. (SMTP e-mail was run against a real SMTP server, a throwaway Ethereal account: STARTTLS on port 587, login, verify and send worked, and a wrong password returns a clear error. It was also run through a tenant's own Settings > E-mail on a running stack: the password is stored encrypted and never returned, and the test message goes out through the tenant's server. The first-run setup wizard was run end to end in a browser against the real backend: sign-up, sign-in, each step, Finish.) (Hosted SMTP providers such as SES, Mailgun or Gmail were not tried.) For Slack, Jira, GitHub, SendGrid, Anthropic and OpenAI the connection test was sent to the real vendor endpoints with a deliberately invalid credential: each vendor was reached and its rejection came back as a clear error, with the key not echoed. That shows the endpoint, request format and error handling are right; sending messages, creating issues and AI replies with a valid account has not been run. The connection code, credential encryption and error handling have unit tests, but nobody has run them against the live services. If one does not work for you, please open an issue with the provider's error message.
- Slack and e-mail alert delivery from Alertmanager. The optional monitoring stack itself (Prometheus, Grafana, Alertmanager) was run with Docker Compose, all scrape targets came up, every rule and dashboard panel evaluated, and an alert was delivered to a test webhook. The Kubernetes monitoring manifests start on a throwaway kind cluster in CI. Delivery to Slack or e-mail receivers needs your own credentials (see `docs/DEPLOYMENT.md`) and has not been run. Kubernetes support beyond the monitoring manifests is experimental.
- Antivirus scanning of uploads is off unless you point `UPLOAD_SCAN_CLAMD` at a ClamAV daemon.

The few moderate dependency advisories that have no upstream fix are listed in [SECURITY.md](SECURITY.md).

## Documentation

Start at [docs/README.md](docs/README.md): architecture, development and deployment guides, API reference (OpenAPI specs under `docs/api/`), and feature guides.

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Report security issues privately as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
