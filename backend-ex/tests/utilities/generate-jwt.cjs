#!/usr/bin/env node
/**
 * Print a short-lived dev JWT (stdout only) for manual API testing.
 *
 *   AUTH_TOKEN=$(node tests/utilities/generate-jwt.cjs) ./test-enterprise-tenant-management.sh
 *   curl -H "Authorization: Bearer $(node tests/utilities/generate-jwt.cjs)" http://localhost:3080/api/tickets
 *
 * Uses JWT_SECRET from backend-ex/.env (the same secret the services verify with).
 * Defaults to the demo tenant and the user created by `npm run seed`; override with
 * TOKEN_USER_ID / TOKEN_TENANT_ID / TOKEN_EMAIL / TOKEN_ROLE.
 */
const path = require('path');
const fs = require('fs');
const jwt = require('jsonwebtoken');

const envFile = path.join(__dirname, '..', '..', '.env');
if (fs.existsSync(envFile)) {
  for (const [k, v] of Object.entries(require('dotenv').parse(fs.readFileSync(envFile)))) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
}
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const { getJwtSecret } = require('../../shared/jwt-config.cjs');

const payload = {
  id: process.env.TOKEN_USER_ID || '00000000-0000-0000-0000-000000000002',
  userId: process.env.TOKEN_USER_ID || '00000000-0000-0000-0000-000000000002',
  email: process.env.TOKEN_EMAIL || 'admin@demo.flowticket.local',
  role: process.env.TOKEN_ROLE || 'tenant_admin',
  tenantId: process.env.TOKEN_TENANT_ID || '10000000-0000-0000-0000-000000000001',
};
process.stdout.write(jwt.sign(payload, getJwtSecret(), { algorithm: 'HS256', expiresIn: '1h' }) + '\n');
