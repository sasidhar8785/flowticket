# FlowTicket Documentation

## Getting started

- [Project README](../README.md): overview and Quick Start
- [Development guide](DEVELOPMENT.md): local environment, debugging, common tasks
- [Architecture](ARCHITECTURE.md): services, ports, data flow, patterns
- [Contributing](../CONTRIBUTING.md)

## Deployment and operations

- [Deployment guide](DEPLOYMENT.md)
- [Deployment checklist](DEPLOYMENT_CHECKLIST.md)
- [Kubernetes manifests](../k8s/README.md) and [DR runbooks](../k8s/backup/DR_RUNBOOKS.md)
- [Secrets management](guides/SECRETS_MANAGEMENT_GUIDE.md)
- [Concurrency and scaling](guides/CONCURRENCY_SCALING_GUIDE.md)
- [Load tests](../load-tests/README.md)

## Observability and security monitoring

- [Monitoring guide](guides/OBSERVABILITY_MONITORING_GUIDE.md)
- [Observability implementation](guides/OBSERVABILITY_IMPLEMENTATION_GUIDE.md)
- [Observability quick reference](guides/OBSERVABILITY_QUICK_REFERENCE.md)
- [Elastic Stack setup](guides/ELASTIC_STACK_SETUP.md)
- [Service traceability](guides/SERVICE_TRACEABILITY_GUIDE.md)
- [SIEM integration](guides/SIEM_INTEGRATION_GUIDE.md)

## Feature guides

- [MCP server for AI assistants](guides/MCP_SERVER.md)
- [AI settings per organization](guides/AI_SETTINGS.md): own provider, key, limits and usage
- [Email settings per organization](guides/EMAIL_SETTINGS.md): own SMTP server or SendGrid account
- [Configuration system](guides/CONFIGURATION_USER_GUIDE.md)
- [Custom fields and data sources](guides/CUSTOM_FIELDS_DATA_SOURCES_GUIDE.md)
- [Custom field templates](guides/CUSTOM_FIELD_TEMPLATES_GUIDE.md)
- [SLA management](guides/SLA_MANAGEMENT_GUIDE.md)
- [Notification system](guides/NOTIFICATION_SYSTEM_GUIDE.md), [quick setup](guides/NOTIFICATION_QUICK_SETUP.md), [API reference](guides/NOTIFICATION_API_REFERENCE.md)
- [End-user guide](guides/ENTERPRISE_USER_GUIDE.md) and [admin guide](guides/USER_ADMIN_GUIDE.md)

## API reference

OpenAPI 3 specifications, one per service, live in [`api/`](api/) alongside the developer guide, integration tutorials, webhooks and rate-limiting docs.

In local development, authenticate against the API gateway:

```bash
TOKEN=$(curl -s -X POST http://localhost:3080/api/auth/login \
  -H "Content-Type: application/json" \
  -H "x-tenant-id: <tenant-id>" \
  -d '{"email":"<email>","password":"<password>"}' | jq -r '.data.accessToken')

curl http://localhost:3080/api/tickets \
  -H "Authorization: Bearer $TOKEN" \
  -H "x-tenant-id: <tenant-id>"
```

