#!/usr/bin/env bash
# FlowTicket health check: hits /health on every service in shared/service-registry.cjs.
# Usage: ./scripts/health-check.sh        (exit code 1 if any service is not healthy)
cd "$(dirname "${BASH_SOURCE[0]}")/.."

echo "FlowTicket health check"
echo "======================="
failed=0
while read -r port name; do
  code=$(curl -s -o /dev/null -m 3 -w "%{http_code}" "http://localhost:${port}/health" 2>/dev/null || true)
  case "$code" in
    200) printf "  OK         %-34s :%s\n" "$name" "$port" ;;
    000|"") printf "  DOWN       %-34s :%s\n" "$name" "$port"; failed=$((failed + 1)) ;;
    *) printf "  UNHEALTHY  %-34s :%s (HTTP %s)\n" "$name" "$port" "$code"; failed=$((failed + 1)) ;;
  esac
done < <(node -e "for (const s of require('./shared/service-registry.cjs').SERVICES) console.log(s.port, s.name)")

echo
if command -v pg_isready >/dev/null 2>&1; then
  pg_isready -h "${DB_HOST:-localhost}" -p "${DB_PORT:-5434}" >/dev/null 2>&1 \
    && echo "  OK         postgres (${DB_HOST:-localhost}:${DB_PORT:-5434})" \
    || echo "  DOWN       postgres (${DB_HOST:-localhost}:${DB_PORT:-5434})"
fi
echo
[ "$failed" -eq 0 ] && echo "All services healthy." || { echo "$failed service(s) not healthy."; exit 1; }
