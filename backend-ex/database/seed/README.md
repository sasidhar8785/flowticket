# Seed data - DEVELOPMENT ONLY

Everything in this directory creates accounts with **publicly known passwords**
(`admin123`, `user123`, ... - they are in this repository). They exist so that a fresh
local checkout has something to log in with. **Never load them into a database that is
reachable by anybody else.**

* The files are *not* loaded automatically. (The Postgres container is not seeded on start-up;
  the schema comes from `npm run migrate`, demo data from `npm run seed`.)
* The quick dev seed is `npm run seed` (scripts/seed-data.js: demo tenant + admin + agent, random passwords printed once).
* Load the larger SQL files explicitly, on a local database: `NODE_ENV=development ./database/setup.sh --with-seed`.
  `setup.sh` refuses `--with-seed` unless `NODE_ENV` is `development`/`test`
  (or `ALLOW_DEMO_SEED=true` for a throw-away database).
* Each file starts with a guard that aborts when the database has
  `flowticket.environment = 'production'`. Set that on production databases:
  `ALTER DATABASE flowticket SET flowticket.environment = 'production';`
* `dev/03-seed-data.sql` is the minimal schema-matching dev set (used to be auto-loaded).

## Creating the first production administrator

Do not seed one. Generate a bcrypt hash of a password only you know and insert it, e.g.

```bash
node -e "console.log(require('bcryptjs').hashSync(process.argv[1], 12))" 'your-long-passphrase'
```

```sql
INSERT INTO users (email, name, password_hash, is_active, email_verified)
VALUES ('you@your-domain.com', 'Platform Admin', '<hash>', true, true) RETURNING id;
INSERT INTO tenant_memberships (user_id, tenant_id, role)
VALUES ('<user id>', '<tenant id>', 'global_admin');
```

Then change the password from the UI and keep `global_admin` for the platform operator only.
