#!/usr/bin/env bash
# FlowTicket - start all services under PM2 (production-style process management).
#
#   ./startup.sh              start/refresh every service from ecosystem.config.cjs
#   NODE_ENV=production ./startup.sh   use the env_production block (requires real JWT secrets in .env)
#
# Prerequisites: Postgres reachable (see .env), `npm ci` done, PM2 installed (`npm i -g pm2`).
# For plain local development use `npm run dev:all` instead (no PM2 needed).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

command -v pm2 >/dev/null 2>&1 || { echo "PM2 not found. Install it with: npm i -g pm2   (or use: npm run dev:all)" >&2; exit 1; }
[ -f .env ] || { echo "Missing .env - run: cp .env.example .env" >&2; exit 1; }

PM2_ENV_ARGS=()
if [ "${NODE_ENV:-development}" = "production" ]; then PM2_ENV_ARGS=(--env production); fi

mkdir -p logs
# Only touch FlowTicket's own processes, never other PM2 apps on this machine.
node -e "for (const a of require('./ecosystem.config.cjs').apps) console.log(a.name)" | while read -r app; do
  pm2 delete "$app" >/dev/null 2>&1 || true
done
pm2 start ecosystem.config.cjs "${PM2_ENV_ARGS[@]}"

echo "Waiting for services to come up..."
sleep 8
./scripts/health-check.sh || echo "Some services are not healthy yet; inspect with: pm2 logs <service-name>"

echo
echo "Manage: pm2 list | pm2 logs <name> | pm2 restart <name> | ./stop-microservices.sh"
