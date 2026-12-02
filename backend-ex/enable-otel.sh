#!/bin/bash
# Enable OpenTelemetry tracing for all services
# Usage: ./enable-otel.sh [enable|disable]

ACTION=${1:-enable}

if [ "$ACTION" = "enable" ]; then
  echo "Enabling OpenTelemetry tracing..."
  export OTEL_ENABLED=true
  pm2 restart all --update-env
  echo "✅ OTEL enabled. Check Jaeger at http://localhost:16686"
elif [ "$ACTION" = "disable" ]; then
  echo "Disabling OpenTelemetry tracing..."
  export OTEL_ENABLED=false
  pm2 restart all --update-env
  echo "✅ OTEL disabled."
else
  echo "Usage: ./enable-otel.sh [enable|disable]"
fi
