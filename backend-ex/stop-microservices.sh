#!/usr/bin/env bash
# Stop FlowTicket services started by startup.sh (PM2). Use Ctrl+C to stop `npm run dev:all`.
#   ./stop-microservices.sh            stop PM2 apps only
#   ./stop-microservices.sh --infra    also stop the Docker postgres/redis containers
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

if command -v pm2 >/dev/null 2>&1; then
  node -e "for (const a of require('./ecosystem.config.cjs').apps) console.log(a.name)" | while read -r app; do
    pm2 delete "$app" >/dev/null 2>&1 && echo "stopped $app"
  done
else
  echo "PM2 not installed - nothing to stop (stop 'npm run dev:all' with Ctrl+C)."
fi

if [ "${1:-}" = "--infra" ]; then
  docker compose stop postgres redis
fi
