#!/usr/bin/env bash
# FlowTicket - one-command local start (development).
#
#   ./start-microservices.sh            start Postgres+Redis (Docker), migrate, then run every service
#   ./start-microservices.sh --no-docker  skip Docker (use your own Postgres/Redis, see .env)
#
# Equivalent to:  docker compose up -d postgres redis && npm run migrate && npm run dev:all
# Seed demo data once with:  npm run seed
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

if ! command -v node >/dev/null 2>&1; then echo "Node.js >= 20.6 is required." >&2; exit 1; fi
[ -f .env ] || { cp .env.example .env && echo "Created .env from .env.example (edit as needed)."; }
[ -d node_modules ] || npm ci

if [ "${1:-}" != "--no-docker" ]; then
  if ! docker info >/dev/null 2>&1; then
    echo "Docker is not running. Start it, or re-run with --no-docker and point .env at your own Postgres/Redis." >&2
    exit 1
  fi
  docker compose up -d --wait postgres redis
fi

npm run migrate
exec npm run dev:all
