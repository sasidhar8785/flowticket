# Contributing to FlowTicket

Thanks for your interest in improving FlowTicket. This guide covers local setup and what we expect in a pull request. By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Ways to contribute

- Report bugs or request features through [issues](https://github.com/sasidhar8785/flowticket/issues) using the templates.
- Improve documentation.
- Pick up an open issue and send a pull request. For anything larger than a small fix, open an issue first so we can agree on the approach.
- Report security problems privately, see [SECURITY.md](SECURITY.md).

## Development setup

Prerequisites: Node.js 20+, npm, Docker with Compose, and (optionally) PM2.

```bash
git clone https://github.com/<your-fork>/flowticket.git
cd flowticket

# 1. Environment files (never commit the copies)
cp backend-ex/.env.example backend-ex/.env      # local-development defaults (set your own secrets for anything shared)
cp .env.development.example .env.local          # optional frontend (VITE_*) overrides

# (.env.example at the repository root is the DEPLOYMENT configuration used by ./install.sh, not a dev file.)

# 2. Infrastructure: PostgreSQL, Redis, MeiliSearch
cd backend-ex
docker compose up -d postgres redis meilisearch

# 3. Backend services
npm install
pm2 start ecosystem.config.cjs                  # see README for the current start command

# 4. Frontend (from the repository root)
cd ..
npm install
npm run dev                                     # http://localhost:8080
```

Screens are empty on a fresh database. Run `npm run seed -- --demo` in `backend-ex/` to load a realistic demo dataset (users, ~180 tickets, SLAs, knowledge base, CMDB, workflows, boards, reports, a second tenant). It is idempotent and development/test only; the code lives in `backend-ex/scripts/seed-demo.js` and `backend-ex/scripts/demo/`. When you add a feature with its own tables, add a seed section there so the feature is visible out of the box.

To try the finished product instead of developing it, run `./install.sh` (see the [README](README.md#quick-start)). The full development walkthrough, including seed data and the demo login, is in the [README](README.md#run-from-source-development). Service ports and structure are described in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Before you open a pull request

Frontend (repository root):

```bash
npm run lint
npm run typecheck
npm run build
```

Backend:

```bash
cd backend-ex
npm test
```

CI (`.github/workflows/ci.yml`) runs the same checks.

## Pull request guidelines

- Branch from `main` and keep each PR focused on one change.
- Write a clear description (what and why) and link the issue.
- Add or update tests when you change behavior, and update docs and `.env.example` files when you change configuration.
- Database changes need a new SQL migration in `backend-ex/database/migrations/`; do not edit migrations that have already shipped.
- Every query and endpoint must respect tenant isolation: scope by tenant and check roles.
- Never commit secrets, tokens, `.env` files, uploaded files, logs or build output. Use placeholders in examples and docs.
- Follow the existing code style; ESLint is the source of truth for the frontend.

## Commit messages

Short imperative summary, optionally with a type prefix (`feat:`, `fix:`, `docs:`, `refactor:`, `chore:`), for example `fix: scope SLA lookup by tenant`.

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
