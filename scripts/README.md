# Scripts

Small operational helpers. Anything here assumes a local, non-production setup unless noted.

| Script | Purpose |
| --- | --- |
| `database/check-database-schema.mjs` | Print the current database structure |
| `database/verify-database-schema.mjs` | Verify the database against the expected schema |
| `database/manage-seed-data.mjs` | Load / verify demo seed data (development only) |
| `database/seed-audit-logs.mjs`, `database/seed-audit-logs.sql` | Generate demo audit-log data |
| `database/seed-relationships.mjs` | Generate demo CMDB relationships |
| `database/database-schema-sync.sql` | Reference SQL for schema synchronization |
| `verification/validate-setup.sh` | Check that local services are installed and reachable |
| `generate-production-secrets.sh` | Generate random secrets for a Kubernetes deployment |

The Node scripts read connection settings from the environment:

```bash
export DB_HOST=localhost DB_PORT=5432 DB_NAME=flowticket DB_USER=flowticket DB_PASSWORD=<your password>
node scripts/database/check-database-schema.mjs
```

Backend migrations and the primary seed command live in `backend-ex/` (see its `package.json`).
